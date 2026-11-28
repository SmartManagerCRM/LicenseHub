pluginManagement { repositories { gradlePluginPortal(); google(); mavenCentral() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "smartmanager-license-sdk"
include(":license-sdk-core")
// The Android adapter needs the Android SDK; it is only included when one is installed.
if (System.getenv("ANDROID_HOME") != null || System.getenv("ANDROID_SDK_ROOT") != null) include(":license-sdk-android")
