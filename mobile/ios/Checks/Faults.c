// Linked only by check_store.py. No hooks in the application target.
#include <sqlite3.h>
#include <stdlib.h>

static int mode;
void inject(int fault) { mode = fault; }
int ps_fault(sqlite3 *db, int point) {
    if (point == 0 && mode == 1) {
        if (sqlite3_exec(db, "PRAGMA max_page_count=1", NULL, NULL, NULL)) abort();
    }
    if (point == 1 && mode == 5) {
        if (sqlite3_exec(db, "UPDATE pages SET body=x'00' WHERE rev="
                            "(SELECT head FROM drafts WHERE drafts.id=pages.id)", NULL, NULL, NULL)) abort();
    }
    if (point == 1 && mode == 2) _Exit(71);
    if (point == 2 && mode == 3) _Exit(72);
    return point == 2 && mode == 4;
}
