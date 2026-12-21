plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Signature : la même clé à chaque version, sinon Android refuse la mise à jour.
// En CI, elle vient des secrets GitHub (jamais dans le dépôt). Sans clé : APK de test (debug).
val keystorePath: String? = System.getenv("MYSLEEP_KEYSTORE")
val keystorePassword: String? = System.getenv("MYSLEEP_KEYSTORE_PASSWORD")

android {
    namespace = "app.mysleep.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.mysleep.android"
        minSdk = 26
        targetSdk = 34
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.0.0"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    }

    signingConfigs {
        if (keystorePath != null && keystorePassword != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                keyAlias = "mysleep"
                keyPassword = keystorePassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    lint {
        // Faux positif : CAMERA est retirée du manifeste (tools:node="remove"), MySleep n'utilise pas la caméra.
        disable += "PermissionImpliesUnsupportedChromeOsHardware"
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // WebRTC (même moteur que Chrome) : image chiffrée de bout en bout, encodeur matériel du téléphone.
    implementation("io.github.webrtc-sdk:android:150.7871.10")
}
