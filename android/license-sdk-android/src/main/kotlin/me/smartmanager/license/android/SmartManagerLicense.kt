package me.smartmanager.license.android

import android.content.Context
import me.smartmanager.license.LicenseClient
import me.smartmanager.license.LicenseConfig

/** One-liner wiring for a typical app:  val licenses = SmartManagerLicense.create(context, config) */
object SmartManagerLicense {
    fun create(context: Context, config: LicenseConfig): LicenseClient = LicenseClient(
        config = config.copy(deviceLabel = config.deviceLabel ?: android.os.Build.MODEL),
        keys = AndroidKeystoreKeyProvider("smartmanager_license_${config.productId}"),
        store = EncryptedPrefsStore(context.applicationContext, "smartmanager_license_${config.productId}"),
        http = UrlConnectionTransport(),
    )
}
