// The Android host on the JVM (`run.sh`): `OxyHost` and `OxyPlatform.kt` against stand-ins for the
// other Oxy apps' providers and for the Oxy API. The providers answer as `OxyDeviceSessionProvider`
// and `OxyIdentityHostProvider` do (same methods, same keys, a null for a caller they refuse), so
// what runs here is the client's whole path: Bloom's sweep -> `AndroidContentProviderPort` ->
// `providerCall` -> `ContentResolver.call` -> the provider, and back. A secret is printed as its
// length.
import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import bloom.oxyandroid.oxycore.*
import bloom.oxyandroid.oxyclient.*
import bloom.oxyandroid.oxydevicesession.*
import bloom.oxyandroid.oxyandroidhost.*
import bloom.oxyandroid.oxyhostaccount.*
import bloom.oxyandroid.oxyaccountui.*
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import so.oxy.bloom.std.BloomHttp
import so.oxy.bloom.std.BloomMain
import so.oxy.bloom.std.BloomPlatform
import so.oxy.bloom.std.HTTPReply

/** One installed app's providers: the device session it hosts and the identity it holds. */
class FakeApp {
  var id: String? = null
  var secret: String? = null
  /** The caller is refused (a null answer): not an allow-listed Oxy package signed like the host. */
  var refuses = false
  var throwing: Exception? = null
  var identityKey: String? = null
}

/** The device: every installed provider by authority, and the calls made of them. */
class World : ContentResolver() {
  val apps = LinkedHashMap<String, FakeApp>()
  val calls = ArrayList<String>()
  var resolveFails = false

  fun app(authority: String): FakeApp = apps.getOrPut(authority) { FakeApp() }

  override fun call(uri: Uri, method: String, arg: String?, extras: Bundle?): Bundle? {
    val authority = uri.authority
    calls.add("$authority $method")
    val app = apps[authority] ?: throw IllegalArgumentException("no provider $authority")
    app.throwing?.let { throw it }
    if (app.refuses) return null
    return if (authority.endsWith(".identity")) identity(app, method, extras) else deviceSession(app, method, extras)
  }

  /** `OxyDeviceSessionProvider.call`. */
  private fun deviceSession(app: FakeApp, method: String, extras: Bundle?): Bundle? = when (method) {
    "read" -> Bundle().apply {
      val id = app.id
      val secret = app.secret
      if (id != null && secret != null) {
        putString("status", "present")
        putString("deviceId", id)
        putString("deviceSecret", secret)
      } else {
        putString("status", "absent")
      }
    }
    "write" -> Bundle().apply {
      val id = extras?.getString("deviceId")
      val secret = extras?.getString("deviceSecret")
      val ok = !id.isNullOrEmpty() && !secret.isNullOrEmpty()
      if (ok) {
        app.id = id
        app.secret = secret
      }
      putBoolean("ok", ok)
    }
    "clear" -> Bundle().apply {
      app.id = null
      app.secret = null
      putBoolean("ok", true)
    }
    else -> null
  }

  /** `OxyIdentityHostProvider.call`: `describe` and `proveIdentity`. */
  private fun identity(app: FakeApp, method: String, extras: Bundle?): Bundle? {
    val key = app.identityKey ?: return null
    return when (method) {
      "describe" -> Bundle().apply {
        putInt("v", 4)
        putString("publicKey", key)
      }
      "proveIdentity" -> {
        val challenge = extras?.getString("challenge") ?: return null
        Bundle().apply {
          putString("publicKey", key)
          putString("signature", "sig:$challenge")
          putLong("timestamp", 1796169600000L)
        }
      }
      else -> null
    }
  }
}

class WorldPackages(private val world: World) : PackageManager() {
  override fun resolveContentProvider(authority: String, flags: Int): Any? {
    if (world.resolveFails) throw SecurityException("hidden")
    return if (world.apps.containsKey(authority)) Any() else null
  }
}

fun install(world: World): World {
  BloomPlatform.context = object : Context() {
    override val contentResolver: ContentResolver = world
    override val packageManager: PackageManager = WorldPackages(world)
  }
  return world
}

