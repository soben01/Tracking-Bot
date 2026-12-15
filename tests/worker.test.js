import test from "node:test";
import assert from "node:assert/strict";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import worker, {
  browserRunFailure,
  emailConfigurationIssue,
  extractCarrierEvents,
  makePdf,
  mergeTimelineHistory,
  notificationClass,
  parseGatepassPdf,
  readCarrierPage,
  sendEmail,
  sendWhatsApp,
  trackingPageUrl,
} from "../src/worker.js";

function officeCopyPdf() {
  const lines = [
    [35, 760, "OFFICE COPY"],
    [335, 760, "FORWARDER COPY"],
    [35, 740, "GATE PASS #: TESTGP1"],
    [35, 720, "Issued Date: 2026-12-11 10:42:21"],
    [35, 700, "Status: CREATED"],
    [35, 680, "Origin Hub: Main Hub"],
    [35, 660, "Destination: Vendor"],
    [35, 640, "Total Bags: 0"],
    [35, 620, "Total Parcels: 1"],
    [35, 600, "Total Weight: 2.00 KG"],
    [35, 580, "MANIFESTED CONTENTS"],
    [35, 560, "# Type Ref / Run / AWB # Receiver Info Parcels Weight (KG)"],
    [35, 540, "1 Courier REF123 Alice Example 1 2.00"],
    [35, 520, "42 Example Road | Tel:"],
    [35, 500, "1234567890"],
    [335, 740, "GATE PASS #: FORWARDER1"],
    [335, 720, "1 Courier WRONGREF Bob Example 9 99.00"],
  ];
  const escape = (text) => text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = lines.map(([x, y, text]) =>
    `BT /F1 9 Tf ${x} ${y} Td (${escape(text)}) Tj ET`
  ).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index++) {
    pdf += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

test("extracts only the left-hand Office Copy from a searchable side-by-side PDF", async () => {
  const gatepass = await parseGatepassPdf(officeCopyPdf());
  assert.equal(gatepass.copy, "office");
  assert.equal(gatepass.gatepass_number, "TESTGP1");
  assert.equal(gatepass.manifest.length, 1);
  assert.equal(gatepass.manifest[0].reference, "REF123");
  assert.equal(gatepass.manifest[0].receiver, "Alice Example");
  assert.equal(gatepass.manifest[0].recipient_phone, "1234567890");
});

test("rejects a PDF whose manifest total does not match the Office Copy summary", async () => {
  const source = new TextDecoder().decode(officeCopyPdf());
  const changed = source.replace("Total Parcels: 1", "Total Parcels: 2");
  await assert.rejects(() => parseGatepassPdf(new TextEncoder().encode(changed)), /does not match/);
});

test("classifies only the requested status alert categories", () => {
  assert.equal(notificationClass("Delivered to receiver"), "Delivered");
  assert.equal(notificationClass("Missed"), "Missed");
  assert.equal(notificationClass("Delivery attempt - recipient unavailable"), "Missed");
  assert.equal(notificationClass("RTO initiated"), "RTO");
  assert.equal(notificationClass("Address exception"), "Exception");
  assert.equal(notificationClass("In transit"), "");
  assert.equal(notificationClass("Pending"), "");
});

test("keeps the complete chronological tracking timeline and deduplicates refreshes", () => {
  const existing = [
    { status: "Picked up", location: "Origin", time: "2026-12-10 09:00", src: "carrier page" },
    { status: "Manual note", location: "Desk", time: "2026-12-10 10:00", src: "manual" },
    { status: "In transit", location: "Hub", time: "2026-12-11 12:00", src: "carrier page, read 2026-12-11 12:05" },
  ];
  const incoming = [
    { status: "In transit", location: "Hub", time: "2026-12-11 12:00", src: "carrier page" },
    { status: "Delivered", location: "Destination", time: "2026-12-12 15:00", src: "carrier page" },
  ];
  const timeline = mergeTimelineHistory(existing, incoming);

  assert.deepEqual(timeline.map((event) => event.status), [
    "Picked up",
    "Manual note",
    "In transit",
    "Delivered",
  ]);
});

test("keeps only AI-extracted tracking events present in the carrier page text", async () => {
  const env = {
    AI: {
      async run() {
        return {
          response: JSON.stringify({
            found: true,
            events: [
              { status: "Delivered", location: "Main Hub", time: "2026-12-12 08:15" },
              { status: "Out for delivery", location: "Unknown Depot", time: "2026-12-12 07:00" },
            ],
          }),
        };
      },
    },
  };
  const events = await extractCarrierEvents(
    env,
    "dhl",
    "TRACK123456",
    "Tracking number TRACK123456. 2026-12-12 08:15 Delivered at Main Hub.",
  );
  assert.deepEqual(events, [
    { status: "Delivered", location: "Main Hub", time: "2026-12-12 08:15" },
  ]);
});

test("uses 17TRACK as the default lookup for every carrier and honors custom links", () => {
  for (const carrier of ["jp", "dhl", "qatar", "other"]) {
    const result = trackingPageUrl({ carrier, tracking: "CP003142498NP" });
    assert.equal(result.url, "https://t.17track.net/en#nums=CP003142498NP");
    assert.equal(result.is17Track, true);
  }

  const custom = trackingPageUrl({
    carrier: "jp",
    tracking: "CP003142498NP",
    link: "https://track.example/parcel",
  });
  assert.equal(custom.url, "https://track.example/parcel");
  assert.equal(custom.is17Track, false);
});

test("17TRACK lookups skip legacy carrier form interactions", async () => {
  const page = {
    async setDefaultNavigationTimeout() {},
    async goto(url) {
      this.url = url;
    },
    async waitForFunction(_predicate, _options, tracking) {
      this.waitedForTracking = tracking;
    },
    async evaluate() {
      return "TRACK123456 Sync Time: 2026-12-15 06:57 In transit";
    },
    async close() {},
    locator() {
      throw new Error("17TRACK results must not use the DPEX form.");
    },
  };
  const browser = { async newPage() { return page; } };
  const env = {
    AI: {
      async run() {
        return {
          response: JSON.stringify({
            found: true,
            events: [{ status: "In transit", location: "", time: "" }],
          }),
        };
      },
    },
  };

  const result = await readCarrierPage(browser, env, {
    carrier: "dpex",
    tracking: "TRACK123456",
  });

  assert.equal(page.url, "https://t.17track.net/en#nums=TRACK123456");
  assert.equal(page.waitedForTracking, "TRACK123456");
  assert.equal(result.events[0].status, "In transit");
});

test("reports Browser Run rate limits with a retry instruction", async () => {
  const response = browserRunFailure(
    new Error("Unable to create new browser code: 429: message: Rate limit exceeded"),
  );
  assert.equal(response.status, 429);
  assert.match((await response.json()).error, /quota to reset/);
});

test("reports missing email configuration without making a provider request", () => {
  const recipients = ["configured-recipient"];
  assert.match(emailConfigurationIssue({}, recipients), /RESEND_API_KEY/);
  assert.match(
    emailConfigurationIssue({ RESEND_API_KEY: "configured" }, recipients),
    /RESEND_FROM_EMAIL/,
  );
  assert.match(
    emailConfigurationIssue({
      RESEND_API_KEY: "configured",
      RESEND_FROM_EMAIL: "Track Your Parcel <alerts@example.com>",
    }, []),
    /admin recipient/,
  );
  assert.equal(
    emailConfigurationIssue({
      RESEND_API_KEY: "configured",
      RESEND_FROM_EMAIL: "Track Your Parcel <alerts@example.com>",
    }, recipients),
    "",
  );
  assert.match(
    emailConfigurationIssue({
      RESEND_API_KEY: "configured",
      RESEND_FROM_EMAIL: "Track Your Parcel",
    }, recipients),
    /verified email address/,
  );
});

test("sends email alerts using a verified Resend sender address", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response("{}", { status: 200 });
  };
  try {
    const sent = await sendEmail({
      RESEND_API_KEY: "resend-token",
      RESEND_FROM_EMAIL: "Track Your Parcel <alerts@example.com>",
    }, ["admin@example.com"], "Delivery Delivered", "Delivery status");
    assert.equal(sent, 1);
    assert.equal(requestUrl, "https://api.resend.com/emails");
    assert.equal(requestOptions.headers.authorization, "Bearer resend-token");
    assert.deepEqual(JSON.parse(requestOptions.body).from, "Track Your Parcel <alerts@example.com>");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("sends WhatsApp alerts through Meta using the configured approved template", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response("{}", { status: 200 });
  };
  try {
    const sent = await sendWhatsApp({
      WHATSAPP_ACCESS_TOKEN: "meta-token",
      WHATSAPP_PHONE_NUMBER_ID: "123456789",
      WHATSAPP_TEMPLATE_NAME: "tracking_status_alert",
    }, ["+14155552671"], ["BOOKING1", "TRACK123", "Delivered", "Hub", "10:00"]);
    assert.equal(sent, 1);
    assert.equal(requestUrl, "https://graph.facebook.com/v23.0/123456789/messages");
    assert.equal(requestOptions.headers.authorization, "Bearer meta-token");
    const payload = JSON.parse(requestOptions.body);
    assert.equal(payload.to, "14155552671");
    assert.equal(payload.template.name, "tracking_status_alert");
    assert.deepEqual(
      payload.template.components[0].parameters.map((parameter) => parameter.text),
      ["BOOKING1", "TRACK123", "Delivered", "Hub", "10:00"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("requires a configured service token for background tracking endpoints", async () => {
  const request = new Request("https://tracking.example/api/automation/bookings");
  const missingSecret = await worker.fetch(request, {});
  assert.equal(missingSecret.status, 401);

  const wrongToken = await worker.fetch(
    new Request("https://tracking.example/api/automation/bookings", {
      headers: { authorization: `Bearer ${"x".repeat(32)}` },
    }),
    { TRACKER_SERVICE_TOKEN: "y".repeat(32) },
  );
  assert.equal(wrongToken.status, 401);
});

test("generates a readable PDF document for the daily attachment", async () => {
  const pdf = makePdf(["Daily report", "Booking: TEST"]);
  assert.equal(new TextDecoder().decode(pdf.slice(0, 8)), "%PDF-1.4");
  assert.match(new TextDecoder().decode(pdf), /%%EOF$/);
  const document = await getDocument({
    data: pdf,
    disableFontFace: true,
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;
  try {
    const page = await document.getPage(1);
    const content = await page.getTextContent();
    assert.match(content.items.map((item) => item.str).join(" "), /Tracking Bot - Daily Delivery Summary/);
  } finally {
    await document.destroy();
  }
});
