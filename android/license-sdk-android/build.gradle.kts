// NOT COMPILED IN THE AUTHORING ENVIRONMENT (no Android SDK there). Build it in Android Studio / CI with ANDROID_HOME set.
plugins { id("com.android.library") version "8.7.3"; kotlin("android") version "2.0.21" }
android {
    namespace = "me.smartmanager.license.android"
    compileSdk = 35
    defaultConfig { minSdk = 24; consumerProguardFiles("consumer-rules.pro") }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    api(project(":license-sdk-core"))
    implementation("androidx.security:security-crypto:1.1.0-alpha06")
}
