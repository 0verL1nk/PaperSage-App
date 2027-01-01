SELECT d.id, d.name, d.copy_no, v.written, v.rev
FROM drafts AS d JOIN versions AS v ON d.id = v.id
WHERE v.rev = (SELECT MAX(rev) FROM versions WHERE id = d.id)
ORDER BY v.written DESC, d.copy_no DESC
