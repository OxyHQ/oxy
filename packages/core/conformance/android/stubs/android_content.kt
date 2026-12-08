// What Android supplies, as the JVM harness stands in for it (`run.sh`): only the surface
// `OxyPlatform.kt`, the Keystore store and `BloomPlatform` touch, with the behaviour that
// matters here (a `Bundle` is a typed map; `call` returns null or throws as the platform does).
@file:Suppress("unused", "UNUSED_PARAMETER")

package android.content

open class ContentResolver {
  open fun call(uri: android.net.Uri, method: String, arg: String?, extras: android.os.Bundle?): android.os.Bundle? = null
}

open class Context {
  open val contentResolver: ContentResolver = ContentResolver()
  open val packageManager: android.content.pm.PackageManager = android.content.pm.PackageManager()
}
