package me.smartmanager.license

/** What the host app configures. Nothing here is specific to any SmartManager product. */
data class LicenseConfig(
    /** The product id registered in the License Hub (e.g. "smartmanager-installments"). */
    val productId: String,
    val apiBaseUrl: String,
    /** Hub signing public keys the app trusts: key id -> X.509 SPKI (base64). Several keys allow rotation. */
    val trustedKeys: Map<String, String>,
    /** device-bound | first-use | tenant-bound. Informational for the host app; enforcement is server-side. */
    val licensePolicy: String = "device-bound",
    /** If false the app needs the Hub regularly (short cache window set by the server). */
    val offlineSupport: Boolean = true,
    /** Require the user to be online for the very first activation (always true: activation is a server operation). */
    val requireOnlineActivation: Boolean = true,
    val appVersion: String? = null,
    val deviceLabel: String? = null,
)

enum class InvalidReason { BAD_SIGNATURE, UNKNOWN_KEY, WRONG_PRODUCT, WRONG_DEVICE, CLOCK_ROLLBACK, MALFORMED, REVOKED, SUSPENDED, DEVICE_REMOVED }

data class LicenseInfo(
    val licenseId: String, val productId: String, val deviceId: String, val type: String,
    val issuedAt: Long, val licenseEndsAt: Long?, val validUntil: Long?, val refreshAfter: Long?, val maxDevices: Int,
) { val isLifetime get() = type == "lifetime" }

sealed class LicenseState {
    object NotActivated : LicenseState()
    /** Usable. [refreshRecommended] means: contact the Hub when online. [offlineGrace]: valid on cached certificate only. */
    data class Valid(val info: LicenseInfo, val refreshRecommended: Boolean) : LicenseState()
    /** Subscription grace window used up: must reach the Hub to continue (the license itself may still be valid). */
    data class RefreshRequired(val info: LicenseInfo) : LicenseState()
    /** The license term ended (renew it); data stays accessible, the host app decides read-only behaviour. */
    data class Expired(val info: LicenseInfo) : LicenseState()
    data class Invalid(val reason: InvalidReason) : LicenseState()
    val allowsUse get() = this is Valid
}

/** Errors surfaced to the UI. [code] matches the Hub API error codes where applicable. */
sealed class HubError(val code: String, message: String) : Exception(message) {
    class Network(cause: Throwable) : HubError("network", "Cannot reach the license server: ${cause.message}")
    class InvalidLicense : HubError("invalid_license", "This license key is not valid for this app")
    class DeviceLimit : HubError("device_limit_reached", "Device limit reached. Deactivate another device or contact support")
    class Expired : HubError("license_expired", "The license has expired")
    class Suspended : HubError("license_suspended", "The license is suspended")
    class Revoked : HubError("license_revoked", "The license was revoked")
    class RateLimited : HubError("rate_limited", "Too many attempts, try again later")
    class ClockOff : HubError("stale_request", "The device clock is wrong. Correct the date and time")
    class InvalidTransferCode : HubError("invalid_transfer_code", "Transfer code is invalid or expired")
    class NotActivated : HubError("device_not_activated", "This device is not activated")
    class BadCertificate(why: String) : HubError("bad_certificate", "Server returned a certificate that failed verification: $why")
    class Server(code: String, message: String) : HubError(code, message)
}
