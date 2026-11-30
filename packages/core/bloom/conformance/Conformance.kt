// The conformance program on the JVM: the Kotlin the backend emitted from bloom/Sources
// (run.sh). harness.ts runs the same program on the TypeScript backend.
import bloom.oxycore.conformance.conformance
import kotlinx.coroutines.runBlocking

fun main() = runBlocking {
  for (line in conformance()) println(line)
}
