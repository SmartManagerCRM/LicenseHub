package me.smartmanager.license

import kotlinx.serialization.json.*
import java.io.IOException

/**
 * Entry point of the SDK. Create one per app with a [LicenseConfig]; the platform pieces are injected
 * (see the license-sdk-android module for the Android implementations).
 *
 *   val client = LicenseClient(config, keyProvider, store, transport)
 *   client.activate(userEnteredKey)        // online, once
 *   client.state()                         // offline, on every app start
 *   client.refreshIfNeeded()               // best effort whenever online
 */
class LicenseClient(
    private val config: LicenseConfig,
    private val keys: DeviceKeyProvider,
    private val store: LicenseStore,
    private val http: HttpTransport,
    private val clock: Clock = SystemClock,
) {
    private val json = Json { ignoreUnknownKeys = true }
    private val base = config.apiBaseUrl.trimEnd('/') + "/api/v1/license"
    private val deviceId by lazy { Proof.deviceId(keys.publicKeySpki()) }
    private val verifier by lazy { CertificateVerifier(config, deviceId) }

    private companion object {
        const val K_CERT = "cert"; const val K_KEY = "key"; const val K_SEEN = "last_seen"; const val K_BLOCK = "server_block"
    }

    /** Device id shown to support staff when they must resolve an activation problem. */
    fun deviceId(): String = deviceId

    // ------------------------------------------------------------------ offline state
    /** Fully offline. Safe to call on every start. Records the highest time seen to detect clock rollback. */
    fun state(): LicenseState {
        val cert = store.get(K_CERT) ?: return LicenseState.NotActivated
        when (store.get(K_BLOCK)) {
            "license_revoked" -> return LicenseState.Invalid(InvalidReason.REVOKED)
            "license_suspended" -> return LicenseState.Invalid(InvalidReason.SUSPENDED)
            "device_not_activated" -> return LicenseState.Invalid(InvalidReason.DEVICE_REMOVED)
            "license_expired" -> (verifier.parse(cert) as? CertificateVerifier.Parsed.Ok)?.let { return LicenseState.Expired(it.info) }
        }
        val now = clock.nowEpochSeconds()
        val seen = store.get(K_SEEN)?.toLongOrNull() ?: 0L
        val s = verifier.evaluate(cert, now, seen)
        if (now > seen && s !is LicenseState.Invalid) store.put(K_SEEN, now.toString())
        return s
    }

    // ------------------------------------------------------------------ assisted offline activation
    /**
     * For apps that have no internet permission. Show this code to the customer; they send it to the seller, who issues a certificate for it in the
     * License Hub dashboard (after verifying the customer). It contains only this installation's PUBLIC key.
     */
    fun offlineActivationRequest(): String {
        val spki = keys.publicKeySpki()
        return "${Proof.REQUEST_PREFIX}.${B64.url(spki)}.${B64.url(Crypto.sha256(spki)).take(6)}"
    }

    /** Imports a certificate issued by the seller. Verified offline against the embedded public key; must match this product and this device. */
    fun importCertificate(certificate: String): LicenseState {
        val cert = certificate.filter { !it.isWhitespace() }
        when (val p = verifier.parse(cert)) {
            is CertificateVerifier.Parsed.Bad -> throw HubError.BadCertificate(p.reason.name)
            is CertificateVerifier.Parsed.Ok -> Unit
        }
        // Never let an older certificate replace a newer one for the same license (renewals only move forward).
        val cur = store.get(K_CERT)?.let { verifier.parse(it) as? CertificateVerifier.Parsed.Ok }?.info
        val neu = (verifier.parse(cert) as CertificateVerifier.Parsed.Ok).info
        if (cur != null && cur.licenseId == neu.licenseId && neu.issuedAt < cur.issuedAt) throw HubError.BadCertificate("older than the installed certificate")
        store.put(K_CERT, cert); store.remove(K_BLOCK)
        val now = clock.nowEpochSeconds()
        if (now > (store.get(K_SEEN)?.toLongOrNull() ?: 0L)) store.put(K_SEEN, now.toString())
        return state()
    }

    // ------------------------------------------------------------------ online operations
    fun activate(licenseKey: String, transferCode: String? = null): LicenseState {
        val (path, extra) = if (transferCode == null) "activate" to "" else "transfer" to transferCode.uppercase().filter { !it.isWhitespace() }
        val op = if (transferCode == null) "activate" else "transfer-claim"
        val body = call(path, op, licenseKey, extra, buildMap {
            if (transferCode != null) { put("step", JsonPrimitive("claim")); put("transfer_code", JsonPrimitive(extra)) }
            config.deviceLabel?.let { put("device_label", JsonPrimitive(it)) }
        })
        accept(body, licenseKey)
        return state()
    }

    /** Contact the Hub, replace the stored certificate. Network failure leaves the cached certificate (offline use continues). */
    fun verifyOnline(): LicenseState {
        // An offline-assisted install has a certificate but no stored key: there is nothing to verify online, the certificate is the license.
        val key = store.get(K_KEY) ?: return state()
        try {
            accept(call("verify", "verify", key), key)
        } catch (e: HubError.Network) {
            return state()
        } catch (e: HubError) {
            if (e.code in setOf("license_revoked", "license_suspended", "license_expired", "device_not_activated")) store.put(K_BLOCK, e.code)
            throw e
        }
        return state()
    }

    /** Refresh only when the certificate asks for it (or the grace window is gone). Never throws for connectivity problems. */
    fun refreshIfNeeded(): LicenseState {
        val s = state()
        val due = (s is LicenseState.Valid && s.refreshRecommended) || s is LicenseState.RefreshRequired
        return if (due) try { verifyOnline() } catch (e: HubError) { s } else s
    }

    fun deactivate() {
        val key = store.get(K_KEY) ?: return
        call("deactivate", "deactivate", key)
        clearLocal()
    }

    /** Old phone: returns a one-time code (valid 24 h) to type into the new phone. */
    fun requestTransferCode(): String {
        val key = store.get(K_KEY) ?: throw HubError.NotActivated()
        val r = call("transfer", "transfer-request", key, "", mapOf("step" to JsonPrimitive("request")))
        return r["transfer_code"]!!.jsonPrimitive.content
    }

    /** Local data removal only (e.g. after support released this device). Does not contact the server. */
    fun clearLocal() { listOf(K_CERT, K_KEY, K_BLOCK).forEach(store::remove) }

    // ------------------------------------------------------------------ internals
    private fun call(path: String, op: String, licenseKey: String, extraSigned: String = "", extra: Map<String, JsonElement> = emptyMap()): JsonObject {
        val ts = clock.nowEpochSeconds()
        val nk = Proof.normalizeKey(licenseKey)
        val spki = keys.publicKeySpki()
        val sig = keys.sign(Proof.message(op, config.productId, ts, nk, extraSigned))
        val payload = buildJsonObject {
            put("license_key", licenseKey.trim()); put("product_id", config.productId); put("device_public_key", B64.std(spki))
            put("ts", ts); put("signature", B64.url(sig))
            config.appVersion?.let { put("app_version", it) }
            extra.forEach { (k, v) -> put(k, v) }
        }
        val res = try { http.post("$base/$path", payload.toString()) } catch (e: IOException) { throw HubError.Network(e) }
        val obj = runCatching { json.parseToJsonElement(res.body).jsonObject }.getOrNull() ?: throw HubError.Server("bad_response", "HTTP ${res.status}")
        if (res.status in 200..299) return obj
        val code = obj["error"]?.jsonPrimitive?.contentOrNull ?: "error"
        throw when (code) {
            "invalid_license", "invalid_signature" -> HubError.InvalidLicense()
            "device_limit_reached" -> HubError.DeviceLimit()
            "license_expired" -> HubError.Expired(); "license_suspended" -> HubError.Suspended(); "license_revoked" -> HubError.Revoked()
            "rate_limited" -> HubError.RateLimited(); "stale_request" -> HubError.ClockOff()
            "invalid_transfer_code" -> HubError.InvalidTransferCode(); "device_not_activated" -> HubError.NotActivated()
            else -> HubError.Server(code, obj["message"]?.jsonPrimitive?.contentOrNull ?: code)
        }
    }

    /** Never trust the server blindly either: the returned certificate must verify against the embedded public key and match this device/product. */
    private fun accept(resp: JsonObject, licenseKey: String) {
        val cert = resp["certificate"]?.jsonPrimitive?.contentOrNull ?: throw HubError.BadCertificate("missing")
        when (val p = verifier.parse(cert)) {
            is CertificateVerifier.Parsed.Bad -> throw HubError.BadCertificate(p.reason.name)
            is CertificateVerifier.Parsed.Ok -> Unit
        }
        store.put(K_CERT, cert); store.put(K_KEY, Proof.normalizeKey(licenseKey)); store.remove(K_BLOCK)
        val now = clock.nowEpochSeconds()
        if (now > (store.get(K_SEEN)?.toLongOrNull() ?: 0L)) store.put(K_SEEN, now.toString())
    }
}
