CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  booking TEXT NOT NULL,
  tracking TEXT NOT NULL,
  carrier TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  data TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS bookings_created_idx ON bookings (created DESC);
