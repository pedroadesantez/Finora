import java.net.URI

plugins {
    id("com.android.application")
}

/** The server the app opens. It is part of the app, so each server needs its own build. */
fun origin(name: String, fallback: String): String {
    val value = providers.gradleProperty(name).getOrElse(fallback)
    val uri = URI(value)
    require(uri.host != null && value == "${uri.scheme}://${uri.authority}") {
        "$name must be only a scheme, host and port, such as https://finora.example.com"
    }
    return value
}

android {
    namespace = "io.github.pedroadesantez.finora"
    compileSdk = 36

    defaultConfig {
        applicationId = "io.github.pedroadesantez.finora"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
    }
    buildFeatures {
        buildConfig = true
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // The phone reaches this computer through the USB cable: adb reverse tcp:4000 tcp:4000
            buildConfigField("String", "ORIGIN", "\"${origin("finoraDebugUrl", "http://localhost:4000")}\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            // Not a real address: building a release without one fails below.
            buildConfigField("String", "ORIGIN", "\"${origin("finoraUrl", "https://finora.invalid")}\"")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint {
        warningsAsErrors = true
        // Newer versions are a choice for later, not a mistake.
        disable += listOf("GradleDependency", "AndroidGradlePluginVersion", "NewerVersionAvailable", "OldTargetApi")
    }
}

val releaseUrl = providers.gradleProperty("finoraUrl").orElse("")
val checkReleaseUrl = tasks.register("checkReleaseUrl") {
    val url = releaseUrl
    doLast {
        check(url.get().startsWith("https://")) {
            "Name the server: gradlew assembleRelease -PfinoraUrl=https://finora.example.com"
        }
    }
}
tasks.configureEach {
    if (name == "preReleaseBuild") dependsOn(checkReleaseUrl)
}

dependencies {
    implementation("androidx.activity:activity:1.13.0")
    implementation("androidx.webkit:webkit:1.14.0")
    testImplementation("junit:junit:4.13.2")
}
