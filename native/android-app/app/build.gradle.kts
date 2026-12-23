plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

fun buildConfigValue(propertyName: String, environmentName: String, fallback: String): String {
    val value = providers.gradleProperty(propertyName)
        .orElse(providers.environmentVariable(environmentName))
        .orElse(fallback)
        .get()
    return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
}
android {
    namespace = "com.aksale.nativeapp"
    compileSdk = 37
    defaultConfig {
        applicationId = "com.ak.hardware.sales"
        minSdk = 26
        targetSdk = 37
        // Keep the same Firebase/Android package and a code greater than the
        // existing 2.1.317 APK so a correctly signed Native upgrade is possible.
        versionCode = 2_000_001
        versionName = "3.0.0-native-preview"
        buildConfigField("String", "AK_FIREBASE_API_KEY", buildConfigValue("akFirebaseApiKey", "AK_FIREBASE_API_KEY", "AIzaSyDGhZyvZUZgCWeE05G5Gy2OWfA3cMQPm_Q"))
        buildConfigField("String", "AK_FIREBASE_APP_ID", buildConfigValue("akFirebaseAppId", "AK_FIREBASE_APP_ID", "1:1046694954841:android:f1c9d2daeaa9358c33ae48"))
        buildConfigField("String", "AK_FIREBASE_PROJECT_ID", buildConfigValue("akFirebaseProjectId", "AK_FIREBASE_PROJECT_ID", "ak-onlin-sales"))
        buildConfigField("String", "AK_FIREBASE_SENDER_ID", buildConfigValue("akFirebaseSenderId", "AK_FIREBASE_SENDER_ID", "1046694954841"))
        buildConfigField("String", "AK_GOOGLE_WEB_CLIENT_ID", buildConfigValue("akGoogleWebClientId", "AK_GOOGLE_WEB_CLIENT_ID", "1046694954841-qb0v8hgnmuo44sapj3o1dvjf6h11b6bv.apps.googleusercontent.com"))
    }
    signingConfigs {
        create("release") {
            storeFile = file("ak-release.keystore")
            storePassword = providers.environmentVariable("AK_RELEASE_STORE_PASSWORD").orNull ?: ""
            keyAlias = providers.environmentVariable("AK_RELEASE_KEY_ALIAS").orNull ?: ""
            keyPassword = providers.environmentVariable("AK_RELEASE_KEY_PASSWORD").orNull ?: ""
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        // Robolectric defaults to repo1.maven.org, which is frequently rate-limited
        // in GitHub-hosted CI. Use the canonical Maven Central endpoint instead.
        unitTests.all {
            it.systemProperty("robolectric.dependency.repo.url", "https://repo.maven.apache.org/maven2")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

}
kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.room:room-runtime:2.8.5")
    implementation("androidx.room:room-ktx:2.8.5")
    implementation(platform("com.google.firebase:firebase-bom:34.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("com.google.firebase:firebase-functions")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")
    implementation("com.google.zxing:core:3.5.3")
    ksp("androidx.room:room-compiler:2.8.5")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
    testImplementation("androidx.test:core:1.6.1")
    testImplementation("org.robolectric:robolectric:4.14.1")
}
