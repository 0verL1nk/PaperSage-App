CREATE TABLE drafts (
    copy_no INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    name TEXT,
    created INTEGER NOT NULL,
    source_digest TEXT NOT NULL,
    bom INTEGER NOT NULL CHECK (bom IN (0, 1)),
    crlf INTEGER NOT NULL CHECK (crlf IN (0, 1))
)
