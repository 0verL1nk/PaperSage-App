package app.papersage.android

import java.util.ArrayDeque

enum class Failure { STORAGE, CONFLICT, SIZE, TEXT }

data class Receipt(
    val id: String, val rev: Long, val ticket: String, val number: Long, val digest: String
)

data class Write(val draft: Manuscript, val frame: Frame, val sequence: Long, val ticket: String = newId()) {
    fun receipt(number: Long, digest: String = draft.format.bytes(frame.text).digest()) =
        Receipt(draft.id, draft.rev + 1, ticket, number, digest)
}

// One active document. All operations here run on the UI thread. Only immutable writes cross threads.
class Session(initial: Manuscript) {
    var draft = initial
        private set
    var frame = initial.initial
        private set
    var candidate: Frame? = null
        private set
    var sequence = 0L
        private set
    private var savedSequence = 0L
    private var pending: Write? = null
    private var uncertain: Write? = null
    var failure: Failure? = null
        private set
    private val history = ArrayDeque<Frame>()
    private var historyUnits = 0
    val dirty get() = draft.rev == 0L || savedSequence != sequence
    val untouched get() = draft.rev == 0L && draft.name == null && sequence == 0L &&
        frame.text.isEmpty() && failure == null && !saving
    val saving get() = pending != null
    val savingLatest get() = pending?.sequence == sequence
    val canUndo get() = history.isNotEmpty() && candidate == null

    fun locate(start: Int, end: Int, scrollY: Int) {
        if (candidate == null && start in 0..frame.text.length && end in 0..frame.text.length) {
            frame = frame.copy(anchor = start, focus = end, scrollY = scrollY.coerceAtLeast(0))
        }
    }

    fun observe(next: Frame, composing: Boolean) {
        if (composing) {
            candidate = next
            return
        }
        candidate = null
        if (next.text == frame.text) {
            frame = next
            return
        }
        history.addLast(frame)
        historyUnits += frame.text.length
        while (history.size > 80 || historyUnits > 1_048_576) {
            historyUnits -= history.removeFirst().text.length
        }
        change(next)
    }

    fun confirmCandidate() { candidate?.let { observe(it, false) } }
    fun cancelCandidate() { candidate = null }

    private fun change(next: Frame) {
        sequence++
        frame = next
        if (failure == Failure.SIZE || failure == Failure.TEXT) failure = null
    }

    fun undo(): Boolean {
        if (!canUndo) return false
        val previous = history.removeLast()
        historyUnits -= previous.text.length
        change(previous)
        return true
    }

    fun begin(checkpoint: Boolean = false): Write? {
        if (saving || !dirty || failure == Failure.CONFLICT || (candidate != null && !checkpoint)) return null
        // A failed read after COMMIT is ambiguous. Reconcile that exact ticket before advancing.
        return (uncertain ?: Write(draft, frame, sequence)).also {
            pending = it
            failure = null
        }
    }

    fun accept(receipt: Receipt): Boolean {
        val write = pending ?: return false
        if (receipt.id != draft.id || receipt.rev != draft.rev + 1 || receipt.ticket != write.ticket) return false
        draft = draft.copy(initial = write.frame, rev = receipt.rev, number = receipt.number, digest = receipt.digest,
            positionValid = true)
        savedSequence = write.sequence
        pending = null
        uncertain = null
        return true
    }

    fun reject(write: Write, reason: Failure) {
        if (write !== pending) return
        pending = null
        uncertain = if (reason == Failure.STORAGE) write else null
        failure = reason
    }

    fun asCopy(): Session {
        check(candidate == null && !saving)
        return Session(Manuscript(draft.name, draft.format, frame, draft.sourceDigest))
    }
}
