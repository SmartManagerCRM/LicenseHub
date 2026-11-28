package me.smartmanager.license.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import me.smartmanager.license.DeviceKeyProvider
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * Per-installation EC P-256 key in the Android Keystore (non-exportable; hardware-backed where available, StrongBox when present).
 * Uninstall / clear-data / factory reset deletes it, which is exactly what makes a copied app data folder useless on another phone.
 * [alias] must be unique per app (e.g. use the product id).
 */
class AndroidKeystoreKeyProvider(private val alias: String = "smartmanager_license_device_key") : DeviceKeyProvider {
    private val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @Synchronized private fun ensure() {
        if (ks.containsAlias(alias)) return
        fun spec(strongBox: Boolean) = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256)
            .apply { if (strongBox && android.os.Build.VERSION.SDK_INT >= 28) setIsStrongBoxBacked(true) }.build()
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        try { gen.initialize(spec(true)); gen.generateKeyPair() } catch (e: Exception) { gen.initialize(spec(false)); gen.generateKeyPair() }
    }

    override fun publicKeySpki(): ByteArray { ensure(); return ks.getCertificate(alias).publicKey.encoded }

    override fun sign(data: ByteArray): ByteArray {
        ensure()
        val key = ks.getKey(alias, null) as PrivateKey
        return Signature.getInstance("SHA256withECDSA").run { initSign(key); update(data); sign() } // DER; the Hub accepts DER and raw
    }
}
