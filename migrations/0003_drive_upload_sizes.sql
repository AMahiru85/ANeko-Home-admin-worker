-- No row is needed for uploads using the original part size.
CREATE TABLE IF NOT EXISTS drive_upload_sizes (
  upload TEXT PRIMARY KEY REFERENCES drive_uploads(id) ON DELETE CASCADE,
  part_bytes INTEGER NOT NULL CHECK (part_bytes > 0)
) STRICT;
