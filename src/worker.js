const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function authorized(request, env) {
  const expected = env.TRACKING_API_TOKEN;
  const supplied = request.headers.get("authorization") || "";
  return Boolean(expected && supplied === `Bearer ${expected}`);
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

    if (!authorized(request, env)) {
      return json({ error: "Unauthorized. Enter the database access code." }, 401);
    }

    try {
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
