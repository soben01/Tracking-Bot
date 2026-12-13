CREATE TABLE IF NOT EXISTS gatepasses (
  id TEXT PRIMARY KEY,
  gatepass_number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  data TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS gatepasses_issued_idx
  ON gatepasses (issued_at DESC);
