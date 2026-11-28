# Integrating a new application (Android)

1. **Register the product** in the dashboard (Products → New product). No backend change needed. Choose policy (`device-bound`), default license type, max devices, offline support/grace.
2. **Embed only public material**: the Hub's public signing key(s) (`kid` → SPKI base64, from `scripts/generate-hub-secrets.mjs` output or `GET /api/v1/.well-known/signing-keys`). No API secret exists or is needed.
3. **Add the SDK** (`android/`, module `license-sdk-android` + `license-sdk-core`):
   ```kotlin
   // settings.gradle.kts of the app
   includeBuild("../smartmanager-license-hub/android")   // or publish the modules to your Maven repo
   // app/build.gradle.kts
   dependencies { implementation("smartmanager-license-sdk:license-sdk-android") }
   ```
   Declare `<uses-permission android:name="android.permission.INTERNET"/>`, set `android:allowBackup="false"` (or exclude `smartmanager_license*` from data extraction).
4. **Wire it**:
   ```kotlin
   val config = LicenseConfig(
       productId = "smartmanager-new-app",                 // exactly as registered
       apiBaseUrl = "https://licenses.smartmanager.me",
       trustedKeys = mapOf("<kid>" to "<spki-base64>"),   // supports rotation: list several
       offlineSupport = true,
   )
   val licenses = SmartManagerLicense.create(applicationContext, config)

   // on a background thread:
   licenses.activate(userEnteredKey)        // throws HubError.* (DeviceLimit, InvalidLicense, Network, …)
   // every app start, offline, instant:
   when (val s = licenses.state()) { is LicenseState.Valid -> …; is LicenseState.RefreshRequired -> …; is LicenseState.Expired -> read-only mode; … }
   // whenever online (e.g. app start/WorkManager):
   licenses.refreshIfNeeded()               // never throws on connectivity loss
   ```
   Transfer to a new phone: old phone `requestTransferCode()`, new phone `activate(sameKey, transferCode = code)`.
5. **Policy in the app**: `Valid` → full use. `Expired` → recommended read-only (view/export), never delete user data. `RefreshRequired` → ask the user to connect. `Invalid(REVOKED|SUSPENDED|DEVICE_REMOVED)` → block and show support contact + `licenses.deviceId()`.
6. **Test with the dashboard**: generate a key, activate, deactivate, hit the device limit, suspend, renew.

## Adding the SDK to an existing Android project
Same steps, plus: keep the app's current check running first; read `licenses.state()` *in addition*, log disagreements for a release or two, then switch over.
Apps with a "no internet" promise must not adopt online mode silently: that is a product/privacy decision (D7).

## SDK facts
`license-sdk-core` is pure Kotlin/JVM with injected `DeviceKeyProvider`, `LicenseStore`, `HttpTransport`, `Clock` (unit-testable, no Android dependency).
`license-sdk-android` supplies Keystore EC key, EncryptedSharedPreferences, HTTPS transport. Nothing product-specific is hardcoded.
**Verification status:** core is tested (14 tests, JVM, against certificates produced by the real Hub). The Android module has **not been compiled** (no Android SDK in the authoring environment) and has not run on a device.
