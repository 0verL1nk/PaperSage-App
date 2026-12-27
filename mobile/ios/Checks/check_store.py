"""Compile the app's SQLite translation unit, run it on synthetic data only."""
import argparse
import ctypes as c
import hashlib
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
S, L, I, P = c.c_char_p, c.c_int64, c.c_int, c.c_void_p


class Row(c.Structure):
    _fields_ = [(n, L) for n in ('number', 'revision', 'stamp', 'location', 'span')] + [
        ('identifier', S), ('name', S), ('seal', S), ('data', P), ('count', I)]


def build(directory, inject):
    lib = directory / ('fault.so' if inject else 'production.so')
    args = ['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-pedantic', '-O2', '-fPIC',
            '-shared', str(ROOT / 'PaperSage/Storage/Notebook.c')]
    if inject:
        args += ['-DPS_TEST', str(ROOT / 'Checks/Faults.c')]
    subprocess.run(args + ['-lsqlite3', '-o', str(lib)], check=True)
    api = c.CDLL(str(lib))
    api.ps_save.argtypes = [S, S, S, L, S, L, L, L, S, P, I]
    api.ps_open.argtypes = [S, S, I]
    api.ps_recent.argtypes = [S]
    api.ps_open.restype = api.ps_recent.restype = P
    api.ps_close.argtypes = [P]
    api.ps_close.restype = None
    api.ps_next.argtypes = [P, c.POINTER(Row)]
    if inject:
        api.inject.argtypes = [I]
        api.inject.restype = None
    return api


def rows(api, db, key=None, prior=0):
    cur = api.ps_recent(db) if key is None else api.ps_open(db, key, prior)
    assert cur
    result = []
    try:
        while True:
            r = Row()
            step = api.ps_next(cur, c.byref(r))
            if step == 0:
                return result
            assert step == 1
            result.append((r.identifier, r.name, r.revision, r.number, r.stamp, r.location,
                           r.span, r.seal, c.string_at(r.data, r.count) if r.count else b''))
    finally:
        api.ps_close(cur)


def digest(data):
    return hashlib.sha256(data).hexdigest().encode()


def request(db, key, name, rev, old, stamp, data, caret=0):
    span = 0
    header = b'\0'.join([key, name, str(rev+1).encode(), str(stamp).encode(),
                         str(caret).encode(), str(span).encode(), b''])
    return (db, key, name, rev, old, stamp, caret, span, digest(header + data), data, len(data))


def read(api, args, prior=0):
    db, key, name, rev, _, stamp, caret, span, seal, data, _ = args
    (row,) = rows(api, db, key, prior)
    assert row == (key, name, rev+1, row[3], stamp, caret, span, seal, data)
    return row[-1]


def examples(archive):
    if archive:
        with zipfile.ZipFile(archive) as z:
            for line in z.read('SHA256SUMS').decode().splitlines():
                expected, name = line.split('  ')
                assert digest(z.read(name)).decode() == expected
            a, b, ctext = [z.read('cases/' + p) for p in
                           ['A/雨后记录.tex', 'B/雨后记录.tex', 'B/临时想法.txt']]
    else:
        a = '% 本科观察笔记\r\n周二，八人沿着原来的路线绕行。\r\n周四，八人沿着原来的路线绕行。\r\n现场笔记留待核对。\r\n'.encode()
        b = '一段手稿。\n两种标识的方向不同。\n只有四人停下来看箭头。\n两种标识的方向不同。'.encode()
        ctext = '\ufeff先记一个细节，雨停了。\n🌱e\u0301观察者没有看清路标。\n\n'.encode()
    return [(a, 78, '待核\r\n', 'ebde14a8c41f', '4b425e301056'),
            (b, 81, '复看，\n', 'ff11473aad03', '183b11c769c8'),
            (ctext, 44, '再看，', 'd656e1536123', 'a2197b00a9b0'),
            (b'', 0, '雨后🌱\n再看', 'e3b0c44298fc', '2af853d6800b')]


