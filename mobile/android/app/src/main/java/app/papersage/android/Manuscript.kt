package app.papersage.android

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CharacterCodingException
import java.security.MessageDigest
import java.text.BreakIterator
import java.util.UUID

const val LIMIT = 256 * 1024
private const val BOM = "\uFEFF"

enum class Problem { TYPE, SIZE, ENCODING, LINES, READ }
class ImportProblem(val reason: Problem) : Exception()
fun newId(): String = UUID.randomUUID().toString()

fun ByteArray.digest(): String = MessageDigest.getInstance("SHA-256").digest(this)
    .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

private fun checkText(text: String) {
    if (text.any { it.isISOControl() && it !in "\n\t\r" }) throw ImportProblem(Problem.ENCODING)
}

// EditText uses LF and hides the file signature. Keep both choices even for an empty document.
data class Format(val bom: Boolean = false, val crlf: Boolean = false) {
    fun bytes(text: String): ByteArray {
        if (text.length > LIMIT) throw ImportProblem(Problem.SIZE)
        checkText(text)
        if ('\r' in text) throw ImportProblem(Problem.LINES)
        val body = (if (bom) BOM else "") + if (crlf) text.replace("\n", "\r\n") else text
        val encoded = try {
            Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(body))
        } catch (_: CharacterCodingException) {
            throw ImportProblem(Problem.ENCODING)
        }
        if (encoded.remaining() > LIMIT) throw ImportProblem(Problem.SIZE)
        return ByteArray(encoded.remaining()).also { encoded.get(it) }
    }

    fun text(bytes: ByteArray): String {
        val raw = try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: CharacterCodingException) {
            throw ImportProblem(Problem.ENCODING)
        }
        if (bom && !raw.startsWith(BOM)) throw ImportProblem(Problem.ENCODING)
        val body = if (bom) raw.drop(1) else raw
        checkText(body)
        val rest = if (crlf) body.replace("\r\n", "") else body
        if ('\r' in rest || (crlf && '\n' in rest)) throw ImportProblem(Problem.LINES)
        return if (crlf) body.replace("\r\n", "\n") else body
    }
}

data class Frame(val text: String, val anchor: Int = 0, val focus: Int = anchor, val scrollY: Int = 0) {
    // Never search for a sentence when the stored selection cannot be used.
    fun safe(): Frame? {
        if (anchor !in 0..text.length || focus !in 0..text.length || scrollY < 0) return null
        val breaks = BreakIterator.getCharacterInstance().apply { setText(text) }
        return if (breaks.isBoundary(anchor) && breaks.isBoundary(focus)) this else null
    }
}

data class Manuscript(
    val name: String?,
    val format: Format,
    val initial: Frame,
    val sourceDigest: String,
    val id: String = newId(),
    val rev: Long = 0,
    val number: Long = 0,
    val digest: String = sourceDigest,
    val positionValid: Boolean = true
) {
    companion object {
        fun blank() = Manuscript(null, Format(), Frame(""), byteArrayOf().digest())

        fun read(name: String, input: InputStream, declared: Long?): Manuscript {
            if (name.length !in 1..1024 || name.any { it.isISOControl() || it in "\u202A\u202B\u202C\u202D\u202E" } ||
                !(name.endsWith(".txt", true) || name.endsWith(".tex", true))) {
                throw ImportProblem(Problem.TYPE)
            }
            if (declared != null && declared > LIMIT) throw ImportProblem(Problem.SIZE)
            val sink = ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer, 0, minOf(buffer.size, LIMIT + 1 - sink.size()))
                if (count < 0) break
                if (count == 0) throw ImportProblem(Problem.READ)
                sink.write(buffer, 0, count)
                if (sink.size() > LIMIT) throw ImportProblem(Problem.SIZE)
            }
            if (declared != null && declared >= 0 && declared != sink.size().toLong()) {
                throw ImportProblem(Problem.READ)
            }
            val data = sink.toByteArray()
            val format = Format(
                data.size >= 3 && data[0] == 0xef.toByte() && data[1] == 0xbb.toByte() && data[2] == 0xbf.toByte(),
                data.any { it == 13.toByte() }
            )
            val text = format.text(data)
            return Manuscript(name, format, Frame(text), data.digest())
        }
    }
}
