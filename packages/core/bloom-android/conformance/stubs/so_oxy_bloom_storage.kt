// What Android supplies, as the JVM harness stands in for it (`run.sh`): only the surface
// `OxyPlatform.kt`, the Keystore store and `BloomPlatform` touch, with the behaviour that
// matters here (a `Bundle` is a typed map; `call` returns null or throws as the platform does).
@file:Suppress("unused", "UNUSED_PARAMETER")

package so.oxy.bloom.storage

/** `Stores.kt`'s interface, held in memory: the Keystore and SQLite are Android's. */
internal interface Store {
  fun get(name: String, key: String): String?
  fun set(name: String, key: String, value: String?)
  fun keys(name: String): List<String>
}

/** Every store made: a launch of the app starts with none of them filled (`resetStores`). */
internal val allStores = ArrayList<MemoryStore>()

/** The Keystore of a device that never ran the app. */
fun resetStores() = allStores.forEach { it.clear() }

internal open class MemoryStore : Store {
  private val items = LinkedHashMap<Pair<String, String>, String>()

  init { allStores.add(this) }

  fun clear() = items.clear()

  override fun get(name: String, key: String): String? = items[name to key]

  override fun set(name: String, key: String, value: String?) {
    if (value == null) items.remove(name to key) else items[name to key] = value
  }

  override fun keys(name: String): List<String> = items.keys.filter { it.first == name }.map { it.second }
}

internal class KeyValueStore(context: android.content.Context) : MemoryStore()
internal class SecureStore(context: android.content.Context) : MemoryStore()
internal class FileStore(context: android.content.Context) : MemoryStore()