def cases(api, db, samples, out):
    names = ['雨后记录.tex', '雨后记录.tex', '临时想法.txt', '']
    saved = {}
    assert not rows(api, db)
    for n, (raw, _, _, _, _) in enumerate(samples):
        key = str(uuid.uuid4()).upper().encode()
        first = request(db, key, names[n].encode(), 0, b'', n, raw)
        assert api.ps_save(*first) == 0
        saved[n] = first
    assert len(set(row[3] for row in rows(api, db))) == 4
    for n, (before, pos, insert, h0, h1) in enumerate(samples):
        tag = 'ABCD'[n]
        after = before[:pos] + insert.encode() + before[pos:]
        key, name = saved[n][1:3]
        for phase, content in enumerate([after, before, after], 1):
            change = request(db, key, name, phase, saved[n][8], 10*n+phase, content, phase)
            assert api.ps_save(*change) == 0
            read(api, saved[n], 1)
            saved[n] = change
            for wanted in saved.values():
                read(api, wanted)
            if phase >= 2:
                data = read(api, change)
                hx = digest(data).decode()[:12]
                assert hx == (h0 if phase == 2 else h1)
                print(f'{tag}{phase-2} rev={phase+1} bytes={len(data)} sha256={hx}')
                if out:
                    with (out / f'{tag}{phase-2}.bin').open('xb') as f:
                        f.write(data)
    with sqlite3.connect(db) as conn:
        assert conn.execute('SELECT count(*) FROM pages').fetchone() == (8,)
        assert conn.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    print('PASS 4 independent drafts / 16 commits / 8 readbacks / previous versions')


def failures(api, db):
    key = str(uuid.uuid4()).upper().encode()
    old = request(db, key, b'x.tex', 0, b'', 1, b'old')
    assert api.ps_save(*old) == api.ps_save(*old) == 0
    edit = request(db, key, b'x.tex', 1, old[8], 2, b'new')
    for bad in [request(db, key, b'y.tex', 1, old[8], 2, b'new'),
                request(db, key, b'x.tex', 1, b'0'*64, 2, b'new'),
                request(db, b'other', b'x.tex', 1, old[8], 2, b'new')]:
        assert api.ps_save(*bad) == -1
        read(api, old)
    api.inject(1)
    assert api.ps_save(*request(db, key, b'x.tex', 1, old[8], 2, b'x'*1048576)) == -2
    read(api, old)
    api.inject(0)
    with sqlite3.connect(db) as conn:
        conn.execute("CREATE TRIGGER deny BEFORE INSERT ON pages BEGIN SELECT RAISE(ABORT,'failure'); END")
    conn.close()
    assert api.ps_save(*edit) == -2
    ghost = request(db, b'ghost', b'x.tex', 0, b'', 1, b'bad')
    assert api.ps_save(*ghost) == -2
    assert len(rows(api, db)) == 1
    read(api, old)
    with sqlite3.connect(db) as conn:
        conn.execute('DROP TRIGGER deny')
    conn.close()
    for mode, code, wanted in [(2, 71, old), (3, 72, edit)]:
        pid = os.fork()
        if pid == 0:
            api.inject(mode)
            api.ps_save(*edit)
            os._exit(99)
        assert os.waitpid(pid, 0)[1] == code << 8
        read(api, wanted)
    assert api.ps_save(*edit) == 0
    pending = request(db, key, b'x.tex', 2, edit[8], 3, b'later')
    api.inject(4)
    assert api.ps_save(*pending) == -3
    api.inject(0)
    assert api.ps_save(*pending) == 0
    assert api.ps_save(*edit) == -1
    read(api, pending)
    read(api, edit, 1)
    # Both requests carry the same base. Exercise both possible arrival orders serially.
    for n, pair in enumerate([(b'A', b'B'), (b'B', b'A')]):
        writes = [request(db, key, b'x.tex', 3+n, pending[8], 4+n, body) for body in pair]
        assert [api.ps_save(*w) for w in writes] == [0, -1]
        pending = writes[0]
        read(api, pending)
    api.inject(5)
    damaged = request(db, key, b'x.tex', 5, pending[8], 6, b'check me')
    assert api.ps_save(*damaged) == -3
    api.inject(0)
    assert rows(api, db, key)[0][-1] != damaged[-2]
    read(api, pending, 1)
    print('PASS no ghost, corrupt readback rejected, previous preserved')
    print('PASS stale id/name/seal/base, quota, SQL abort, pre/post-commit exit, lost receipt, replay')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', type=Path)
    parser.add_argument('--readbacks', type=Path)
    opts = parser.parse_args()
    fingerprint = digest(opts.input.read_bytes()) if opts.input else None
    if opts.readbacks:
        opts.readbacks.mkdir()
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        normal, fault = build(root, False), build(root, True)
        print('SQLite', sqlite3.sqlite_version)
        cases(normal, os.fsencode(root / 'main.db'), examples(opts.input), opts.readbacks)
        for i in range(3):
            failures(fault, os.fsencode(root / f'test{i}.db'))
    if opts.input:
        assert digest(opts.input.read_bytes()) == fingerprint
        print('PASS input archive unchanged')


if __name__ == '__main__':
    main()
