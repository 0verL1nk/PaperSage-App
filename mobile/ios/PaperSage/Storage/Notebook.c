#include "Notebook.h"
#include <sqlite3.h>
#include <stdlib.h>
#include <string.h>

struct PSRows {
    sqlite3 *db;
    sqlite3_stmt *query;
};

static int run(sqlite3 *db, const char *sql) {
    return sqlite3_exec(db, sql, NULL, NULL, NULL) == SQLITE_OK;
}

static sqlite3 *connectDB(const char *path, int create) {
    sqlite3 *db = NULL;
    int flags = SQLITE_OPEN_READWRITE | (create ? SQLITE_OPEN_CREATE : 0);
#ifdef SQLITE_OPEN_FILEPROTECTION_COMPLETE
    flags |= SQLITE_OPEN_FILEPROTECTION_COMPLETE;
#endif
    if (sqlite3_open_v2(path, &db, flags, NULL) != SQLITE_OK) goto error;
    sqlite3_busy_timeout(db, 1500);
    if (!run(db, "PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA foreign_keys=ON;")) goto error;
    if (create && !run(db,
        "CREATE TABLE IF NOT EXISTS drafts("
        " number INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, name TEXT NOT NULL,"
        " head INTEGER NOT NULL CHECK(head>0));"
        "CREATE TABLE IF NOT EXISTS pages("
        " id TEXT NOT NULL REFERENCES drafts(id), rev INTEGER NOT NULL,"
        " stamp INTEGER NOT NULL, location INTEGER NOT NULL, span INTEGER NOT NULL,"
        " seal TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY(id,rev));")) goto error;
    return db;
error:
    sqlite3_close(db);
    return NULL;
}

void ps_close(PSRows *rows) {
    if (!rows) return;
    sqlite3_finalize(rows->query);
    sqlite3_close(rows->db);
    free(rows);
}

static PSRows *query(const char *path, const char *sql, int create) {
    PSRows *rows = calloc(1, sizeof(*rows));
    if (!rows) return NULL;
    rows->db = connectDB(path, create);
    if (!rows->db || sqlite3_prepare_v2(rows->db, sql, -1, &rows->query, NULL) != SQLITE_OK) {
        ps_close(rows);
        return NULL;
    }
    return rows;
}

PSRows *ps_recent(const char *path) {
    return query(path,
        "SELECT d.number,d.id,d.name,d.head,p.stamp FROM drafts d "
        "LEFT JOIN pages p ON p.id=d.id AND p.rev=d.head "
        "ORDER BY p.stamp DESC,d.number DESC", 1);
}

PSRows *ps_open(const char *path, const char *identifier, int previous) {
    PSRows *rows = query(path,
        "SELECT d.number,d.id,d.name,p.rev,p.stamp,p.location,p.span,p.seal,p.body "
        "FROM drafts d JOIN pages p ON p.id=d.id AND p.rev=d.head-?2 WHERE d.id=?1", 0);
    if (!rows || sqlite3_bind_text(rows->query, 1, identifier, -1, SQLITE_TRANSIENT) ||
        sqlite3_bind_int(rows->query, 2, previous ? 1 : 0)) {
        ps_close(rows);
        return NULL;
    }
    return rows;
}

int ps_next(PSRows *rows, PSRow *out) {
    if (!rows || !out) return PS_IO;
    sqlite3_stmt *q = rows->query;
    int step = sqlite3_step(q);
    if (step == SQLITE_DONE) return 0;
    if (step != SQLITE_ROW) return PS_IO;
    *out = (PSRow){0};
    out->number = sqlite3_column_int64(q, 0);
    out->identifier = (const char *)sqlite3_column_text(q, 1);
    out->name = (const char *)sqlite3_column_text(q, 2);
    out->revision = sqlite3_column_int64(q, 3);
    out->stamp = sqlite3_column_int64(q, 4);
    if (!out->identifier || !out->name || out->number <= 0 || out->revision <= 0 ||
        strlen(out->identifier) != (size_t)sqlite3_column_bytes(q, 1) ||
        strlen(out->name) != (size_t)sqlite3_column_bytes(q, 2)) return PS_IO;
    if (sqlite3_column_count(q) == 5) return 1;
    out->location = sqlite3_column_int64(q, 5);
    out->span = sqlite3_column_int64(q, 6);
    out->seal = (const char *)sqlite3_column_text(q, 7);
    if (!out->seal || strlen(out->seal) != 64 || sqlite3_column_bytes(q, 7) != 64 ||
        sqlite3_column_type(q, 8) != SQLITE_BLOB) return PS_IO;
    out->bytes = sqlite3_column_blob(q, 8);
    out->count = sqlite3_column_bytes(q, 8);
    if (!out->bytes && (out->count || sqlite3_errcode(rows->db) == SQLITE_NOMEM)) return PS_IO;
    return 1;
}

