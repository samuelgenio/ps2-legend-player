// Top-level build file where you can add configuration options common to all sub-projects/modules.
plugins {
    alias(libs.plugins.android.application) apply false
    // Gradle Play Publisher: envia o .aab para a Play Store (scripts/release.mjs). Só é aplicado no
    // app quando play-service-account.json existe.
    id("com.github.triplet.play") version "4.1.2" apply false
}