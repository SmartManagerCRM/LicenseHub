package me.smartmanager.license

/** Per-installation EC P-256 key. On Android it lives in the Keystore and the private half never leaves it. */
interface DeviceKeyProvider {
    /** X.509 SubjectPublicKeyInfo DER of this installation's public key; creates the key if absent. */
    fun publicKeySpki(): ByteArray
    /** SHA256withECDSA signature (ASN.1 DER or raw r||s) over [data]. */
    fun sign(data: ByteArray): ByteArray
}

/** Secure local storage (EncryptedSharedPreferences on Android). Values are short strings. */
interface LicenseStore {
    fun get(name: String): String?
    fun put(name: String, value: String)
    fun remove(name: String)
}

data class HttpResult(val status: Int, val body: String)

/** Minimal transport so the SDK has no networking dependency. Throw an IOException on connectivity failure. */
interface HttpTransport {
    fun post(url: String, jsonBody: String, headers: Map<String, String> = emptyMap()): HttpResult
    fun get(url: String, headers: Map<String, String> = emptyMap()): HttpResult
}

fun interface Clock { fun nowEpochSeconds(): Long }
object SystemClock : Clock { override fun nowEpochSeconds() = System.currentTimeMillis() / 1000 }
