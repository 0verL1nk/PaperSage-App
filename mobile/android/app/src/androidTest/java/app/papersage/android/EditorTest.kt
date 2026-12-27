package app.papersage.android

import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

// Run only in an isolated debug test profile. This drives the real UI and creates synthetic local drafts.
@RunWith(AndroidJUnit4::class)
class EditorTest {
    @Test fun inputUndoRecreateAndReadFromDisk() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val original = "同句。\n🌱e\u0301\n同句。"
            val second = original.lastIndexOf('\n') + 1
            val after = original.substring(0, second) + "复看，\n" + original.substring(second)
            await(scenario) { it.findViewById<Button>(R.id.start)?.isEnabled == true }
            scenario.onActivity { activity ->
                activity.findViewById<Button>(R.id.start).performClick()
                val body = activity.findViewById<BodyEditText>(R.id.body)
                val input = requireNotNull(body.onCreateInputConnection(EditorInfo()))
                assertTrue(input.commitText(original, 1))
                body.setSelection(second)
                assertTrue(input.setComposingText("fu", 1))
                assertTrue(input.setComposingText("fukan", 1))
                assertFalse(activity.findViewById<Button>(R.id.undo).isEnabled)
                assertTrue(input.commitText("复看，\n", 1))
                assertEquals(after, body.text.toString())
                activity.findViewById<Button>(R.id.undo).performClick()
                assertEquals(original, body.text.toString())
                assertEquals(second, body.selectionStart)
                val next = requireNotNull(body.onCreateInputConnection(EditorInfo()))
                assertTrue(next.commitText("复看，\n", 1))
                activity.findViewById<Button>(R.id.save).performClick()
            }
            await(scenario) { a ->
                a.findViewById<TextView>(R.id.status).text.toString() == a.getString(R.string.saved)
            }
            scenario.recreate()
            scenario.onActivity { activity ->
                assertEquals(after, activity.findViewById<BodyEditText>(R.id.body).text.toString())
                activity.onBackPressedDispatcher.onBackPressed()
            }
            await(scenario) { a -> a.findViewById<Button>(R.id.start)?.isEnabled == true }
            val store = Store(androidx.test.core.app.ApplicationProvider.getApplicationContext())
            val newest = store.recent().first()
            assertNull(newest.name)
            assertEquals(after, store.load(newest.id).initial.text)
        }
    }

    private fun await(scenario: ActivityScenario<MainActivity>, condition: (MainActivity) -> Boolean) {
        val deadline = android.os.SystemClock.elapsedRealtime() + 5000
        do {
            var ready = false
            scenario.onActivity { ready = condition(it) }
            if (ready) return
            android.os.SystemClock.sleep(40)
        } while (android.os.SystemClock.elapsedRealtime() < deadline)
        fail("UI state timeout")
    }
}
