plugins {
    id("com.android.application")
}

// The app has the version of Posterrama that it came with. A TV only takes a file with a higher number.
val posterrama = Regex("\"version\": \"((\\d+)\\.(\\d+)\\.(\\d+)[^\"]*)\"")
    .find(providers.fileContents(rootProject.layout.projectDirectory.file("../../package.json")).asText.get())!!
    .groupValues

// The key for the store stays outside the project. Without it, a release is not signed.
val signingFile = providers.environmentVariable("POSTERRAMA_TV_KEYSTORE").orNull

android {
    namespace = "app.posterrama.tv"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.posterrama.tv"
        // Android 9: the oldest that TVs and Fire TV sticks with a current web view have
        minSdk = 28
        targetSdk = 36
        versionCode = posterrama[2].toInt() * 10_000 + posterrama[3].toInt() * 100 + posterrama[4].toInt()
        versionName = posterrama[1]
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (signingFile != null) {
            create("store") {
                storeFile = file(signingFile)
                storePassword = System.getenv("POSTERRAMA_TV_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("POSTERRAMA_TV_KEY_ALIAS")
                keyPassword = System.getenv("POSTERRAMA_TV_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("store")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = true
        warningsAsErrors = false
    }
}

dependencies {
    // Only for running a line of script before the page starts (WebViewCompat)
    implementation("androidx.webkit:webkit:1.14.0")

    testImplementation("junit:junit:4.13.2")
    // Android itself has this one; the tests on a computer do not
    testImplementation("org.json:json:20250517")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
