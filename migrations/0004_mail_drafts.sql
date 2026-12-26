-- Only drafts are stored locally for IMAP mail; the mailbox remains authoritative.
CREATE TABLE IF NOT EXISTS mail_drafts (
  id TEXT PRIMARY KEY,
  draft TEXT NOT NULL
) STRICT;
