CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category_en TEXT NOT NULL DEFAULT '',
  title_en TEXT NOT NULL DEFAULT '',
  body_en TEXT NOT NULL DEFAULT '',
  minutes INTEGER NOT NULL,
  minutes_en INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS posts_by_date ON posts(date DESC);

-- R2 keys are derived from immutable IDs; renaming a file never copies the object.
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('gallery', 'drive')),
  name TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  folder TEXT NOT NULL DEFAULT '',
  folder_en TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  bytes INTEGER NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS files_by_kind ON files(kind, published, created DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  sender TEXT NOT NULL,
  address TEXT NOT NULL,
  date TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  folder TEXT NOT NULL DEFAULT 'inbox' CHECK (folder IN ('inbox', 'archive', 'trash')),
  unread INTEGER NOT NULL DEFAULT 1,
  starred INTEGER NOT NULL DEFAULT 0,
  draft TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS messages_by_date ON messages(date DESC);
