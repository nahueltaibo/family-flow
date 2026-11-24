// The server address is baked in at build time: -PfamilyFlowUrl=https://... to change it.
val familyFlowUrl = (findProperty("familyFlowUrl") as String?) ?: "https://family.taibo.ca"
val webIcons = rootDir.resolve("../web/icons")
val generatedRes = layout.buildDirectory.dir("generated/icons/res")

// Signing comes from the environment so no key or password lives in the repo.
val keystorePath: String? = System.getenv("FF_KEYSTORE_FILE")

plugins {
    id("com.android.application")
}

android {
    namespace = "ca.taibo.familyflow"
    compileSdk = 36

    defaultConfig {
        applicationId = "ca.taibo.familyflow"
        minSdk = 26
        targetSdk = 36
        versionCode = ((findProperty("versionCode") as String?) ?: "1").toInt()
        versionName = (findProperty("versionName") as String?) ?: "1.0"
        buildConfigField("String", "FAMILY_FLOW_URL", "\"$familyFlowUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("FF_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("FF_KEY_ALIAS")
                keyPassword = System.getenv("FF_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (keystorePath != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets {
        getByName("main") {
            res.directories.add(generatedRes.get().asFile.path)
        }
    }
}

// The launcher icons are the PWA's own, copied from web/icons so there's one source.
val copyIcons by tasks.registering(Copy::class) {
    into(generatedRes)
    from(webIcons.resolve("icon-192.png")) {
        into("mipmap-xxxhdpi")
        rename { "ic_launcher.png" }
    }
    from(webIcons.resolve("icon-maskable-512.png")) {
        into("drawable-nodpi")
        rename { "ic_launcher_foreground.png" }
    }
}

tasks.named("preBuild") { dependsOn(copyIcons) }
