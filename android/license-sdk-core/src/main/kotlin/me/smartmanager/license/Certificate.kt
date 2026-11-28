package me.smartmanager.license

import kotlinx.serialization.json.*

/** Offline verification of the Hub's signed certificate. Uses only embedded PUBLIC keys; no network, no secrets. */
class CertificateVerifier(private val config: LicenseConfig, private val deviceId: String) {
    private val json = Json { ignoreUnknownKeys = true }
    companion object {
        /** A device clock set back by more than this is treated as tampering for subscription licenses. */
        const val CLOCK_TOLERANCE_SECONDS = 24L * 3600
    }

    sealed class Parsed { data class Ok(val info: LicenseInfo) : Parsed(); data class Bad(val reason: InvalidReason) : Parsed() }

    fun parse(token: String): Parsed {
        val parts = token.split('.')
        if (parts.size != 3) return Parsed.Bad(InvalidReason.MALFORMED)
        val header: JsonObject; val payload: JsonObject; val sig: ByteArray
        try {
            header = json.parseToJsonElement(String(B64.unurl(parts[0]))).jsonObject
            payload = json.parseToJsonElement(String(B64.unurl(parts[1]))).jsonObject
            sig = B64.unurl(parts[2])
        } catch (e: Exception) { return Parsed.Bad(InvalidReason.MALFORMED) }
        if (header["alg"]?.jsonPrimitive?.content != "ES256") return Parsed.Bad(InvalidReason.BAD_SIGNATURE) // no alg confusion
        val spki = config.trustedKeys[header["kid"]?.jsonPrimitive?.content] ?: return Parsed.Bad(InvalidReason.UNKNOWN_KEY)
        if (sig.size != 64 || !Crypto.verifyEs256(B64.unstd(spki), "${parts[0]}.${parts[1]}".toByteArray(), sig)) return Parsed.Bad(InvalidReason.BAD_SIGNATURE)
        return try {
            fun l(k: String) = payload[k]?.takeIf { it !is JsonNull }?.jsonPrimitive?.longOrNull
            val info = LicenseInfo(
                licenseId = payload.getValue("lid").jsonPrimitive.content, productId = payload.getValue("pid").jsonPrimitive.content,
                deviceId = payload.getValue("did").jsonPrimitive.content, type = payload.getValue("type").jsonPrimitive.content,
                issuedAt = l("iat")!!, licenseEndsAt = l("exp"), validUntil = l("valid_until"), refreshAfter = l("refresh_after"),
                maxDevices = (l("devices") ?: 1).toInt(),
            )
            when {
                info.productId != config.productId -> Parsed.Bad(InvalidReason.WRONG_PRODUCT)   // an Installments cert never unlocks another app
                info.deviceId != deviceId -> Parsed.Bad(InvalidReason.WRONG_DEVICE)             // copied certificates are useless on other devices
                else -> Parsed.Ok(info)
            }
        } catch (e: Exception) { Parsed.Bad(InvalidReason.MALFORMED) }
    }

    /** Decides the state from a stored certificate. Lifetime certificates ignore the clock entirely: they never lapse offline. */
    fun evaluate(token: String, now: Long, lastSeen: Long): LicenseState {
        val info = when (val p = parse(token)) { is Parsed.Bad -> return LicenseState.Invalid(p.reason); is Parsed.Ok -> p.info }
        if (info.isLifetime) return LicenseState.Valid(info, refreshRecommended = false)
        if (now + CLOCK_TOLERANCE_SECONDS < maxOf(lastSeen, info.issuedAt)) return LicenseState.Invalid(InvalidReason.CLOCK_ROLLBACK)
        val ends = info.licenseEndsAt
        if (ends != null && now > ends) return LicenseState.Expired(info)
        val until = info.validUntil ?: ends
        if (until != null && now > until) return LicenseState.RefreshRequired(info)
        return LicenseState.Valid(info, refreshRecommended = info.refreshAfter != null && now >= info.refreshAfter)
    }
}
