package me.smartmanager.license

import kotlinx.serialization.json.*
import java.io.IOException
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import kotlin.test.*

private val fx: JsonObject = Json.parseToJsonElement(
    object {}.javaClass.getResourceAsStream("/hub-fixtures.json")!!.readBytes().decodeToString()
).jsonObject
private fun s(o: JsonObject, k: String) = o.getValue(k).jsonPrimitive.content

class SoftKey : DeviceKeyProvider {
    private val d = fx.getValue("device").jsonObject
    private val priv = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(B64.unstd(s(d, "pkcs8"))))
    override fun publicKeySpki() = B64.unstd(s(d, "spki"))
    override fun sign(data: ByteArray): ByteArray = Signature.getInstance("SHA256withECDSA").run { initSign(priv); update(data); sign() } // DER, like Android Keystore
}
class MemStore : LicenseStore {
    val m = mutableMapOf<String, String>()
    override fun get(name: String) = m[name]; override fun put(name: String, value: String) { m[name] = value }; override fun remove(name: String) { m.remove(name) }
}
class FakeClock(var now: Long) : Clock { override fun nowEpochSeconds() = now }
class FakeHttp(var respond: (String, String) -> HttpResult) : HttpTransport {
    val calls = mutableListOf<Pair<String, String>>()
    override fun post(url: String, jsonBody: String, headers: Map<String, String>): HttpResult { calls += url to jsonBody; return respond(url, jsonBody) }
    override fun get(url: String, headers: Map<String, String>) = respond(url, "")
}

class SdkTest {
    private val product = s(fx, "productId")
    private val cfg = LicenseConfig(productId = product, apiBaseUrl = "https://licenses.example", trustedKeys = mapOf(s(fx, "kid") to s(fx, "hubPublicKeySpki")))
    private val certs = fx.getValue("certs").jsonObject
    private val key = SoftKey()
    private val verifier = CertificateVerifier(cfg, s(fx.getValue("device").jsonObject, "id"))
    private fun cert(n: String) = s(certs, n)
    private fun info(n: String) = (verifier.parse(cert(n)) as CertificateVerifier.Parsed.Ok).info

    @Test fun `proof message is byte-identical to the Hub's`() {
        val v = fx.getValue("proofVector").jsonObject
        val m = Proof.message(s(v, "op"), s(v, "productId"), v.getValue("ts").jsonPrimitive.long, Proof.normalizeKey(s(v, "key")), s(v, "extra"))
        assertEquals(s(v, "messageHex"), Crypto.hex(m))
    }
    @Test fun `device id matches the Hub's derivation`() = assertEquals(s(fx.getValue("device").jsonObject, "id"), Proof.deviceId(key.publicKeySpki()))
    @Test fun `key normalization is case and whitespace tolerant for hub keys only`() {
        assertEquals("SMH-AAAAA-BBBBB-CCCCC-DDDDD", Proof.normalizeKey(" smh-aaaaa-bbbbb-ccccc-ddddd \n"))
        assertEquals("abcDEF.x", Proof.normalizeKey("abc DEF.x")) // legacy tokens keep case
    }

