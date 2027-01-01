"""Exercise the app's SQL assets with SQLite and the three external synthetic inputs.
This checks SQL on the host only. It does not run Kotlin or simulate an Android result.
"""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import os
import sqlite3
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
SQL = {p.stem: p.read_text(encoding='utf8') for p in (ROOT/'app/src/main/assets/sql').glob('*.sql')}
NAME = '雨后记录.tex'


def digest(data):
    return sha256(data).hexdigest()


def connect(path):
    db = sqlite3.connect(path)
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA synchronous=FULL")
    db.row_factory = sqlite3.Row
    return db


def create(db, key, raw, name=NAME):
    db.execute(SQL['new_draft'], (key, name, 100, digest(raw), int(raw.startswith(b'\xef\xbb\xbf')),
                                  int(b'\r\n' in raw)))
    assert append(db, key, 0, raw) == 1


def append(db, key, base, data, token='write'):
    count = db.execute(SQL['append'], (key, base + 1, token, data, digest(data), len(data),
                                       0, 0, 0, 100 + base, key, base)).rowcount
    if count:
        db.execute(SQL['prune'], (key, base))
    return count


def latest(db, key, offset=0):
    return db.execute(SQL['read'], (key, offset)).fetchone()


def check(db, key, expected, rev, phase):
    row = latest(db, key)
    assert row['id'] == key and row['rev'] == rev
    assert row['payload'] == expected and row['bytes'] == len(expected)
    assert row['digest'] == digest(expected)
    print(f"{key}{phase} r{rev} {len(expected)} {digest(expected)[:12]}")


def exercise(path, raw, edited, order):
    db = connect(path)
    with db:
        for table in ['drafts', 'versions']:
            db.execute(SQL[table])
        for key in order:
            create(db, key, raw[key], {'C': '临时想法.txt', 'D': None}.get(key, NAME))
    db.close()
    db = connect(path)
    rows = db.execute(SQL['recent']).fetchall()
    assert len(rows) == len(set(r['copy_no'] for r in rows)) == 4
    assert sum(r['name'] == NAME for r in rows) == 2
    for k in raw:
        check(db, k, raw[k], 1, '0')
        assert latest(db, k)['source_digest'] == digest(raw[k])
    for key in order:
        with db:
            assert append(db, key, 1, edited[key], 'second') == 1
        db.close()
        db = connect(path)
        check(db, key, edited[key], 2, '1')
        for k in order:
            assert latest(db, k)['payload'] == (edited[k] if order.index(k) <= order.index(key) else raw[k])
    with db:
        assert append(db, 'A', 1, b'stale') == 0
        assert append(db, 'absent', 1, b'stale') == 0
        assert db.execute(SQL['position'], (2, 2, 20, 'A', 2)).rowcount == 1
        assert db.execute(SQL['position'], (0, 0, 0, 'A', 1)).rowcount == 0
    assert latest(db, 'A')['scroll_y'] == 20
    with db:
        assert append(db, 'B', 2, raw['B']) == 1
    with db:
        assert append(db, 'B', 3, edited['B']) == 1
    assert latest(db, 'B', 1)['payload'] == raw['B'] and latest(db, 'B', 2) is None
    db.close()
    # One foreground child at a time exits without cleanup on either side of COMMIT.
    for phase in ('before', 'after'):
        child = subprocess.run([sys.executable, __file__, '--interrupt', str(path), phase], timeout=15)
        assert child.returncode == 17
        db = connect(path)
        assert latest(db, 'A')['payload'] == edited['A']
        if phase == 'before':
            assert latest(db, 'D')['payload'] == edited['D'] and latest(db, 'interrupted') is None
        else:
            assert latest(db, 'D')['payload'] == b'x' * 65536 and latest(db, 'interrupted')['rev'] == 1
        db.close()
    db = connect(path)
    # Two connections freeze the same base. Only the first writer may append.
    second = connect(path)
    base = latest(second, 'C')['rev']
    with db:
        assert append(db, 'C', base, edited['C'], 'winner') == 1
    with second:
        assert append(second, 'C', base, b'late') == 0
    assert latest(second, 'C')['ticket'] == 'winner'
    second.close()
    # A declared payload longer than the bytes offered to SQLite must be rejected.
    try:
        with db:
            db.execute(SQL['append'], ('A', 3, 'short', b'x', digest(b'xx'), 2, 0, 0, 0, 0, 'A', 2))
    except sqlite3.IntegrityError as exc:
        assert exc.sqlite_errorcode == sqlite3.SQLITE_CONSTRAINT_CHECK
    else:
        raise AssertionError('short payload accepted')
    pages = db.execute('PRAGMA page_count').fetchone()[0]
    db.execute(f'PRAGMA max_page_count={pages}')
    try:
        with db:
            append(db, 'A', 2, b'x' * 262144)
    except sqlite3.OperationalError as exc:
        assert exc.sqlite_errorcode == sqlite3.SQLITE_FULL
    else:
        raise AssertionError('SQLITE_FULL not reached')
    db.close()
    db = connect(path)
    assert latest(db, 'A')['payload'] == edited['A'] and latest(db, 'A', 1)['payload'] == raw['A']
    assert latest(db, 'B')['payload'] == edited['B']
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert db.execute('PRAGMA foreign_key_check').fetchall() == []
    db.close()
    print(order, 'PASS isolation, stale writes, positions, process exit before/after COMMIT, two connections, short payload, SQLITE_FULL, integrity')


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError("Run without -O")
    if sys.argv[1] == '--interrupt':
        db = connect(sys.argv[2])
        db.execute("PRAGMA cache_size = 2")
        db.execute("BEGIN IMMEDIATE")
        assert append(db, 'D', 2, b'x' * 65536) == 1
        create(db, 'interrupted', b'')
        if sys.argv[3] == 'after':
            db.commit()
        os._exit(17)
    archive = Path(sys.argv[1])
    before = digest(archive.read_bytes())
    with ZipFile(archive) as z:
        raw = dict(zip('ABC', [z.read('cases/' + p) for p in ['A/'+NAME, 'B/'+NAME, 'B/临时想法.txt']]))
    raw['D'] = b''
    edited = {}
    for k, offset, change, expected in [
        ('A', 78, '待核\r\n', '4b425e301056'), ('B', 81, '复看，\n', '183b11c769c8'),
        ('C', 44, '再看，', 'a2197b00a9b0'), ('D', 0, '雨后🌱\n再看', '2af853d6800b')
    ]:
        edited[k] = raw[k][:offset] + change.encode() + raw[k][offset:]
        assert digest(edited[k]).startswith(expected)
    print("SQLite", sqlite3.sqlite_version)
    with TemporaryDirectory(dir=ROOT) as tmp:
        for order in ('ABCD', 'BACD', 'DCBA'):
            exercise(Path(tmp)/order, raw, edited, order)
    assert digest(archive.read_bytes()) == before
    print("PASS input archive unchanged")
