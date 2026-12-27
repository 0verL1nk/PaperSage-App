package app.papersage.android

import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test
import java.io.File
import java.util.zip.ZipFile

// Optional external corpus, never a packaged resource or default document.
class ArchiveTest {
    @Test fun sharedInputsRemainIndependentAndEditAtTheSelectedOffset() {
        val path = System.getProperty("caseZip")
        assumeNotNull(path)
        val archive = File(requireNotNull(path))
        val unchanged = archive.readBytes().digest()
        ZipFile(archive).use { zip ->
            val cases = listOf(
                Sample("A/雨后记录.tex", 78, "待核\n", "4b425e301056"),
                Sample("B/雨后记录.tex", 81, "复看，\n", "183b11c769c8"),
                Sample("B/临时想法.txt", 44, "再看，", "a2197b00a9b0"),
                Sample(null, 0, "雨后🌱\n再看", "2af853d6800b")
            )
            val documents = cases.map { sample ->
                if (sample.name == null) Manuscript.blank() else {
                    val entry = requireNotNull(zip.getEntry("cases/" + sample.name))
                    zip.getInputStream(entry).use {
                        Manuscript.read(sample.name.substringAfter('/'), it, entry.size)
                    }
                }
            }
            assertEquals(documents[0].name, documents[1].name)
            assertEquals(4, documents.map { it.id }.distinct().size)
            for ((index, sample) in cases.withIndex()) {
                val doc = documents[index]
                val original = if (sample.name == null) byteArrayOf() else
                    zip.getInputStream(requireNotNull(zip.getEntry("cases/" + sample.name))).use { it.readBytes() }
                val caret = doc.format.text(original.copyOf(sample.offset)).length
                val s = Session(doc)
                s.locate(caret, caret, 0)
                val after = Frame(s.frame.text.replaceRange(caret, caret, sample.change), caret + sample.change.length)
                s.observe(after, false)
                assertTrue(s.undo())
                assertArrayEquals(original, doc.format.bytes(s.frame.text))
                s.observe(after, false)
                val change = if (doc.format.crlf) sample.change.replace("\n", "\r\n") else sample.change
                val expected = original.copyOf(sample.offset) + change.toByteArray() +
                    original.copyOfRange(sample.offset, original.size)
                assertEquals(sample.hash, expected.digest().take(12))
                assertArrayEquals(expected, doc.format.bytes(s.begin()!!.frame.text))
                for (other in documents) assertEquals(other.sourceDigest, other.format.bytes(other.initial.text).digest())
            }
        }
        assertEquals(unchanged, archive.readBytes().digest())
    }

    private data class Sample(val name: String?, val offset: Int, val change: String, val hash: String)
}
