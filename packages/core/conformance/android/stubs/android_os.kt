// What Android supplies, as the JVM harness stands in for it (`run.sh`): only the surface
// `OxyPlatform.kt`, the Keystore store and `BloomPlatform` touch, with the behaviour that
// matters here (a `Bundle` is a typed map; `call` returns null or throws as the platform does).
@file:Suppress("unused", "UNUSED_PARAMETER")

package android.os

class Bundle {
  private val values = LinkedHashMap<String, Any?>()

  fun putString(key: String, value: String?) { values[key] = value }
  fun putBoolean(key: String, value: Boolean) { values[key] = value }
  fun putInt(key: String, value: Int) { values[key] = value }
  fun putLong(key: String, value: Long) { values[key] = value }
  fun getString(key: String): String? = values[key] as? String
  fun getBoolean(key: String, default: Boolean): Boolean = values[key] as? Boolean ?: default
  fun keySet(): Set<String> = values.keys
  fun get(key: String): Any? = values[key]
}
