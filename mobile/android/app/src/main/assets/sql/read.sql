SELECT d.*, v.rev, v.ticket, v.payload, v.digest, v.bytes, v.anchor, v.focus, v.scroll_y
FROM drafts AS d JOIN versions AS v ON d.id = v.id
WHERE d.id = ? ORDER BY v.rev DESC LIMIT 1 OFFSET ?