static int verified(const char *path, const PSRow *want) {
    PSRows *rows = ps_open(path, want->identifier, 0);
    PSRow got;
    int ok = ps_next(rows, &got) == 1 &&
        !strcmp(got.identifier, want->identifier) && !strcmp(got.name, want->name) &&
        got.revision == want->revision && got.stamp == want->stamp &&
        got.location == want->location && got.span == want->span &&
        !strcmp(got.seal, want->seal) && got.count == want->count &&
        (!got.count || !memcmp(got.bytes, want->bytes, (size_t)got.count));
    ps_close(rows);
    return ok;
}

static int moveHead(sqlite3 *db, const PSRow *r, int64_t base, const char *baseSeal) {
    sqlite3_stmt *s = NULL;
    const char *sql = base == 0
        ? "INSERT INTO drafts(id,name,head) VALUES(?1,?2,1) ON CONFLICT(id) DO NOTHING"
        : "UPDATE drafts SET head=head+1 WHERE id=?1 AND name=?2 AND head=?3 AND "
          "EXISTS(SELECT 1 FROM pages WHERE id=?1 AND rev=?3 AND seal=?4)";
    int result = PS_IO;
    if (sqlite3_prepare_v2(db, sql, -1, &s, NULL) ||
        sqlite3_bind_text(s, 1, r->identifier, -1, SQLITE_STATIC) ||
        sqlite3_bind_text(s, 2, r->name, -1, SQLITE_STATIC)) goto done;
    if (base && (sqlite3_bind_int64(s, 3, base) ||
        sqlite3_bind_text(s, 4, baseSeal, -1, SQLITE_STATIC))) goto done;
    if (sqlite3_step(s) == SQLITE_DONE) result = sqlite3_changes(db) == 1 ? PS_OK : PS_CONFLICT;
done:
    sqlite3_finalize(s);
    return result;
}

static int append(sqlite3 *db, const PSRow *r) {
    sqlite3_stmt *s = NULL;
    int ok = 0;
    if (sqlite3_prepare_v2(db, "INSERT INTO pages(id,rev,stamp,location,span,seal,body) "
                              "VALUES(?1,?2,?3,?4,?5,?6,?7)", -1, &s, NULL) ||
        sqlite3_bind_text(s, 1, r->identifier, -1, SQLITE_STATIC) ||
        sqlite3_bind_int64(s, 2, r->revision) || sqlite3_bind_int64(s, 3, r->stamp) ||
        sqlite3_bind_int64(s, 4, r->location) || sqlite3_bind_int64(s, 5, r->span) ||
        sqlite3_bind_text(s, 6, r->seal, -1, SQLITE_STATIC) ||
        sqlite3_bind_blob(s, 7, r->count ? r->bytes : "", r->count, SQLITE_STATIC) ||
        sqlite3_step(s) != SQLITE_DONE || sqlite3_changes(db) != 1) goto done;
    sqlite3_finalize(s);
    s = NULL;
    if (sqlite3_prepare_v2(db, "DELETE FROM pages WHERE id=?1 AND rev<?2", -1, &s, NULL) ||
        sqlite3_bind_text(s, 1, r->identifier, -1, SQLITE_STATIC) ||
        sqlite3_bind_int64(s, 2, r->revision - 1)) goto done;
    ok = sqlite3_step(s) == SQLITE_DONE;
done:
    sqlite3_finalize(s);
    return ok;
}

#ifdef PS_TEST
extern int ps_fault(sqlite3 *db, int point);
#endif

int ps_save(const char *path, const char *identifier, const char *name,
            int64_t base, const char *baseSeal, int64_t stamp,
            int64_t location, int64_t span, const char *seal,
            const void *bytes, int count) {
    if (!identifier || !*identifier || !name || !seal || strlen(seal) != 64 ||
        base < 0 || base == INT64_MAX || (base && (!baseSeal || strlen(baseSeal) != 64)) ||
        count < 0 || (count && !bytes) || location < 0 || span < 0) return PS_IO;
    PSRow want = {.identifier=identifier, .name=name, .revision=base+1, .stamp=stamp,
                  .location=location, .span=span, .seal=seal, .bytes=bytes, .count=count};
    sqlite3 *db = connectDB(path, base == 0);
    if (!db) return PS_IO;
    int result = PS_IO;
#ifdef PS_TEST
    ps_fault(db, 0);
#endif
    if (!run(db, "BEGIN IMMEDIATE")) goto done;
    result = moveHead(db, &want, base, baseSeal);
    if (result != PS_OK) goto done;
    result = PS_IO;
    if (!append(db, &want)) goto done;
#ifdef PS_TEST
    ps_fault(db, 1);
#endif
    result = run(db, "COMMIT") ? PS_OK : PS_UNVERIFIED;
done:
    if (!sqlite3_get_autocommit(db)) run(db, "ROLLBACK");
    sqlite3_close(db);
    if (result == PS_IO) return PS_IO;
#ifdef PS_TEST
    if (ps_fault(NULL, 2)) return PS_UNVERIFIED;
#endif
    // An exact replay following lost acknowledgement is safe. A different
    // request based on the same old revision can never move the head again.
    if (verified(path, &want)) return PS_OK;
    return result == PS_CONFLICT ? PS_CONFLICT : PS_UNVERIFIED;
}