const val COMMONS = "so.oxy.commons.devicesession"
const val ACCOUNTS = "so.oxy.accounts.devicesession"
const val IDENTITY = "so.oxy.commons.identity"

fun shown(read: SharedDeviceRead): String = when (read) {
  is SharedDeviceRead.Present -> "present ${read._0.deviceId}/<${read._0.deviceSecret.length}>"
  is SharedDeviceRead.Absent -> "absent"
  is SharedDeviceRead.Unavailable -> "unavailable ${read._0}"
  is SharedDeviceRead.Unsupported -> "unsupported"
}

fun shown(step: SignInStep?): String = when (step) {
  null -> "none"
  is SignInStep.Session -> "session"
  else -> "other"
}

/** What the Oxy API answers, by path: the requests it received are kept. */
class Server {
  val requests = ArrayList<String>()
  val answers = HashMap<String, Pair<Int, String>>()
  /** Answers used once, in order, before `answers`. */
  val once = HashMap<String, ArrayDeque<Pair<Int, String>>>()

  fun install() {
    BloomHttp.intercept = { method, url, body ->
      val path = url.removePrefix("https://api.test")
      requests.add("$method $path${if (body != null) " $body" else ""}")
      val answer = once[path]?.removeFirstOrNull() ?: answers[path] ?: throw java.io.IOException("offline")
      HTTPReply(answer.first.toLong(), answer.second, mapOf())
    }
  }
}

const val MINT = """{"accessToken":"eyJhbGciOiJub25lIn0.eyJleHAiOjE3OTYxNzA1MDAsInVzZXJJZCI6InUxIiwic2Vzc2lvbklkIjoiczEiLCJkZXZpY2VJZCI6ImQxIn0.sig","expiresAt":"2026-12-02T00:15:00.000Z","nextDeviceSecret":"k2","state":{"deviceId":"d1","accounts":[{"accountId":"u1","sessionId":"s1","authuser":0}],"activeAccountId":"u1","revision":1,"updatedAt":1}}"""
const val SESSION = """{"sessionId":"s9","deviceId":"d9","deviceSecret":"secret9","expiresAt":"2026-12-02T00:15:00.000Z","accessToken":"tok9","user":{"id":"u9"}}"""

