plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.papersage.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.papersage.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { viewBinding = true }
    buildTypes { getByName("debug") { applicationIdSuffix = ".debug" } }
}
kotlin { jvmToolchain(17) }
val caseZip = providers.gradleProperty("caseZip").orNull?.let { rootProject.file(it) }
tasks.withType<Test>().configureEach {
    maxParallelForks = 1
    caseZip?.let { archive ->
        inputs.file(archive)
        systemProperty("caseZip", archive.absolutePath)
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel:2.8.7")
    implementation("androidx.core:core-ktx:1.15.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core-ktx:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}
