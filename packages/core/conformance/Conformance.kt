// The conformance program on the JVM: the Kotlin the backend emitted from bloom/Sources
// (run.sh). run.mjs runs the same program on the TypeScript backend. A JVM program has no main
// looper, so the main actor (`@MainActor`: OxySession) is one thread of its own here.
import bloom.oxycore.conformance.conformance
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import so.oxy.bloom.std.BloomMain

fun main() {
  val main = Executors.newSingleThreadExecutor { work -> Thread(work, "bloom-main").apply { isDaemon = true } }
  BloomMain.dispatcher = main.asCoroutineDispatcher()
  runBlocking {
    for (line in conformance()) println(line)
  }
  main.shutdown()
}
