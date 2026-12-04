// The Kotlin of `extern native "OxyPlatform"` (Native/OxyPlatform/OxyPlatform.bloom): the two
// calls the shared device session and the Oxy identity need of Android, and a JWT payload. What the
// answers mean (which host wins, which failure is an empty slot, what a refusal is) is Bloom's, in
// `OxyDeviceSession`; this file only crosses the process boundary and turns the Bundle into text.
//
// It is the client half of `OxyDeviceSessionModule.kt` and `OxyIdentityModule.kt` (the Expo modules
// in `@oxy.so/services/android`) and of the providers `OxyDeviceSessionProvider.kt` and Commons'
// `OxyIdentityHostProvider.kt`; their method names, extras and answer keys are not repeated here
// because they are Bloom's (`ContentProviderPort.bloom`), and the call is the same
// `ContentResolver.call(content://<authority>, method, null, extras)` they make.
//
// `so.oxy.bloom.std` is where `bloom-native` resolves an `extern native` function it calls by its
// bare name (the standard library's own externs live here too).
package so.oxy.bloom.std

import android.net.Uri
import android.os.Bundle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The `@outcome` key and its values: what the call did, apart from what the provider said. */
private const val OUTCOME = "@outcome"
private const val REASON = "@reason"

/**
 * Whether some installed app hosts [authority] and this app may see it
 * (`PackageManager.resolveContentProvider`): "installed", "absent", or "failed:<ExceptionClass>".
 * A resolution that throws is never "absent": the caller must not read it as an empty device.
 * A provider this app has no `<queries>` entry for is "absent" (Android 11+ package visibility).
 */
internal suspend fun providerPresence(authority: String): String =
  withContext(Dispatchers.IO) {
    try {
      if (BloomPlatform.context.packageManager.resolveContentProvider(authority, 0) != null) "installed" else "absent"
    } catch (error: Exception) {
      "failed:" + error.javaClass.simpleName
    }
  }

/**
 * One `ContentResolver.call` to [authority]. A Binder call blocks, so it runs off the main thread.
 * The `Bundle` it answers is every value as text (`Boolean` "true"/"false", numbers in decimal);
 * a null answer is "refused", and an exception is "failed" with its class name only (a message may
 * echo a value). [extras] is sent as `String` extras, `null` when there are none, as the Expo
 * modules send them.
 */
internal suspend fun providerCall(authority: String, method: String, extras: Map<String, String>): Map<String, String> =
  withContext(Dispatchers.IO) {
    try {
      val sent = if (extras.isEmpty()) null else Bundle().apply { extras.forEach { (key, value) -> putString(key, value) } }
      val answer = BloomPlatform.context.contentResolver.call(Uri.parse("content://$authority"), method, null, sent)
      if (answer == null) {
        mapOf(OUTCOME to "refused")
      } else {
        val text = LinkedHashMap<String, String>()
        for (key in answer.keySet()) {
          @Suppress("DEPRECATION")
          val value = answer.get(key)
          if (value != null) text[key] = value.toString()
        }
        text[OUTCOME] = "answered"
        text
      }
    } catch (error: Exception) {
      mapOf(OUTCOME to "failed", REASON to error.javaClass.simpleName)
    }
  }

/**
 * The JSON text of [token]'s payload: its second `.`-separated segment, base64url without padding
 * (RFC 7515). Decoded, never verified; null for anything that is not three segments of base64url
 * UTF-8, so an opaque token has no claims (`jwt-decode` throws for the same tokens).
 */
internal fun tokenPayload(token: String): String? {
  val parts = token.split('.')
  if (parts.size != 3) return null
  return try {
    String(java.util.Base64.getUrlDecoder().decode(parts[1]), Charsets.UTF_8)
  } catch (error: IllegalArgumentException) {
    null
  }
}