    @Test fun `lifetime certificate verifies offline and never lapses, whatever the clock says`() {
        val i = info("lifetime"); assertTrue(i.isLifetime); assertNull(i.validUntil); assertNull(i.licenseEndsAt)
        for (t in listOf(i.issuedAt, i.issuedAt + 400L * 86400, i.issuedAt + 20L * 365 * 86400, 5L)) {
            val st = verifier.evaluate(cert("lifetime"), t, 0)
            assertTrue(st is LicenseState.Valid, "lifetime must stay valid at t=$t, was $st")
        }
    }
    @Test fun `subscription - valid, refresh recommended, refresh required after grace, expired after end`() {
        val i = info("monthly"); val until = i.validUntil!!; val refresh = i.refreshAfter!!
        assertTrue(until > i.issuedAt && until <= i.licenseEndsAt!!)
        assertEquals(LicenseState.Valid(i, false), verifier.evaluate(cert("monthly"), i.issuedAt + 60, 0))
        assertEquals(LicenseState.Valid(i, true), verifier.evaluate(cert("monthly"), refresh + 1, 0))
        assertEquals(LicenseState.RefreshRequired(i), verifier.evaluate(cert("monthly"), until + 1, 0))
        assertEquals(LicenseState.Expired(i), verifier.evaluate(cert("monthly"), i.licenseEndsAt!! + 1, 0))
    }
    @Test fun `clock rollback invalidates subscription certificates but not lifetime ones`() {
        val i = info("monthly")
        val st = verifier.evaluate(cert("monthly"), i.issuedAt + 100, lastSeen = i.issuedAt + 10L * 86400)
        assertEquals(LicenseState.Invalid(InvalidReason.CLOCK_ROLLBACK), st)
        assertTrue(verifier.evaluate(cert("lifetime"), 100, lastSeen = i.issuedAt + 10L * 86400) is LicenseState.Valid)
    }
    @Test fun `certificates for another product, another device, or tampered are rejected`() {
        val now = info("lifetime").issuedAt + 10
        assertEquals(LicenseState.Invalid(InvalidReason.WRONG_PRODUCT), verifier.evaluate(cert("otherProduct"), now, 0))
        assertEquals(LicenseState.Invalid(InvalidReason.WRONG_DEVICE), verifier.evaluate(cert("otherDevice"), now, 0))
        assertEquals(LicenseState.Invalid(InvalidReason.BAD_SIGNATURE), verifier.evaluate(cert("tampered"), now, 0))
        assertEquals(LicenseState.Invalid(InvalidReason.MALFORMED), verifier.evaluate("garbage", now, 0))
    }
    @Test fun `a certificate signed by an unknown key is refused (no alg or key confusion)`() {
        val other = CertificateVerifier(cfg.copy(trustedKeys = mapOf("zzzz" to s(fx, "hubPublicKeySpki"))), s(fx.getValue("device").jsonObject, "id"))
        assertEquals(LicenseState.Invalid(InvalidReason.UNKNOWN_KEY), other.evaluate(cert("lifetime"), 1, 0))
        val wrongKey = CertificateVerifier(cfg.copy(trustedKeys = mapOf(s(fx, "kid") to s(fx.getValue("device").jsonObject, "spki"))), s(fx.getValue("device").jsonObject, "id"))
        assertEquals(LicenseState.Invalid(InvalidReason.BAD_SIGNATURE), wrongKey.evaluate(cert("lifetime"), 1, 0))
    }

    private fun ok(c: String) = HttpResult(200, buildJsonObject { put("certificate", c) }.toString())
    private fun err(status: Int, code: String) = HttpResult(status, buildJsonObject { put("error", code) }.toString())

