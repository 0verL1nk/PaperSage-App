package app.papersage.android

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException

@RunWith(AndroidJUnit4::class)
class StoreTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val file = File(context.noBackupFilesDir, "test-" + newId())
    private val store get() = Store(context, file)
    private fun imported(raw: String) = Manuscript.read("同名.tex", raw.byteInputStream(), null)

    @After fun cleanup() { SQLiteDatabase.deleteDatabase(file) }

    @Test fun reloadIndependentCopiesAndGuardTheBaseline() {
        val a = imported("相同\r\n相同\r\n")
        val b = imported("\uFEFF🌱e\u0301\n")
        val c = Manuscript.blank()
        for (draft in listOf(a, b, c)) store.save(Write(draft, draft.initial, 0))
        assertEquals(3, store.recent().map { it.number }.distinct().size)
        val loaded = store.load(a.id)
        val update = Write(loaded, Frame("相同\n中\n相同\n", 5), 1)
        store.save(update)
        assertThrows(Conflict::class.java) { store.save(update.copy(ticket = newId())) }
        assertArrayEquals("相同\r\n中\r\n相同\r\n".toByteArray(), raw(a.id))
        assertArrayEquals("\uFEFF🌱e\u0301\n".toByteArray(), raw(b.id))
        assertArrayEquals(byteArrayOf(), raw(c.id))
        assertEquals(a.initial, store.load(a.id, 1).initial)
        assertEquals(5, store.load(a.id).initial.focus)
    }

    @Test fun fullTransactionRollsBackAndUnknownCommitIsReconciled() {
        val draft = imported("起点")
        store.save(Write(draft, draft.initial, 0))
        val next = Write(store.load(draft.id), Frame("修改"), 1)
        assertThrows(IOException::class.java) {
            Store(context, file, beforeCommit = { throw IOException() }).save(next)
        }
        assertArrayEquals("起点".toByteArray(), raw(draft.id))
        assertThrows(IOException::class.java) {
            Store(context, file, afterCommit = { throw IOException() }).save(next)
        }
        assertEquals(2L, store.save(next).rev)
        assertEquals(2L, store.load(draft.id).rev)
        assertArrayEquals("修改".toByteArray(), raw(draft.id))
    }

    @Test fun badReadBackNeverAcknowledgedAndPreviousSurvives() {
        val original = imported("原样")
        store.save(Write(original, original.initial, 0))
        val next = Write(store.load(original.id), Frame("更新"), 1)
        assertThrows(Damaged::class.java) {
            Store(context, file, afterCommit = {
                SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READWRITE).use {
                    it.execSQL("UPDATE versions SET digest='bad' WHERE rev=2")
                }
            }).save(next)
        }
        assertEquals("原样", store.load(original.id, 1).initial.text)
        assertThrows(Damaged::class.java) { store.save(next) }
    }

    private fun raw(id: String): ByteArray =
        SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.OPEN_READONLY).use {
            it.rawQuery("SELECT payload FROM versions WHERE id=? ORDER BY rev DESC LIMIT 1", arrayOf(id)).use { c ->
                check(c.moveToFirst())
                c.getBlob(0)
            }
        }
}