fun main() {
  val main = Executors.newSingleThreadExecutor { work -> Thread(work, "bloom-main").apply { isDaemon = true } }
  BloomMain.dispatcher = main.asCoroutineDispatcher()
  runBlocking {
    val out = ArrayList<String>()

    // The port: what `ContentResolver` and `PackageManager` say, as the Bloom sweep reads it.
    val world = install(World())
    val port = AndroidContentProviderPort
    world.app(COMMONS)
    out += "port presence installed: ${port.presence(COMMONS)}"
    out += "port presence absent: ${port.presence(ACCOUNTS)}"
    world.resolveFails = true
    out += "port presence unresolvable: ${port.presence(COMMONS)}"
    world.resolveFails = false
    out += "port call a method the provider does not know: ${port.call(COMMONS, "frobnicate", mapOf())}"
    out += "port call to no provider: ${port.call(ACCOUNTS, "read", mapOf())}"
    world.app(COMMONS).refuses = true
    out += "port call a caller the provider refuses: ${port.call(COMMONS, "read", mapOf())}"
    world.app(COMMONS).refuses = false
    world.app(COMMONS).throwing = IllegalStateException("boom")
    out += "port call that throws: ${port.call(COMMONS, "read", mapOf())}"
    world.app(COMMONS).throwing = null
    out += "port call, no extras sent: ${port.call(COMMONS, "read", mapOf())}"
    out += "port call, extras sent: ${port.call(COMMONS, "write", mapOf("deviceId" to "d1", "deviceSecret" to "k1"))}"
    world.app(IDENTITY).identityKey = "04aa"
    out += "port call answers typed as text: ${port.call(IDENTITY, "describe", mapOf())}"
    world.apps.remove(IDENTITY)

    // The sweep over the real wire.
    val hosts = install(World())
    val broker = OxyDeviceSessionBroker(port)
    out += "broker read, no host: ${shown(broker.read())}"
    hosts.app(COMMONS)
    hosts.app(ACCOUNTS)
    out += "broker read, empty hosts: ${shown(broker.read())}"
    out += "broker publish: ${broker.publish(SharedDeviceCredential__init_deviceId_deviceSecret("d1", "k1"))}; ${hosts.app(COMMONS).id}/${hosts.app(COMMONS).secret?.length} ${hosts.app(ACCOUNTS).id}/${hosts.app(ACCOUNTS).secret?.length}"
    out += "broker read after publish: ${shown(broker.read())}"
    hosts.app(COMMONS).refuses = true
    out += "broker read, a host refuses: ${shown(broker.read())}"
    out += "broker publish, a host refuses: ${broker.publish(SharedDeviceCredential__init_deviceId_deviceSecret("d1", "k2"))}"
    hosts.app(COMMONS).refuses = false
    broker.clear()
    out += "broker clear: ${hosts.app(COMMONS).id} ${hosts.app(ACCOUNTS).id}"
    hosts.resolveFails = true
    out += "broker read, hosts hidden from resolution: ${shown(broker.read())}"
    hosts.resolveFails = false

    // The Oxy identity, over the same wire, then the server.
    val server = Server()
    server.install()
    hosts.app(IDENTITY).identityKey = "04aa"
    val identity = OxyCommonsIdentity(port)
    out += "identity describe: ${identity.describe()}"
    out += "identity prove: ${identity.proveIdentity("c1")}"
    server.answers["/auth/challenge"] = 200 to """{"challenge":"c1","expiresAt":"2026-12-02T00:05:00.000Z"}"""
    server.answers["/auth/verify"] = 200 to SESSION
    val step = signInWithCommonsIdentity(identity, HttpAuthTransport__init_baseURL("https://api.test"))
    out += "identity sign in: ${shown(step)}; ${server.requests.joinToString(" | ")}"
    server.requests.clear()
    server.answers["/auth/challenge"] = 429 to """{"error":{"code":"RATE_LIMITED","details":{"retryAfterSeconds":7}}}"""
    val limited = try {
      signInWithCommonsIdentity(identity, HttpAuthTransport__init_baseURL("https://api.test")).toString()
    } catch (failure: so.oxy.bloom.std.BloomError) {
      (failure.value as? SignInFailure)?.let { "fail ${it.code} ${it.status} wait ${it.retryAfterSeconds}" } ?: "threw ${failure.value}"
    }
    out += "identity sign in rate limited: $limited"

    // The mint.
    suspend fun mint(answer: Pair<Int, String>?): String {
      if (answer == null) server.answers.remove("/session/device/token") else server.answers["/session/device/token"] = answer
      return HttpDeviceTokenMinter__init_baseURL("https://api.test").mintToken("d1", "k1").toString().take(120)
    }
    server.requests.clear()
    out += "mint ok: ${mint(200 to MINT)}"
    out += "mint request: ${server.requests.joinToString(" | ")}"
    out += "mint enveloped: ${mint(200 to """{"data":$MINT}""")}"
    out += "mint 401: ${mint(401 to """{"error":"invalid_device_secret"}""")}"
    out += "mint 200 nobody can use: ${mint(200 to """{"accessToken":"t"}""")}"
    out += "mint offline: ${mint(null)}"

    // The claims of an access token, decoded and read in Bloom (OxyClient).
    val token = "eyJhbGciOiJub25lIn0.eyJleHAiOjE3OTYxNzA1MDAsInVzZXJJZCI6InUxIiwic2Vzc2lvbklkIjoiczEiLCJkZXZpY2VJZCI6ImQxIn0.sig"
    out += "token claims: ${decodeAccessTokenClaims(token)?.let { "exp ${it.exp} user ${it.userId} session ${it.sessionId} device ${it.deviceId}" }}"
    out += "token opaque: ${decodeAccessTokenClaims("opaque")}"
    out += "token not base64url: ${decodeAccessTokenClaims("a.!!!.c")}"
    out += "token payload not JSON: ${decodeAccessTokenClaims("a.${java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("nope".toByteArray())}.c")}"

    // The app's own credential, in the Keystore's place.
    val store = SecureCredentialStore()
    out += "store empty: ${store.load()}"
    val first = PersistedAuthState(sessionId = "s1", userId = "u1", deviceId = "d1", deviceSecret = "k1")
    out += "store save: ${store.save(first)}; ${store.load() == first}"
    val second = first.copy(deviceSecret = "k2")
    out += "store saveIfCurrent, stale: ${store.saveIfCurrent(second, expected = second)}"
    out += "store saveIfCurrent: ${store.saveIfCurrent(second, expected = first)}; ${store.load()?.deviceSecret}"
    out += "store suppress, stale: ${store.suppressSignIn(first)}; ${store.isSignInSuppressed()}"
    out += "store suppress: ${store.suppressSignIn(second)}; ${store.isSignInSuppressed()}"
    out += "store allow: ${store.allowSignIn()}; ${store.isSignInSuppressed()}"

    // A new install joins the session a sibling published; then every way a sign-out can end
    // (`SignOut.bloom`): the last account, one of two, an invalid session, a server error, no
    // connection, and nobody signed in.
    val noAccounts = """{"data":{"state":{"deviceId":"d1","accounts":[],"activeAccountId":null,"revision":2,"updatedAt":1},"activeToken":null}}"""
    val oneLeft = """{"data":{"state":{"deviceId":"d1","accounts":[{"accountId":"u2","sessionId":"s2","authuser":1}],"activeAccountId":"u2","revision":2,"updatedAt":1},"activeToken":null}}"""
    val mintOfU2 = MINT.replace("\"accountId\":\"u1\",\"sessionId\":\"s1\"", "\"accountId\":\"u2\",\"sessionId\":\"s2\"").replace("\"activeAccountId\":\"u1\"", "\"activeAccountId\":\"u2\"")

    suspend fun signedInHost(): Pair<OxyNativeHost, World> {
      so.oxy.bloom.storage.resetStores()
      val device = install(World())
      device.app(COMMONS).id = "d1"
      device.app(COMMONS).secret = "k1"
      server.requests.clear()
      server.once.clear()
      server.answers["/session/device/token"] = 200 to MINT
      val signedIn = OxyNativeHost("https://api.test", ::decodeAccessTokenClaims, { 1796169600000.0 })
      signedIn.boot()
      return signedIn to device
    }

    fun left(host: OxyNativeHost, device: World): String {
      val kept = SecureCredentialStore()
      val state = kotlinx.coroutines.runBlocking { kept.load() }
      val marker = kotlinx.coroutines.runBlocking { kept.isSignInSuppressed() }
      val signOutCalls = server.requests.filter { it.contains("/session/device/signout") }
      return "session ${host.session.userId}/${host.session.sessionId}; stored ${state?.let { "${it.sessionId}/${it.userId}/${it.deviceSecret}" }}; marker $marker; slot ${device.app(COMMONS).id}/${device.app(COMMONS).secret}; signout requests ${signOutCalls.size}"
    }

    val (host, device) = signedInHost()
    out += "host boot joins the sibling's session: ${host.session.userId} ${host.session.sessionId}; slot ${device.app(COMMONS).id}/${device.app(COMMONS).secret}"
    server.answers["/session/device/signout"] = 200 to noAccounts
    out += "host sign out, the last account: ${host.signOut()}; ${left(host, device)}; bearer ${host.session.hasAccessToken}; ${server.requests.last()}"

    val (twoAccounts, twoDevice) = signedInHost()
    server.answers["/session/device/signout"] = 200 to oneLeft
    server.answers["/session/device/token"] = 200 to mintOfU2
    out += "host sign out, another account remains: ${twoAccounts.signOut()}; ${left(twoAccounts, twoDevice)}; bearer ${twoAccounts.session.hasAccessToken}"

    val (invalid, invalidDevice) = signedInHost()
    server.answers["/session/device/signout"] = 401 to """{"error":"Invalid session"}"""
    out += "host sign out, an invalid session: ${invalid.signOut()}; ${left(invalid, invalidDevice)}; refreshed before giving up ${server.requests.count { it.contains("/session/device/token") }}"

    val (broken, brokenDevice) = signedInHost()
    server.answers["/session/device/signout"] = 500 to "{}"
    out += "host sign out, the server fails: ${broken.signOut()}; ${left(broken, brokenDevice)}; bearer ${broken.session.hasAccessToken}"

    val (offline, offlineDevice) = signedInHost()
    server.answers.remove("/session/device/signout")
    out += "host sign out, no connection: ${offline.signOut()}; ${left(offline, offlineDevice)}"

    so.oxy.bloom.storage.resetStores()
    install(World())
    server.requests.clear()
    val nobody = OxyNativeHost("https://api.test", ::decodeAccessTokenClaims, { 1796169600000.0 })
    out += "host sign out, nobody signed in: ${nobody.signOut()}; requests ${server.requests.size}"

    // The account model on the whole stack: a sibling's session joined at the cold boot, the profile
    // read after a 401 refreshed once, signing out through the server.
    val shownFlow: (AccountFlow) -> String = { f ->
      "${f.phase} profile=${f.profile?.let { it.displayName ?: it.username }} error=${f.error?.key} commonsMissing=${f.commonsMissing}"
    }
    so.oxy.bloom.storage.resetStores()
    val joined = install(World())
    joined.app(COMMONS).id = "d1"
    joined.app(COMMONS).secret = "k1"
    server.requests.clear()
    server.answers["/session/device/token"] = 200 to MINT
    server.once["/users/me"] = ArrayDeque(listOf(401 to "{}"))
    server.answers["/users/me"] = 200 to """{"id":"u1","username":"ana","name":{"first":"Ana","last":"Díaz"},"avatar":"f1"}"""
    server.answers["/session/device/signout"] = 200 to noAccounts
    val newHost = OxyNativeHost("https://api.test", ::decodeAccessTokenClaims, { 1796169600000.0 })
    val journey = AccountFlow(OxyHostAccount(newHost))
    out += "account before the boot: ${shownFlow(journey)}"
    journey.start()
    out += "account boot joins the device: ${shownFlow(journey)}"
    out += "account requests: ${server.requests.joinToString(" | ") { it.substringBefore(" {") }}"
    journey.signOut()
    out += "account sign out: ${shownFlow(journey)}; ${server.requests.last()}"

    // Signed out, with the identity on the device: "Sign in with Oxy" through Commons.
    so.oxy.bloom.storage.resetStores()
    val bare = install(World())
    bare.app(IDENTITY).identityKey = "04aa"
    server.requests.clear()
    server.once.clear()
    server.answers["/auth/challenge"] = 200 to """{"challenge":"c1","expiresAt":"2026-12-02T00:05:00.000Z"}"""
    server.answers["/auth/verify"] = 200 to SESSION
    server.answers["/users/me"] = 200 to """{"id":"u9","username":"ana"}"""
    val coldHost = OxyNativeHost("https://api.test", ::decodeAccessTokenClaims, { 1796169600000.0 })
    val signedOut = AccountFlow(OxyHostAccount(coldHost))
    signedOut.start()
    out += "account cold boot, nobody on the device: ${shownFlow(signedOut)}"
    signedOut.signInWithOxy()
    out += "account sign in with Oxy: ${shownFlow(signedOut)}; slot ${bare.apps.keys.filter { it.endsWith("devicesession") }}; requests ${server.requests.map { it.substringBefore(" {") }}"

    // No Commons on the device: the other ways in are offered.
    so.oxy.bloom.storage.resetStores()
    val none = install(World())
    server.requests.clear()
    val lonely = AccountFlow(OxyHostAccount(OxyNativeHost("https://api.test", ::decodeAccessTokenClaims, { 1796169600000.0 })))
    lonely.start()
    lonely.signInWithOxy()
    out += "account sign in without Commons: ${shownFlow(lonely)}; requests ${server.requests.size}"

    for (line in out) println(line)
  }
  main.shutdown()
}
