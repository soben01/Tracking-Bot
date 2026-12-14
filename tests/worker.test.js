import test from "node:test";
import assert from "node:assert/strict";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  emailConfigurationIssue,
  makePdf,
  mergeTimelineHistory,
  notificationClass,
  parseGatepassPdf,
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

test("reports missing email configuration without making a provider request", () => {
  const recipients = ["configured-recipient"];
  assert.match(emailConfigurationIssue({}, recipients), /RESEND_API_KEY/);
  assert.match(
    emailConfigurationIssue({ RESEND_API_KEY: "configured" }, recipients),
    /RESEND_FROM_EMAIL/,
  );
  assert.match(
    emailConfigurationIssue({ RESEND_API_KEY: "configured", RESEND_FROM_EMAIL: "configured-sender" }, []),
    /admin recipient/,
  );
  assert.equal(
    emailConfigurationIssue({ RESEND_API_KEY: "configured", RESEND_FROM_EMAIL: "configured-sender" }, recipients),
    "",
  );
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
