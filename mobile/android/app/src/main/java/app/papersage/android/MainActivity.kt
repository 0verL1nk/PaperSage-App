package app.papersage.android

import android.app.AlertDialog
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.view.updatePadding
import app.papersage.android.databinding.ActivityMainBinding
import app.papersage.android.databinding.LibraryHeaderBinding
import app.papersage.android.databinding.RecentRowBinding
import java.text.DateFormat
import java.util.Date

class MainActivity : ComponentActivity() {
    private val model: WriterModel by viewModels()
    private lateinit var ui: ActivityMainBinding
    private lateinit var header: LibraryHeaderBinding
    private val rows = RecentAdapter()
    private var bound: Session? = null
    private var resumed = false
    private var dialog: AlertDialog? = null
    private var needsConfirmation = false
    private var promptPosition = false
    private var shownFailure: Failure? = null
    private var shownNotice = 0

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (model.importing) model.cancelImport() else leave()
        }
    }

    private val picker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) {
            val uri = result.data?.data
            if (uri != null) model.importFile(uri) else model.pickFailed()
        } else {
            header.pick.requestFocus()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ui = ActivityMainBinding.inflate(layoutInflater)
        setContentView(ui.root)
        WindowCompat.getInsetsController(window, ui.root).apply {
            isAppearanceLightStatusBars = resources.getBoolean(R.bool.light_bars)
            isAppearanceLightNavigationBars = isAppearanceLightStatusBars
        }
        ViewCompat.setOnApplyWindowInsetsListener(ui.root) { view, insets ->
            val edge = insets.getInsets(WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            view.updatePadding(edge.left, edge.top, edge.right, edge.bottom)
            // With a short landscape window the IME can otherwise consume the entire document.
            val available = view.height - edge.top - edge.bottom
            ui.tools.isVisible = !insets.isVisible(WindowInsetsCompat.Type.ime()) ||
                available >= 190 * resources.displayMetrics.density
            insets
        }
        if (Build.VERSION.SDK_INT >= 29) {
            ui.root.importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        }
        header = LibraryHeaderBinding.inflate(layoutInflater, ui.library, false)
        ViewCompat.setAccessibilityHeading(header.heading, true)
        ViewCompat.setAccessibilityHeading(header.recent, true)
        ViewCompat.setAccessibilityHeading(ui.title, true)
        ui.library.addHeaderView(header.root, null, false)
        ui.library.setItemsCanFocus(true)
        ui.library.adapter = rows
        ui.library.setOnItemClickListener { _, _, position, _ ->
            val selected = rows.items.getOrNull(position - ui.library.headerViewsCount)
            if (selected != null) model.open(selected.id, selected.rev)
        }
        header.start.setOnClickListener { model.blank() }
        header.pick.setOnClickListener {
            try {
                picker.launch(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*" // TeX is often advertised as a generic binary stream.
                    putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                })
            } catch (_: Exception) {
                model.pickFailed()
            }
        }
        onBackPressedDispatcher.addCallback(this, back)
        ui.title.setOnClickListener {
            show(AlertDialog.Builder(this).setMessage(getString(R.string.details, ui.title.text, getString(R.string.identity)))
                .setPositiveButton(R.string.dismiss, null))
        }
        ui.back.setOnClickListener { leave() }
        ui.undo.setOnClickListener { undo() }
        ui.save.setOnClickListener {
            val s = model.current ?: return@setOnClickListener
            when {
                s.candidate != null -> confirmInput(s)
                s.failure != null -> resolve(s)
                else -> {
                    ui.body.position()
                    model.save()
                }
            }
        }
        model.start(savedInstanceState?.getString("draft"), savedInstanceState?.getLong("rev") ?: 0,
            savedInstanceState?.getBoolean("unfinished") ?: false)
        model.changed = ::render
        render()
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        val s = bound
        if (s?.candidate != null && !ui.body.composing()) needsConfirmation = true
        render()
    }

    override fun onPause() {
        ui.body.position()
        resumed = false
        model.pause()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        model.current?.let { s ->
            outState.putString("draft", s.draft.id)
            outState.putLong("rev", s.draft.rev)
            outState.putBoolean("unfinished", s.dirty || s.candidate != null)
        }
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        dialog?.dismiss()
        ui.body.detach()
        model.changed = null
        super.onDestroy()
    }

    private fun render() {
        val s = model.current
        back.isEnabled = s != null || model.importing
        ui.library.isVisible = s == null
        ui.editor.isVisible = s != null
        if (bound !== s) {
            dialog?.dismiss()
            ui.body.detach()
            bound = s
            shownFailure = null
            shownNotice = 0
            promptPosition = s?.draft?.positionValid == false
            needsConfirmation = s?.candidate != null
            if (s != null) bind(s) else {
                WindowCompat.getInsetsController(window, ui.root).hide(WindowInsetsCompat.Type.ime())
                ui.body.clearFocus()
                ui.body.display(Frame(""))
                ui.library.setSelection(0)
            }
        }
        if (s == null) renderLibrary() else renderEditor(s)
    }

    private fun renderLibrary() {
        val busy = model.busy != 0
        val message = if (busy) model.busy else model.notice
        header.progress.isVisible = busy
        header.message.isVisible = message != 0
        if (message != 0) header.message.setText(message)
        header.start.isEnabled = !busy
        header.pick.isEnabled = !busy
        val recovery = model.recoveryId
        val action = when {
            model.importing -> R.string.cancel_import
            recovery != null -> R.string.recover
            model.notice == R.string.list_failed -> R.string.refresh
            else -> 0
        }
        header.problemAction.isVisible = action != 0
        if (action != 0) header.problemAction.setText(action)
        header.problemAction.setOnClickListener {
            when {
                model.importing -> model.cancelImport()
                recovery != null -> model.open(recovery, 0, previous = true)
                else -> model.home()
            }
        }
        header.empty.isVisible = !busy && model.recent.isEmpty() && model.notice != R.string.list_failed
        rows.items = if (busy) emptyList() else model.recent
        rows.notifyDataSetChanged()
        if (message != 0) ui.library.setSelection(0)
    }

    private fun bind(s: Session) {
        ui.body.display(s.candidate ?: s.frame)
        ui.body.onPosition = s::locate
        ui.body.onFrame = { frame, composing ->
            if (model.current === s && !needsConfirmation && (resumed || s.candidate == null)) {
                val sequence = s.sequence
                val wasComposing = s.candidate != null
                s.observe(frame, composing)
                if (sequence != s.sequence || wasComposing != composing) model.edited()
            }
        }
        ui.body.onUndo = ::undo
        ui.body.requestFocus()
        getSystemService(android.view.inputmethod.InputMethodManager::class.java)?.restartInput(ui.body)
        if (s.untouched && !needsConfirmation) ui.body.post {
            if (model.current === s) WindowCompat.getInsetsController(window, ui.body)
                .show(WindowInsetsCompat.Type.ime())
        }
    }

    private fun renderEditor(s: Session) {
        val label = if (s.draft.number == 0L) getString(R.string.new_copy)
            else getString(R.string.copy_label, s.draft.number)
        val title = getString(R.string.details, label, s.draft.name ?: getString(R.string.unnamed))
        if (ui.title.text != title) ui.title.text = title
        val state = when {
            s.failure != null -> R.string.failed
            s.candidate != null -> R.string.composing
            s.savingLatest -> R.string.writing
            s.dirty -> R.string.unsaved
            else -> R.string.saved
        }
        if (ui.status.text != getString(state)) ui.status.setText(state)
        ui.status.setTextColor(getColor(if (s.failure == null) R.color.muted else R.color.warning))
        ui.undo.available(s.canUndo)
        ui.save.setText(when {
            s.candidate != null -> R.string.confirm
            s.failure != null -> R.string.resolve
            else -> R.string.save
        })
        ui.save.available(!s.saving && (s.dirty || s.candidate != null))
        if (!resumed) return
        if (model.notice != 0 && model.notice != shownNotice) {
            Toast.makeText(this, model.notice, Toast.LENGTH_LONG).show()
            shownNotice = model.notice
        }
        if (promptPosition && dialog == null) {
            promptPosition = false
            show(AlertDialog.Builder(this).setMessage(R.string.choose_position)
                .setPositiveButton(R.string.select_position, null))
        }
        if (needsConfirmation) confirmInput(s)
        if (s.failure == null) shownFailure = null
        if (s.failure != shownFailure && dialog == null && s.candidate == null) {
            shownFailure = s.failure
            if (s.failure != null) resolve(s)
        }
    }

    private fun Button.available(enabled: Boolean) {
        isEnabled = enabled
        alpha = if (enabled) 1f else 0.5f
    }

    private fun undo() {
        val s = model.current ?: return
        if (s.undo()) {
            ui.body.display(s.frame)
            model.edited()
        }
    }

    private fun leave() {
        val s = model.current ?: return
        ui.body.position()
        when {
            s.candidate != null -> confirmInput(s)
            s.failure != null -> resolve(s)
            else -> model.leave()
        }
    }

    private fun show(builder: AlertDialog.Builder) {
        if (!resumed || isFinishing || dialog != null) return
        dialog = builder.create().also { alert ->
            alert.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            alert.setOnDismissListener {
                if (dialog === alert) {
                    dialog = null
                    if (resumed && !isDestroyed && bound != null) render()
                }
            }
            alert.show()
        }
    }

    private fun confirmInput(s: Session) {
        if (dialog != null || !resumed) return
        needsConfirmation = true
        fun finish(keep: Boolean) {
            if (keep) s.confirmCandidate() else s.cancelCandidate()
            ui.body.display(s.frame)
            needsConfirmation = false
            model.edited()
        }
        show(AlertDialog.Builder(this).setTitle(R.string.candidate_title)
            .setMessage(R.string.candidate_details).setCancelable(false)
            .setPositiveButton(R.string.keep) { _, _ -> finish(true) }
            .setNegativeButton(R.string.redo_input) { _, _ -> finish(false) })
    }

    private fun resolve(s: Session) {
        val failure = s.failure ?: return
        shownFailure = failure
        val reason = when (failure) {
            Failure.STORAGE -> R.string.storage_failed
            Failure.CONFLICT -> R.string.conflict
            Failure.SIZE -> R.string.size_failed
            Failure.TEXT -> R.string.invalid_edit
        }
        val builder = AlertDialog.Builder(this).setTitle(R.string.failed).setMessage(reason)
            .setNegativeButton(R.string.stay, null)
            .setNeutralButton(R.string.discard) { first, _ ->
                first.dismiss()
                dialog = null
                show(AlertDialog.Builder(this).setMessage(R.string.discard_warning)
                    .setNegativeButton(R.string.stay, null)
                    .setPositiveButton(R.string.discard) { _, _ -> model.abandonConfirmed() })
            }
        when (failure) {
            Failure.CONFLICT -> builder.setPositiveButton(R.string.save_as) { _, _ -> model.separate() }
            Failure.STORAGE -> builder.setPositiveButton(R.string.retry) { _, _ -> model.save() }
            else -> Unit
        }
        show(builder)
    }

    private inner class RecentAdapter : BaseAdapter() {
        var items: List<Recent> = emptyList()
        private val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
        override fun getCount() = items.size
        override fun getItem(position: Int) = items[position]
        override fun getItemId(position: Int) = getItem(position).number
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val row = convertView?.let { RecentRowBinding.bind(it) }
                ?: RecentRowBinding.inflate(layoutInflater, parent, false)
            val item = getItem(position)
            row.name.text = item.name ?: getString(R.string.unnamed)
            row.detail.text = getString(R.string.details, getString(R.string.copy_label, item.number),
                date.format(Date(item.written)))
            return row.root
        }
    }
}
