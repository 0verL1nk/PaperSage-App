package app.papersage.android

import android.app.Application
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.AndroidViewModel
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

class WriterModel(application: Application) : AndroidViewModel(application) {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private val store by lazy { Store(application) }
    private val importer = Importer(application.contentResolver)
    // A stalled external file provider must never block the local writer.
    private val readers = ThreadPoolExecutor(0, 2, 15, TimeUnit.SECONDS, SynchronousQueue())
    private var reading: CancellationSignal? = null
    private var initialized = false
    private var cleared = false
    private var leaving = false
    private var generation = 0L
    private var scheduled = false
    private val checkpoint = Runnable { scheduled = false; save(checkpoint = true) }
    private val timeout = Runnable { cancelImport(R.string.read_timeout) }

    var changed: (() -> Unit)? = null
    var current: Session? = null
        private set
    var recent: List<Recent> = emptyList()
        private set
    var busy = 0
        private set
    var notice = 0
        private set
    var recoveryId: String? = null
        private set
    val importing get() = reading != null

    fun start(id: String?, rev: Long, interrupted: Boolean) {
        if (initialized) return
        initialized = true
        if (id == null) home() else open(id, rev, interrupted)
    }

    private fun <T> async(task: () -> T, done: (Result<T>) -> Unit) {
        worker.execute {
            val result = runCatching(task)
            main.post { if (!cleared) done(result) }
        }
    }

    private fun loading(message: Int): Long {
        generation++
        busy = message
        notice = 0
        recoveryId = null
        changed?.invoke()
        return generation
    }

    fun home(message: Int = 0, recover: String? = null) {
        if (current != null || importing) return
        val token = loading(R.string.loading)
        async({ store.recent() }) { result ->
            if (token != generation) return@async
            busy = 0
            notice = if (result.isFailure) R.string.list_failed else message
            recoveryId = recover
            recent = result.getOrDefault(emptyList())
            changed?.invoke()
        }
    }

    fun open(id: String, rev: Long, interrupted: Boolean = false, previous: Boolean = false) {
        if (current != null || busy != 0) return
        val token = loading(R.string.opening)
        async({ store.load(id, if (previous) 1 else 0) }) { result ->
            if (token != generation) return@async
            busy = 0
            val d = result.getOrNull()
            when {
                d == null && previous -> home(R.string.recovery_failed)
                d == null && rev == 0L -> home(R.string.interrupted)
                d == null -> home(R.string.open_failed, id)
                previous -> {
                    edit(Session(d).asCopy(), R.string.recovered)
                    save()
                }
                d.rev != rev -> home(R.string.version_changed)
                else -> edit(Session(d), if (interrupted) R.string.interrupted else 0)
            }
        }
    }

    private fun edit(session: Session, message: Int = 0) {
        generation++
        busy = 0
        leaving = false
        current = session
        notice = message
        changed?.invoke()
    }

    fun blank() {
        if (current == null && busy == 0) edit(Session(Manuscript.blank()))
    }

    fun pickFailed() {
        if (current == null && busy == 0) {
            notice = R.string.read_failed
            changed?.invoke()
        }
    }

    fun importFile(uri: Uri) {
        if (current != null || importing) return
        val signal = CancellationSignal()
        reading = signal
        loading(R.string.importing)
        main.postDelayed(timeout, 15_000)
        try {
            readers.execute {
                val result = runCatching { importer.read(uri, signal) }
                main.post {
                    if (cleared || reading !== signal) return@post
                    main.removeCallbacks(timeout)
                    reading = null
                    busy = 0
                    result.fold({ manuscript ->
                        edit(Session(manuscript))
                        save()
                    }, { error ->
                        val message = when ((error as? ImportProblem)?.reason) {
                            Problem.TYPE -> R.string.bad_type
                            Problem.SIZE -> R.string.too_big
                            Problem.ENCODING -> R.string.bad_text
                            Problem.LINES -> R.string.bad_lines
                            else -> R.string.read_failed
                        }
                        home(message)
                    })
                }
            }
        } catch (_: RejectedExecutionException) {
            cancelImport(R.string.read_timeout)
        }
    }

    fun cancelImport(message: Int = R.string.canceled) {
        val signal = reading ?: return
        main.removeCallbacks(timeout)
        reading = null
        Thread { signal.cancel() }.start()
        home(message)
    }

    fun edited() {
        val s = current ?: return
        leaving = false
        if (s.dirty && !s.untouched && !s.saving && s.failure == null && !scheduled) {
            scheduled = true
            main.postDelayed(checkpoint, 700)
        }
        changed?.invoke()
    }

    fun separate() {
        val s = current ?: return
        if (s.saving || s.candidate != null) return
        edit(s.asCopy(), R.string.separate)
        save()
    }

    fun save(checkpoint: Boolean = false) {
        val s = current ?: return
        main.removeCallbacks(this.checkpoint)
        scheduled = false
        if (checkpoint && (s.untouched || s.failure != null)) return
        val write = s.begin(checkpoint) ?: return
        changed?.invoke()
        async({ store.save(write) }) { result ->
            if (current !== s) return@async
            val receipt = result.getOrNull()
            if (receipt == null || !s.accept(receipt)) {
                val failure = when (val error = result.exceptionOrNull()) {
                    is Conflict, is Damaged -> Failure.CONFLICT
                    is ImportProblem -> if (error.reason == Problem.SIZE) Failure.SIZE else Failure.TEXT
                    else -> Failure.STORAGE
                }
                s.reject(write, failure)
                leaving = false
                if ((failure == Failure.SIZE || failure == Failure.TEXT) && write.sequence != s.sequence) {
                    if (s.candidate == null) {
                        save()
                        return@async
                    }
                }
            } else if (s.dirty) {
                save(checkpoint = true)
                return@async
            } else if (leaving && s.candidate == null) {
                close(s)
                return@async
            }
            changed?.invoke()
        }
    }

    fun pause() {
        val s = current ?: return
        if (s.dirty) save(checkpoint = true) else position(s)
    }

    fun leave() {
        val s = current ?: return
        if (s.candidate != null || s.failure != null) return
        if (!s.dirty || s.untouched) close(s) else {
            leaving = true
            save()
        }
    }

    private fun position(s: Session) {
        val d = s.draft
        val frame = s.frame
        if (d.rev == 0L || s.dirty) return
        // Position is advisory. It is never written to a different revision.
        async({ store.position(d, frame) }) { }
    }

    fun abandonConfirmed() {
        val s = current ?: return
        if (!s.saving && s.failure != null) close(s)
    }

    private fun close(s: Session) {
        main.removeCallbacks(checkpoint)
        scheduled = false
        position(s)
        current = null
        leaving = false
        home()
    }

    override fun onCleared() {
        cleared = true
        main.removeCallbacksAndMessages(null)
        reading?.let { signal -> Thread { signal.cancel() }.start() }
        readers.shutdownNow()
        worker.shutdown()
    }
}
