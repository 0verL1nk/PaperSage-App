package app.papersage.android

import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.io.InputStream

class WriterTest {
    private fun read(value: String, name: String = "观察.tex") =
        Manuscript.read(name, value.byteInputStream(), null)

    @Test fun exactBytesAndSecondSelectionAfterUndo() {
        for ((raw, caret, insert, expected) in listOf(
            Case("% 观察\r\n周二，甲\r\n周四，甲\r\n", 13, "待核\n", "% 观察\r\n周二，甲\r\n周四，待核\r\n甲\r\n"),
            Case("重复。\n中间\n重复。", 7, "复看，\n", "重复。\n中间\n复看，\n重复。"),
            Case("\uFEFF🌱e\u0301观察\n\n", 4, "再看，", "\uFEFF🌱e\u0301再看，观察\n\n"),
            Case("", 0, "雨后🌱\n再看", "雨后🌱\n再看")
        )) {
            val original = raw.toByteArray()
            val input = if (raw.isEmpty()) Manuscript.blank() else read(raw)
            val session = Session(input)
            session.locate(caret, caret, 10)
            val before = session.frame
            val next = Frame(before.text.replaceRange(caret, caret, insert), caret + insert.length)
            session.observe(next, false)
            assertTrue(session.undo())
            assertEquals(before, session.frame)
            assertArrayEquals(original, input.format.bytes(session.frame.text))
            session.observe(next, false)
            assertEquals(3L, session.sequence)
            assertArrayEquals(expected.toByteArray(), input.format.bytes(session.frame.text))
            assertArrayEquals(original, input.format.bytes(input.initial.text))
        }
    }

    private data class Case(val raw: String, val caret: Int, val insert: String, val expected: String)

    @Test fun compositionIsOneEditAndNeverAReceiptedDraft() {
        val s = Session(Manuscript.blank())
        s.observe(Frame("zh", 2), true)
        assertNull(s.begin())
        s.observe(Frame("zhong", 5), true)
        assertFalse(s.undo())
        assertEquals(0L, s.sequence)
        s.observe(Frame("中", 1), false)
        assertEquals(1L, s.sequence)
        assertTrue(s.undo())
        assertEquals("", s.frame.text)
        assertFalse(s.undo())
        assertTrue(s.dirty)
    }

    @Test fun sameTextFinishAndCancelComposition() {
        val s = Session(Manuscript.blank())
        s.observe(Frame("ni", 2), true)
        s.cancelCandidate()
        assertEquals("", s.frame.text)
        s.observe(Frame("字", 1), true)
        s.confirmCandidate()
        assertEquals("字", s.frame.text)
        assertTrue(s.undo())
    }

    @Test fun lateSaveAndReadFailurePreserveNewerTextAndIdentity() {
        val a = Session(read("原"))
        val b = Session(read("另一份"))
        assertNotEquals(a.draft.id, b.draft.id)
        val write = a.begin()!!
        assertNull(a.begin())
        a.observe(Frame("新的", 2), false)
        assertFalse(b.accept(write.receipt(1)))
        assertFalse(a.accept(write.receipt(1).copy(id = b.draft.id)))
        assertTrue(a.accept(write.receipt(1)))
        assertTrue(a.dirty)
        val retry = a.begin()!!
        a.reject(retry, Failure.STORAGE)
        a.observe(Frame("更新", 2), false)
        assertSame(retry, a.begin())
        assertTrue(a.accept(retry.receipt(2)))
        assertTrue(a.dirty)
        val last = a.begin()!!
        assertEquals(2L, last.draft.rev)
        assertEquals("更新", last.frame.text)
        assertTrue(a.accept(last.receipt(3)))
        assertFalse(a.dirty)
        assertEquals("另一份", b.frame.text)
    }

    @Test fun changedVersionRequiresSeparateCopy() {
        val s = Session(read("原"))
        val w = s.begin()!!
        s.reject(w, Failure.CONFLICT)
        assertNull(s.begin())
        val copy = s.asCopy()
        assertNotEquals(s.draft.id, copy.draft.id)
        assertEquals(s.frame, copy.frame)
        assertEquals(0L, copy.draft.rev)
    }

    @Test fun boundaryUnknownLengthAndShortRead() {
        for (size in listOf(0, LIMIT - 1, LIMIT)) {
            val data = ByteArray(size) { 97 }
            val draft = Manuscript.read("长文件.TXT", data.inputStream(), null)
            assertArrayEquals(data, draft.format.bytes(draft.initial.text))
        }
        assertThrows(ImportProblem::class.java) { read("a".repeat(LIMIT + 1)) }
        assertThrows(ImportProblem::class.java) { Manuscript.read("稿.tex", "短".byteInputStream(), 5) }
        assertThrows(IOException::class.java) {
            Manuscript.read("稿.tex", object : InputStream() {
                override fun read(): Int = throw IOException()
            }, null)
        }
    }

    @Test fun invalidPositionDoesNotMoveToAnIdenticalSentence() {
        assertNull(Frame("重复。重复。", 20).safe())
        assertNull(Frame("🌱🌱", 1).safe())
        assertNull(Frame("e\u0301", 1).safe())
        assertEquals(3, Frame("重复。重复。", 3).safe()?.anchor)
    }

    @Test fun neverReplaceInvalidBytesOrStripLineBreaks() {
        listOf(byteArrayOf(0xc0.toByte(), 0xaf.toByte()), byteArrayOf(0, 1),
            "a\r\nb\nc".toByteArray(), "x\r".toByteArray()).forEach {
            assertThrows(ImportProblem::class.java) { Manuscript.read("稿.txt", it.inputStream(), null) }
        }
        assertThrows(ImportProblem::class.java) { read("文本", "稿.pdf") }
        val tex = "\\section{100\\%} \t🌱e\u0301\n\n"
        assertArrayEquals(tex.toByteArray(), read(tex).format.bytes(tex))
        assertThrows(ImportProblem::class.java) { read(tex).format.bytes("\uD800") }
        assertThrows(ImportProblem::class.java) { read(tex).format.bytes("中".repeat(LIMIT)) }
    }
}
