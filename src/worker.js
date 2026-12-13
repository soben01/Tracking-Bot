const SESSION_COOKIE = "tracking_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;

const json = (body, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(left, right) {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    difference |= (a[i] || 0) ^ (b[i] || 0);
  }
  return difference === 0;
}

function sessionToken(request) {
  const cookies = request.headers.get("cookie") || "";
  const cookie = cookies.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  return cookie ? cookie.slice(SESSION_COOKIE.length + 1) : "";
}

function sessionCookie(token, maxAge) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=${maxAge}`;
}

async function hasSession(request, env) {
  const token = sessionToken(request);
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const tokenHash = await sha256(token);
  const session = await env.DB.prepare(
    "SELECT token_hash FROM sessions WHERE token_hash = ? AND expires_at > ?",
  ).bind(tokenHash, Date.now()).first();
  return Boolean(session);
}

async function createSession(request, env) {
  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const clientKey = await sha256(ip);
  await env.DB.prepare(
    "DELETE FROM login_attempts WHERE window_started_at <= ?",
  ).bind(now - LOGIN_WINDOW_MS).run();
  const attempt = await env.DB.prepare(
    "SELECT attempts, window_started_at FROM login_attempts WHERE client_key = ?",
  ).bind(clientKey).first();

  if (attempt && attempt.attempts >= LOGIN_MAX_ATTEMPTS) {
    const retryAfter = Math.max(1, Math.ceil(
      (attempt.window_started_at + LOGIN_WINDOW_MS - now) / 1000,
    ));
    return json(
      { error: "Too many failed sign-in attempts. Try again later." },
      429,
      { "retry-after": String(retryAfter) },
    );
  }

  const input = await request.json().catch(() => null);
  if (!input || typeof input.passcode !== "string" || input.passcode.length > 256) {
    return json({ error: "Enter the admin passcode." }, 400);
  }

  const expected = env.ADMIN_PASSCODE;
  if (typeof expected !== "string" || expected.length < 16) {
    return json({ error: "Admin sign-in is not configured with a strong passcode." }, 503);
  }

  if (!constantTimeEqual(input.passcode, expected)) {
    await env.DB.prepare(
      `INSERT INTO login_attempts (client_key, attempts, window_started_at)
       VALUES (?, 1, ?)
       ON CONFLICT(client_key) DO UPDATE SET
         attempts = CASE
           WHEN login_attempts.window_started_at <= ? THEN 1
           ELSE login_attempts.attempts + 1
         END,
         window_started_at = CASE
           WHEN login_attempts.window_started_at <= ? THEN excluded.window_started_at
           ELSE login_attempts.window_started_at
         END`,
    ).bind(clientKey, now, now - LOGIN_WINDOW_MS, now - LOGIN_WINDOW_MS).run();
    return json({ error: "Invalid admin passcode." }, 401);
  }

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
    ).bind(await sha256(token), now, expiresAt),
    env.DB.prepare("DELETE FROM login_attempts WHERE client_key = ?").bind(clientKey),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
  ]);
  return json(
    { authenticated: true },
    200,
    { "set-cookie": sessionCookie(token, SESSION_TTL_SECONDS) },
  );
}

function validBooking(value) {
  const gatepassItem = value && typeof value.gatepassId === "string" && value.gatepassId.trim().length > 0;
  return value &&
    typeof value.id === "string" && value.id.length > 0 && value.id.length <= 120 &&
    typeof value.booking === "string" && value.booking.trim().length > 0 &&
    typeof value.tracking === "string" && (gatepassItem || value.tracking.trim().length > 0) &&
    typeof value.carrier === "string" && (gatepassItem || value.carrier.trim().length > 0);
}

function validGatepass(value) {
  return value &&
    value.copy === "office" &&
    typeof value.gatepass_number === "string" &&
    /^[A-Z0-9-]{1,60}$/i.test(value.gatepass_number.trim()) &&
    typeof value.issued_at === "string" && value.issued_at.trim().length > 0 &&
    typeof value.status === "string" && value.status.trim().length > 0 &&
    Array.isArray(value.manifest) &&
    value.manifest.length > 0 && value.manifest.length <= 100 &&
    value.manifest.every((item) =>
      item &&
      typeof item.reference === "string" && item.reference.trim().length > 0 &&
      typeof item.receiver === "string" && item.receiver.trim().length > 0 &&
      Number.isInteger(item.parcels) && item.parcels > 0 && item.parcels <= 100 &&
      Number.isFinite(item.weight_kg) && item.weight_kg >= 0
    );
}

function gatepassBooking(gatepass, item, now) {
  const id = `${gatepass.gatepass_number}_${item.reference}`.replace(/[^\w-]/g, "").slice(0, 120);
  return {
    id,
    booking: item.reference.trim(),
    tracking: "",
    carrier: "",
    status: "Pending",
    location: "",
    time: "",
    history: [],
    gatepassId: gatepass.gatepass_number,
    receiver: item.receiver.trim(),
    address: typeof item.address === "string" ? item.address.trim() : "",
    recipientPhone: typeof item.recipient_phone === "string" ? item.recipient_phone.trim() : "",
    parcelCount: item.parcels,
    weightKg: item.weight_kg,
    created: now,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    try {
      if (url.pathname === "/api/login") {
        return request.method === "POST"
          ? await createSession(request, env)
          : json({ error: "Method not allowed." }, 405);
      }

      if (url.pathname === "/api/logout") {
        if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
        const token = sessionToken(request);
        if (/^[a-f0-9]{64}$/.test(token)) {
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
            .bind(await sha256(token)).run();
        }
        return json(
          { authenticated: false },
          200,
          { "set-cookie": sessionCookie("", 0) },
        );
      }

      if (url.pathname === "/api/session") {
        if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
        if (!await hasSession(request, env)) {
          return json({ error: "Sign in to access the dashboard." }, 401);
        }
        return json({ authenticated: true });
      }

      if (!await hasSession(request, env)) {
        return json({ error: "Sign in to access the dashboard." }, 401);
      }

      if (url.pathname === "/api/bookings" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT data FROM bookings ORDER BY created DESC",
        ).all();
        return json(results.map((row) => JSON.parse(row.data)));
      }

      if (url.pathname === "/api/bookings" && request.method === "POST") {
        const booking = await request.json();
        if (!validBooking(booking)) {
          return json({ error: "Booking, tracking number, carrier, and id are required." }, 400);
        }
        const now = Date.now();
        const data = JSON.stringify({ ...booking, updated: now });
        await env.DB.prepare(
          `INSERT INTO bookings (id, booking, tracking, carrier, created, updated, data)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             booking = excluded.booking,
             tracking = excluded.tracking,
             carrier = excluded.carrier,
             updated = excluded.updated,
             data = excluded.data`,
        ).bind(
          booking.id,
          booking.booking.trim(),
          booking.tracking.trim(),
          booking.carrier.trim(),
          booking.created || now,
          now,
          data,
        ).run();
        return json(JSON.parse(data));
      }

      if (url.pathname === "/api/gatepasses" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT data FROM gatepasses ORDER BY issued_at DESC",
        ).all();
        return json(results.map((row) => JSON.parse(row.data)));
      }

      if (url.pathname === "/api/gatepasses" && request.method === "POST") {
        const input = await request.json();
        if (!validGatepass(input)) {
          return json({ error: "Upload a valid Office Copy with a gate pass number and manifest." }, 400);
        }

        const now = Date.now();
        const gatepass = {
          copy: "office",
          gatepass_number: input.gatepass_number.trim(),
          issued_at: input.issued_at.trim(),
          status: input.status.trim(),
          origin_hub: typeof input.origin_hub === "string" ? input.origin_hub.trim() : "",
          destination: typeof input.destination === "string" ? input.destination.trim() : "",
          vehicle_no: typeof input.vehicle_no === "string" ? input.vehicle_no.trim() : "",
          driver_name: typeof input.driver_name === "string" ? input.driver_name.trim() : "",
          driver_phone: typeof input.driver_phone === "string" ? input.driver_phone.trim() : "",
          license_no: typeof input.license_no === "string" ? input.license_no.trim() : "",
          issued_by: typeof input.issued_by === "string" ? input.issued_by.trim() : "",
          total_bags: Number.isInteger(input.total_bags) ? input.total_bags : 0,
          total_parcels: Number.isInteger(input.total_parcels) ? input.total_parcels : 0,
          total_weight_kg: Number.isFinite(input.total_weight_kg) ? input.total_weight_kg : 0,
          manifest: input.manifest.map((item) => ({
            row: Number.isInteger(item.row) ? item.row : 0,
            type: typeof item.type === "string" ? item.type.trim() : "Courier",
            reference: item.reference.trim(),
            receiver: item.receiver.trim(),
            address: typeof item.address === "string" ? item.address.trim() : "",
            recipient_phone: typeof item.recipient_phone === "string" ? item.recipient_phone.trim() : "",
            parcels: item.parcels,
            weight_kg: item.weight_kg,
          })),
        };
        const gatepassData = JSON.stringify(gatepass);
        const statements = [
          env.DB.prepare(
            `INSERT INTO gatepasses (id, gatepass_number, status, issued_at, created, updated, data)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               status = excluded.status,
               issued_at = excluded.issued_at,
               updated = excluded.updated,
               data = excluded.data`,
          ).bind(
            gatepass.gatepass_number,
            gatepass.gatepass_number,
            gatepass.status,
            gatepass.issued_at,
            now,
            now,
            gatepassData,
          ),
        ];

        for (const item of gatepass.manifest) {
          const booking = gatepassBooking(gatepass, item, now);
          const data = JSON.stringify(booking);
          statements.push(
            env.DB.prepare(
              `INSERT INTO bookings (id, booking, tracking, carrier, created, updated, data)
               VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO NOTHING`,
            ).bind(
              booking.id,
              booking.booking,
              booking.tracking,
              booking.carrier,
              now,
              now,
              data,
            ),
          );
        }

        await env.DB.batch(statements);
        return json({ gatepass, imported: gatepass.manifest.length }, 201);
      }

      const deleteMatch = url.pathname.match(/^\/api\/bookings\/([^/]+)$/);
      if (deleteMatch && request.method === "DELETE") {
        const id = decodeURIComponent(deleteMatch[1]);
        await env.DB.prepare("DELETE FROM bookings WHERE id = ?").bind(id).run();
        return new Response(null, { status: 204 });
      }

      return json({ error: "Not found." }, 404);
    } catch (error) {
      console.error("Tracking API request failed:", error);
      return json({ error: "The database request failed." }, 500);
    }
  },
};
