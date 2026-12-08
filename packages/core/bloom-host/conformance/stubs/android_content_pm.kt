// What Android supplies, as the JVM harness stands in for it (`run.sh`): only the surface
// `OxyPlatform.kt`, the Keystore store and `BloomPlatform` touch, with the behaviour that
// matters here (a `Bundle` is a typed map; `call` returns null or throws as the platform does).
@file:Suppress("unused", "UNUSED_PARAMETER")

package android.content.pm

open class PackageManager {
  /** A provider that is installed, or null; may throw. */
  open fun resolveContentProvider(authority: String, flags: Int): Any? = null
}
