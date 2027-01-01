CREATE TABLE versions (
    id TEXT NOT NULL REFERENCES drafts(id),
    rev INTEGER NOT NULL CHECK (rev > 0),
    ticket TEXT NOT NULL,
    payload BLOB NOT NULL,
    digest TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes = length(payload)),
    anchor INTEGER NOT NULL,
    focus INTEGER NOT NULL,
    scroll_y INTEGER NOT NULL,
    written INTEGER NOT NULL,
    PRIMARY KEY (id, rev)
)
