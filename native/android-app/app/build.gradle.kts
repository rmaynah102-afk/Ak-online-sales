plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

fun buildConfigValue(propertyName: String, environmentName: String): String {
    val value = providers.gradleProperty(propertyName)
        .orElse(providers.environmentVariable(environmentName))
        .orElse("")
        .get()
    return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
}
android {
    namespace = "com.aksale.nativeapp"
    compileSdk = 37
    defaultConfig {
        applicationId = "com.aksale.nativeapp"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0-native-preview"
        buildConfigField("String", "AK_FIREBASE_API_KEY", buildConfigValue("akFirebaseApiKey", "AK_FIREBASE_API_KEY"))
        buildConfigField("String", "AK_FIREBASE_APP_ID", buildConfigValue("akFirebaseAppId", "AK_FIREBASE_APP_ID"))
        buildConfigField("String", "AK_FIREBASE_PROJECT_ID", buildConfigValue("akFirebaseProjectId", "AK_FIREBASE_PROJECT_ID"))
        buildConfigField("String", "AK_FIREBASE_SENDER_ID", buildConfigValue("akFirebaseSenderId", "AK_FIREBASE_SENDER_ID"))
        buildConfigField("String", "AK_GOOGLE_WEB_CLIENT_ID", buildConfigValue("akGoogleWebClientId", "AK_GOOGLE_WEB_CLIENT_ID"))
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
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
    implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.2")
    ksp("androidx.room:room-compiler:2.8.5")
    debugImplementation("androidx.compose.ui:ui-tooling")
    testImplementation("junit:junit:4.13.2")
    testImplementation("androidx.test:core:1.6.1")
    testImplementation("org.robolectric:robolectric:4.14.1")
}
