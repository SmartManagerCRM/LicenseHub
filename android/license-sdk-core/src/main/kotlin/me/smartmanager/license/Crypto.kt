package me.smartmanager.license

import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

internal object B64 {
    private val enc = Base64.getUrlEncoder().withoutPadding()
    private val dec = Base64.getUrlDecoder()
    fun url(b: ByteArray): String = enc.encodeToString(b)
    fun unurl(s: String): ByteArray = dec.decode(s)
    fun std(b: ByteArray): String = Base64.getEncoder().encodeToString(b)
    fun unstd(s: String): ByteArray = Base64.getMimeDecoder().decode(s)
}

internal object Crypto {
    fun sha256(b: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(b)
    fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    /** Raw r||s (64 bytes) -> ASN.1 DER, so JDK/Android "SHA256withECDSA" can verify WebCrypto-style signatures on every API level. */
    fun rawToDer(raw: ByteArray): ByteArray {
        require(raw.size == 64) { "bad signature length" }
        fun int(off: Int): ByteArray {
            var i = off; while (i < off + 31 && raw[i] == 0.toByte()) i++
            var v = raw.copyOfRange(i, off + 32)
            if (v[0] < 0) v = byteArrayOf(0) + v
            return byteArrayOf(0x02, v.size.toByte()) + v
        }
        val body = int(0) + int(32)
        return byteArrayOf(0x30, body.size.toByte()) + body
    }

    fun verifyEs256(spki: ByteArray, data: ByteArray, rawSig: ByteArray): Boolean = try {
        val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(spki))
        Signature.getInstance("SHA256withECDSA").run { initVerify(pub); update(data); verify(rawToDer(rawSig)) }
    } catch (e: Exception) { false }
}

/** Canonical request proof shared with the Hub: signs operation, product, time and the license key hash with the device key. */
object Proof {
    const val REQUEST_PREFIX = "SMH-ACT1"
    /** Hub keys are case-insensitive and whitespace-tolerant; legacy tokens are used verbatim minus whitespace. */
    fun normalizeKey(raw: String): String {
        val t = raw.filter { !it.isWhitespace() }
        return if (t.startsWith("SMH-", ignoreCase = true)) t.uppercase() else t
    }
    fun message(op: String, productId: String, ts: Long, normalizedKey: String, extra: String = ""): ByteArray =
        "HUB-v1\n$op\n$productId\n$ts\n${Crypto.hex(Crypto.sha256(normalizedKey.toByteArray()))}\n$extra".toByteArray(Charsets.UTF_8)

    /** Device id as computed by the Hub: first 32 hex chars of SHA-256(SPKI DER). */
    fun deviceId(spki: ByteArray): String = Crypto.hex(Crypto.sha256(spki)).take(32)
}
