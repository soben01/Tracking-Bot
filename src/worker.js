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
  return value &&
    typeof value.id === "string" && value.id.length > 0 && value.id.length <= 120 &&
    typeof value.booking === "string" && value.booking.trim().length > 0 &&
    typeof value.tracking === "string" && value.tracking.trim().length > 0 &&
    typeof value.carrier === "string" && value.carrier.trim().length > 0;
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