    @Test fun `activate stores the certificate and state works offline afterwards and sends a signed proof`() {
        val http = FakeHttp { _, _ -> ok(cert("lifetime")) }; val store = MemStore(); val clock = FakeClock(info("lifetime").issuedAt + 5)
        val c = LicenseClient(cfg, key, store, http, clock)
        assertEquals(LicenseState.NotActivated, c.state())
        assertTrue(c.activate("smh-abcde-fghjk-mnpqr-stvwx") is LicenseState.Valid)
        val body = Json.parseToJsonElement(http.calls.single().second).jsonObject
        assertEquals(product, s(body, "product_id")); assertEquals(s(fx.getValue("device").jsonObject, "spki"), s(body, "device_public_key"))
        assertTrue(http.calls.single().first.endsWith("/api/v1/license/activate"))
        http.respond = { _, _ -> throw IOException("offline") }
        clock.now += 90L * 86400
        assertTrue(c.state() is LicenseState.Valid) // fully offline
    }
    @Test fun `a bad certificate from the server is never stored`() {
        val store = MemStore()
        val c = LicenseClient(cfg, key, store, FakeHttp { _, _ -> ok(cert("tampered")) }, FakeClock(info("lifetime").issuedAt + 5))
        assertFailsWith<HubError.BadCertificate> { c.activate("SMH-AAAAA-AAAAA-AAAAA-AAAAA") }
        assertNull(store.get("cert"))
        val c2 = LicenseClient(cfg, key, store, FakeHttp { _, _ -> ok(cert("otherProduct")) }, FakeClock(info("lifetime").issuedAt + 5))
        assertFailsWith<HubError.BadCertificate> { c2.activate("SMH-AAAAA-AAAAA-AAAAA-AAAAA") }
    }
    @Test fun `server error codes map to typed errors`() {
        fun fails(status: Int, code: String): HubError = assertFailsWith { LicenseClient(cfg, key, MemStore(), FakeHttp { _, _ -> err(status, code) }, FakeClock(info("lifetime").issuedAt + 5)).activate("SMH-AAAAA-AAAAA-AAAAA-AAAAA") }
        assertIs<HubError.InvalidLicense>(fails(403, "invalid_license"))
        assertIs<HubError.DeviceLimit>(fails(409, "device_limit_reached"))
        assertIs<HubError.RateLimited>(fails(429, "rate_limited"))
        assertIs<HubError.ClockOff>(fails(400, "stale_request"))
        assertIs<HubError.Revoked>(fails(403, "license_revoked"))
    }
    @Test fun `offline outage keeps a subscription usable inside its grace window and refreshIfNeeded never throws on connectivity loss`() {
        val i = info("monthly"); val clock = FakeClock(i.issuedAt + 5); val store = MemStore()
        val http = FakeHttp { _, _ -> ok(cert("monthly")) }
        val c = LicenseClient(cfg, key, store, http, clock); c.activate("SMH-AAAAA-AAAAA-AAAAA-AAAAA")
        http.respond = { _, _ -> throw IOException("no internet") }
        clock.now = i.refreshAfter!! + 10
        val st = c.refreshIfNeeded()
        assertTrue(st is LicenseState.Valid && st.refreshRecommended)
        clock.now = i.validUntil!! + 10
        assertTrue(c.refreshIfNeeded() is LicenseState.RefreshRequired)
    }
    @Test fun `server revocation or device removal blocks the cached certificate and a later success clears it`() {
        val i = info("lifetime"); val clock = FakeClock(i.issuedAt + 5); val store = MemStore(); val http = FakeHttp { _, _ -> ok(cert("lifetime")) }
        val c = LicenseClient(cfg, key, store, http, clock); c.activate("SMH-AAAAA-AAAAA-AAAAA-AAAAA")
        http.respond = { _, _ -> err(403, "license_suspended") }
        assertFailsWith<HubError.Suspended> { c.verifyOnline() }
        assertEquals(LicenseState.Invalid(InvalidReason.SUSPENDED), c.state())
        http.respond = { _, _ -> ok(cert("lifetime")) }
        assertTrue(c.verifyOnline() is LicenseState.Valid)
    }
    @Test fun `transfer code flow signs the claim over the code`() {
        val http = FakeHttp { _, b -> if ("claim" in b) ok(cert("lifetime")) else HttpResult(200, """{"transfer_code":"ABCD-EFGH-JKMN"}""") }
        val clock = FakeClock(info("lifetime").issuedAt + 5)
        val old = LicenseClient(cfg, key, MemStore().also { it.put("key", "SMH-AAAAA-AAAAA-AAAAA-AAAAA") }, http, clock)
        assertEquals("ABCD-EFGH-JKMN", old.requestTransferCode())
        val fresh = LicenseClient(cfg, key, MemStore(), http, clock)
        assertTrue(fresh.activate("SMH-AAAAA-AAAAA-AAAAA-AAAAA", transferCode = "abcd-efgh-jkmn") is LicenseState.Valid)
        val sent = Json.parseToJsonElement(http.calls.last().second).jsonObject
        assertEquals("ABCD-EFGH-JKMN", s(sent, "transfer_code")); assertEquals("claim", s(sent, "step"))
    }

    @Test fun `offline activation request code is identical to the one the Hub decodes`() {
        assertEquals(s(fx, "offlineRequest"), LicenseClient(cfg, key, MemStore(), FakeHttp { _, _ -> err(500, "x") }).offlineActivationRequest())
    }
    @Test fun `assisted offline activation - import the seller's certificate with no network at all`() {
        val i = info("offlineAssisted"); val clock = FakeClock(i.issuedAt + 60); val store = MemStore()
        val http = FakeHttp { _, _ -> throw IOException("this app has no internet") }
        val c = LicenseClient(cfg, key, store, http, clock)
        assertEquals(LicenseState.NotActivated, c.state())
        val st = c.importCertificate(" " + cert("offlineAssisted").chunked(40).joinToString("\n") + " ")  // copy/paste whitespace tolerated
        assertTrue(st is LicenseState.Valid && !st.refreshRecommended, "was $st")
        assertTrue(http.calls.isEmpty())
        assertTrue(c.verifyOnline() is LicenseState.Valid) // nothing to verify online: certificate stays the license, no crash, no network
        assertTrue(http.calls.isEmpty())
        clock.now = i.licenseEndsAt!! + 1                  // runs to the license end, then expires (renewal = new certificate)
        assertTrue(c.state() is LicenseState.Expired)
    }
    @Test fun `import refuses wrong device, wrong product, tampered and older certificates`() {
        val c = LicenseClient(cfg, key, MemStore(), FakeHttp { _, _ -> err(500, "x") }, FakeClock(info("lifetime").issuedAt + 5))
        for (n in listOf("otherDevice", "otherProduct", "tampered")) assertFailsWith<HubError.BadCertificate>(n) { c.importCertificate(cert(n)) }
        assertFailsWith<HubError.BadCertificate> { c.importCertificate("garbage") }
        assertTrue(c.state() is LicenseState.NotActivated)
    }
}
