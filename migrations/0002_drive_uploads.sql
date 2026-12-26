-- Unfinished uploads never appear in the drive or in public file listings.
CREATE TABLE IF NOT EXISTS drive_uploads (
  id TEXT PRIMARY KEY,
  upload_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  bytes INTEGER NOT NULL,
  name TEXT NOT NULL,
  folder TEXT NOT NULL,
  published INTEGER NOT NULL CHECK (published IN (0, 1)),
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'finishing', 'cancelling')),
  created INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE IF NOT EXISTS drive_parts (
  upload TEXT NOT NULL REFERENCES drive_uploads(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  etag TEXT NOT NULL,
  PRIMARY KEY (upload, part)
) STRICT;
