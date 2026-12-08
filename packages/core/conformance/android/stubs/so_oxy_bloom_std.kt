// What Android supplies, as the JVM harness stands in for it (`run.sh`): only the surface
// `OxyPlatform.kt`, the Keystore store and `BloomPlatform` touch, with the behaviour that
// matters here (a `Bundle` is a typed map; `call` returns null or throws as the platform does).
@file:Suppress("unused", "UNUSED_PARAMETER")

package so.oxy.bloom.std

/** The application `Context` the runtime holds (`Platform.kt`, set by a manifest provider on Android). */
object BloomPlatform {
  var context: android.content.Context = android.content.Context()
}
