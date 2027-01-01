package app.papersage.android

import android.content.ContentResolver
import android.net.Uri
import android.os.CancellationSignal
import android.provider.OpenableColumns

// No persisted permission, paths, write descriptors or source URIs in the database.
class Importer(private val resolver: ContentResolver) {
    fun read(uri: Uri, signal: CancellationSignal): Manuscript {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw ImportProblem(Problem.TYPE)
        val metadata = resolver.query(
            uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null, signal
        )?.use { cursor ->
            if (!cursor.moveToFirst()) throw ImportProblem(Problem.READ)
            val name = cursor.getString(cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME))
                ?: throw ImportProblem(Problem.TYPE)
            val column = cursor.getColumnIndex(OpenableColumns.SIZE)
            name to if (column < 0 || cursor.isNull(column)) null else cursor.getLong(column)
        } ?: throw ImportProblem(Problem.READ)

        signal.throwIfCanceled()
        val descriptor = resolver.openAssetFileDescriptor(uri, "r", signal) ?: throw ImportProblem(Problem.READ)
        return descriptor.use { file ->
            val length = file.length.takeIf { it >= 0 }
            val declared = metadata.second?.takeIf { it >= 0 }
            if (length != null && declared != null && length != declared) throw ImportProblem(Problem.READ)
            file.createInputStream().use { input ->
                signal.setOnCancelListener { runCatching { input.close() } }
                try {
                    val result = Manuscript.read(metadata.first, input, declared ?: length)
                    signal.throwIfCanceled()
                    val pipe = file.parcelFileDescriptor
                    if (pipe.canDetectErrors()) pipe.checkError()
                    result
                } finally {
                    signal.setOnCancelListener(null)
                }
            }
        }
    }
}
