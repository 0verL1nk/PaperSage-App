package app.papersage.android

import android.content.Context
import android.text.Editable
import android.text.InputFilter
import android.text.TextWatcher
import android.util.AttributeSet
import android.view.KeyEvent
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.widget.EditText
import android.widget.Toast

class BodyEditText(context: Context, attrs: AttributeSet) : EditText(context, attrs) {
    var onFrame: ((Frame, Boolean) -> Unit)? = null
    var onPosition: ((Int, Int, Int) -> Unit)? = null
    var onUndo: (() -> Unit)? = null
    private var replacing = false
    private var watching = false
    private var connection = 0
    private var inIme = false
    private var displayed = 0

    init {
        filters = arrayOf(InputFilter { source, start, end, dest, dstart, dend ->
            when {
                dest.length - (dend - dstart) + end - start > LIMIT -> {
                    Toast.makeText(context, R.string.paste_limit, Toast.LENGTH_LONG).show()
                    dest.subSequence(dstart, dend)
                }
                source !is android.text.Spanned && source.subSequence(start, end).contains('\r') ->
                    source.subSequence(start, end).toString().replace("\r\n", "\n").replace('\r', '\n')
                else -> null
            }
        })
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {
                position()
                watching = true
            }
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                watching = false
                if (!inIme) publish()
            }
        })
    }

    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        position()
    }

    fun position() {
        if (!replacing && !watching && !inIme) onPosition?.invoke(selectionStart, selectionEnd, scrollY)
    }

    fun composing() = BaseInputConnection.getComposingSpanStart(editableText) >= 0

    private fun publish() {
        if (replacing) return
        val callback = onFrame ?: return
        val content = editableText.toString()
        callback(Frame(content, selectionStart.coerceIn(0, content.length),
            selectionEnd.coerceIn(0, content.length), scrollY), composing())
    }

    // finishComposingText can remove a span without causing any TextWatcher callback.
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val base = super.onCreateInputConnection(outAttrs) ?: return null
        val epoch = ++connection
        return object : InputConnectionWrapper(base, false) {
            private fun observe(change: () -> Boolean): Boolean {
                if (epoch != connection || onFrame == null) return false
                position()
                inIme = true
                return try {
                    change()
                } finally {
                    inIme = false
                    publish()
                }
            }
            override fun setComposingText(text: CharSequence, newCursorPosition: Int) =
                observe { base.setComposingText(text, newCursorPosition) }
            override fun setComposingRegion(start: Int, end: Int) =
                observe { base.setComposingRegion(start, end) }
            override fun commitText(text: CharSequence, newCursorPosition: Int) =
                observe { base.commitText(text, newCursorPosition) }
            override fun finishComposingText() = observe { base.finishComposingText() }
        }
    }

    override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode == KeyEvent.KEYCODE_Z && event.isCtrlPressed) {
            if (!event.isShiftPressed) onUndo?.invoke()
            return true
        }
        return super.onKeyShortcut(keyCode, event)
    }

    fun display(frame: Frame) {
        val token = ++displayed
        replacing = true
        try {
            setText(frame.text)
            setSelection(frame.anchor, frame.focus)
        } finally {
            replacing = false
        }
        post {
            if (displayed == token && editableText.toString() == frame.text) {
                val maxScroll = ((layout?.height ?: 0) + totalPaddingTop + totalPaddingBottom - height)
                    .coerceAtLeast(0)
                scrollTo(0, frame.scrollY.coerceIn(0, maxScroll))
            }
        }
    }

    fun detach() {
        connection++
        onFrame = null
        onPosition = null
        onUndo = null
    }
}
