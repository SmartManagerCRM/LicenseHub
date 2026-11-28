package me.smartmanager.license.android

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import me.smartmanager.license.LicenseStore

/**
 * Certificate, key and clock mark in EncryptedSharedPreferences. Exclude this file from backup
 * (android:allowBackup="false" or dataExtractionRules) so license data never moves to another phone.
 */
class EncryptedPrefsStore(context: Context, name: String = "smartmanager_license") : LicenseStore {
    private val prefs = EncryptedSharedPreferences.create(
        context, name, MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV, EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )
    override fun get(name: String): String? = prefs.getString(name, null)
    override fun put(name: String, value: String) { prefs.edit().putString(name, value).apply() }
    override fun remove(name: String) { prefs.edit().remove(name).apply() }
}
