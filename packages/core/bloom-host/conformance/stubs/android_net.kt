// What Android supplies, as the JVM harness stands in for it (`run.sh`): only the surface
// `OxyPlatform.kt`, the Keystore store and `BloomPlatform` touch, with the behaviour that
// matters here (a `Bundle` is a typed map; `call` returns null or throws as the platform does).
@file:Suppress("unused", "UNUSED_PARAMETER")

package android.net

class Uri private constructor(private val text: String) {
  val authority: String get() = text.removePrefix("content://").substringBefore('/')
  override fun toString(): String = text

  companion object {
    fun parse(text: String): Uri = Uri(text)
  }
}
