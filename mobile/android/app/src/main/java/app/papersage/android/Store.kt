package app.papersage.android

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import java.io.File

class Conflict : RuntimeException()
class Damaged : RuntimeException()
data class Recent(val id: String, val name: String?, val number: Long, val written: Long, val rev: Long)

class Store(
    private val context: Context,
    private val file: File = File(context.noBackupFilesDir, "manuscripts.db"),
    private val beforeCommit: () -> Unit = {},
    private val afterCommit: () -> Unit = {}
) {
    private val statements = mutableMapOf<String, String>()
    private fun sql(key: String) = statements.getOrPut(key) {
        context.assets.open("sql/$key.sql").bufferedReader().use { it.readText() }
    }

    private fun <T> database(block: (SQLiteDatabase) -> T): T {
        // The framework's default corruption handler may delete a damaged database.
        val db = SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.CREATE_IF_NECESSARY) {
            throw Damaged()
        }
        return db.use {
            it.setForeignKeyConstraintsEnabled(true)
            it.execSQL("PRAGMA synchronous = FULL")
            if (it.version == 0) it.atomic {
                if (it.version == 0) {
                    it.execSQL(sql("drafts"))
                    it.execSQL(sql("versions"))
                    it.version = 1
                }
            }
            if (it.version != 1) throw Damaged()
            block(it)
        }
    }

    private fun SQLiteDatabase.atomic(action: () -> Unit) {
        beginTransaction()
        try {
            action()
            setTransactionSuccessful()
        } finally {
            endTransaction()
        }
    }

    fun recent() = database { db ->
        db.rawQuery(sql("recent"), null).use { c ->
            buildList {
                while (c.moveToNext()) add(Recent(c.getString(0), c.getString(1), c.getLong(2), c.getLong(3), c.getLong(4)))
            }
        }
    }

    private data class Stored(val draft: Manuscript, val ticket: String, val payload: ByteArray)

    private fun SQLiteDatabase.find(id: String, offset: Int = 0): Stored? =
        rawQuery(sql("read"), arrayOf(id, offset.toString())).use { c ->
            if (!c.moveToFirst()) return@use null
            fun Cursor.long(column: String) = getLong(getColumnIndexOrThrow(column))
            fun Cursor.string(column: String): String = getString(getColumnIndexOrThrow(column))
            val bytes = c.getBlob(c.getColumnIndexOrThrow("payload"))
            val digest = c.string("digest")
            if (id != c.string("id") || bytes.size > LIMIT ||
                bytes.size.toLong() != c.long("bytes") || bytes.digest() != digest) throw Damaged()
            val format = Format(c.long("bom") == 1L, c.long("crlf") == 1L)
            val text = try { format.text(bytes) } catch (_: ImportProblem) { throw Damaged() }
            val frame = Frame(text, c.long("anchor").toInt(), c.long("focus").toInt(), c.long("scroll_y").toInt()).safe()
            val draft = Manuscript(
                c.getString(c.getColumnIndexOrThrow("name")), format, frame ?: Frame(text), c.string("source_digest"),
                id, c.long("rev"), c.long("copy_no"), digest, positionValid = frame != null
            )
            Stored(draft, c.string("ticket"), bytes)
        }

    fun load(id: String, offset: Int = 0) = database { db -> db.find(id, offset)?.draft ?: throw Damaged() }

    private fun Manuscript.sameSource(other: Manuscript) =
        id == other.id && format == other.format && sourceDigest == other.sourceDigest && name == other.name

    fun save(write: Write): Receipt {
        val d = write.draft
        val frame = write.frame
        val bytes = d.format.bytes(frame.text)
        val digest = bytes.digest()
        val now = System.currentTimeMillis()

        fun verify(stored: Stored?): Receipt {
            if (stored == null || !stored.draft.sameSource(d) || stored.draft.rev != d.rev + 1 ||
                stored.ticket != write.ticket || stored.draft.digest != digest ||
                !bytes.contentEquals(stored.payload)) throw Conflict()
            return write.receipt(stored.draft.number, digest)
        }

        database { db ->
            db.atomic {
                val current = db.find(d.id)
                when {
                    current?.ticket == write.ticket -> verify(current) // retry an uncertain commit
                    else -> {
                        if (d.rev == 0L) {
                            if (current != null) throw Conflict()
                            db.execSQL(sql("new_draft"), arrayOf<Any?>(
                                d.id, d.name, now, d.sourceDigest, d.format.bom.bit(), d.format.crlf.bit()
                            ))
                        } else {
                            val head = current?.draft ?: throw Conflict()
                            if (!head.sameSource(d) || head.rev != d.rev || head.digest != d.digest ||
                                head.initial.text != d.initial.text) throw Conflict()
                        }
                        db.execSQL(sql("append"), arrayOf<Any>(
                            d.id, d.rev + 1, write.ticket, bytes, digest, bytes.size, frame.anchor,
                            frame.focus, frame.scrollY, now, d.id, d.rev
                        ))
                        verify(db.find(d.id))
                        db.execSQL(sql("prune"), arrayOf<Any>(d.id, d.rev))
                        beforeCommit()
                    }
                }
            }
        }
        afterCommit()
        // Acknowledgement always comes from a new connection after COMMIT.
        return database { verify(it.find(d.id)) }
    }

    fun position(d: Manuscript, frame: Frame) = database { db ->
        db.execSQL(sql("position"), arrayOf<Any>(frame.anchor, frame.focus, frame.scrollY, d.id, d.rev))
    }

    private fun Boolean.bit() = if (this) 1 else 0
}
