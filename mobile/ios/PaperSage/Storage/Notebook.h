#ifndef PAPER_SAGE_NOTEBOOK_H
#define PAPER_SAGE_NOTEBOOK_H
#include <stdint.h>

// All paths are private database paths. No source URL ever enters this layer.
#define PS_OK 0
#define PS_CONFLICT -1
#define PS_IO -2
#define PS_UNVERIFIED -3

typedef struct PSRows PSRows;
typedef struct {
    int64_t number, revision, stamp, location, span;
    const char *identifier, *name, *seal;
    const void *bytes;
    int count;
} PSRow;

// Pointers in a row are borrowed until the next step or close.
// recent only returns number, identifier, name, revision, stamp (never bodies).
PSRows *ps_recent(const char *path);
PSRows *ps_open(const char *path, const char *identifier, int previous);
int ps_next(PSRows *rows, PSRow *out); // 1 row, 0 done, negative error
void ps_close(PSRows *rows);

// base=0 creates a new document. The same frozen request can be replayed
// after an uncertain commit. Success includes a second connection's read.
int ps_save(const char *path, const char *identifier, const char *name,
            int64_t base, const char *baseSeal, int64_t stamp,
            int64_t location, int64_t span, const char *seal,
            const void *bytes, int count);
#endif
