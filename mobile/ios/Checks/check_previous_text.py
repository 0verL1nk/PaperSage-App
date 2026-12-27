"""A cursor move must not consume the only saved copy of a different text."""
import os
from pathlib import Path
import tempfile
import uuid
from check_store import build, read, request, rows


def check():
    if not __debug__:
        raise RuntimeError("Run without -O")
    with tempfile.TemporaryDirectory() as root:
        api = build(Path(root), False)
        db = os.fsencode(Path(root) / "history.db")
        key = str(uuid.uuid4()).upper().encode()
        name = b"notes.txt"
        first = "初稿".encode()
        revised = "修订稿".encode()
        seal = b""
        for base, (data, caret) in enumerate([(first, 0), (revised, 0), (revised, 1)]):
            req = request(db, key, name, base, seal, base + 1, data, caret)
            if api.ps_save(*req) != 0:
                raise SystemExit(f"Save {base + 1} failed")
            read(api, req)
            seal = req[8]
            if base >= 1:
                prior = rows(api, db, key, 1)
                if len(prior) != 1 or prior[0][-1] != first:
                    raise SystemExit(f"Save {base + 1}: previous distinct text unavailable after save")
        print("PASS cursor-only save retained the previous distinct text")


if __name__ == "__main__":
    check()
