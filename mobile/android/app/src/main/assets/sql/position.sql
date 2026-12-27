UPDATE versions SET anchor = ?, focus = ?, scroll_y = ?
WHERE id = ?4 AND rev = ?5 AND rev = (SELECT MAX(rev) FROM versions WHERE id = ?4)
