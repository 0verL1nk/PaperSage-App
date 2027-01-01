INSERT INTO versions (id, rev, ticket, payload, digest, bytes, anchor, focus, scroll_y, written)
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
WHERE COALESCE((SELECT MAX(rev) FROM versions WHERE id = ?), 0) = ?
