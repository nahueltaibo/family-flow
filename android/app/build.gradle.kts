// The server address is baked in at build time: -PfamilyFlowUrl=https://... to change it.
val familyFlowUrl = (findProperty("familyFlowUrl") as String?) ?: "https://family.taibo.ca"
val webIcons = rootDir.resolve("../web/icons")
val generatedRes = layout.buildDirectory.dir("generated/icons/res")

// Push goes through Firebase Cloud Messaging. Its app config comes from google-services.json,
// read here so the app needs no Google Services plugin. Without the file, push is just off.
val googleServices = rootDir.resolve("app/google-services.json")
@Suppress("UNCHECKED_CAST")
val firebase: Map<String, String> = if (!googleServices.exists()) emptyMap() else {
    val json = groovy.json.JsonSlurper().parse(googleServices) as Map<String, Any>
    val project = json["project_info"] as Map<String, Any>
    val client = (json["client"] as List<Map<String, Any>>).first {
        ((it["client_info"] as Map<String, Any>)["android_client_info"] as Map<String, Any>)["package_name"] == "ca.taibo.familyflow"
    }
    mapOf(
        "PROJECT_ID" to project["project_id"] as String,
        "SENDER_ID" to project["project_number"] as String,
        "APP_ID" to (client["client_info"] as Map<String, Any>)["mobilesdk_app_id"] as String,
        "API_KEY" to ((client["api_key"] as List<Map<String, Any>>).first()["current_key"] as String),
    )
}

// Updates come from the latest release of a public repo that only holds release APKs,
// since the source repo is private. A build from a release tag checks on its own.
val updateRepo = (findProperty("updateRepo") as String?) ?: "nahueltaibo/family-flow-releases"
val releaseTag = (findProperty("releaseTag") as String?).orEmpty()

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
        buildConfigField("String", "UPDATE_FEED", "\"https://api.github.com/repos/$updateRepo/releases/latest\"")
        buildConfigField("boolean", "UPDATE_AUTO", (releaseTag.isNotEmpty()).toString())
        for (key in listOf("PROJECT_ID", "SENDER_ID", "APP_ID", "API_KEY")) {
            buildConfigField("String", "FIREBASE_$key", "\"${firebase[key] ?: ""}\"")
        }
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

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:35.2.0"))
    implementation("com.google.firebase:firebase-messaging")
    // The page talks to the app through a message listener that only Family Flow's own address gets.
    implementation("androidx.webkit:webkit:1.18.0")

    testImplementation("junit:junit:4.13.2")
    // Android's org.json is a stub in local unit tests; this is the real one.
    testImplementation("org.json:json:20250517")
}
