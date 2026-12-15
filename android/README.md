# Hermes Mobile for Android

A Trusted Web Activity launcher built on AndroidX Browser, with a timed fallback to a normal browser tab. The installed app opens the signed-in `https://<host>/m/` site in Chrome. It is not a WebView and has no local copy of the app, so Chrome handles the session, media and navigation. Sign-in may briefly show a browser bar. Android 8 or newer; Android 12+ uses the system splash screen.

## Configuration

All deployment-specific values live in gitignored files with committed templates:

| File | Template | Contents |
| --- | --- | --- |
| `android/release.env` | `android/release.env.example` | Application id, gateway host, signing directory, SDK and Gradle paths |
| `android/assetlinks.json` | `android/assetlinks.example.json` | Digital Asset Links statement: application id and signing certificate SHA-256 |
| `deploy/deploy.env` | `deploy/deploy.env.example` | Host and directory used when publishing (shared with the web deploy) |

The Gradle build takes `-PappId`, `-PappHost` and `-Pcode`. Without them it builds `com.example.hermesmobile` for `hermes.example.com`, which is enough for a compile check. The Java package (`com.example.hermesmobile`) is only the code namespace. The installed package is the application id, and the launcher entry is always `<applicationId>.MainActivity` (an activity alias), so it stays the same across updates.

## Toolchain

JDK 21, Gradle 8.11 or newer, Android SDK platform 36 and Build Tools 35.0.0. Point `ANDROID_HOME`, `BUILD_TOOLS` and `GRADLE` in `release.env` at them.

## Signing

Create a PKCS#12 keystore once, and keep it private and backed up. Without it you can't ship updates to installed copies.

```bash
mkdir -p ~/.android-signing/hermes-mobile && cd ~/.android-signing/hermes-mobile
keytool -genkeypair -storetype PKCS12 -keystore release.p12 -alias release -keyalg RSA -keysize 4096 -validity 10000
# Save the keystore password as a single line in a file named "password" (use an editor, not the shell history).
chmod 600 password release.p12
keytool -list -v -keystore release.p12 | grep 'SHA256:'
```

Put that SHA-256 fingerprint and your application id into `android/assetlinks.json`. `deploy/deploy.sh` publishes it at `https://<host>/.well-known/assetlinks.json`, which is what lets Chrome open the app without a URL bar.

## Building and releasing

From the project root:

```bash
bash android/release.sh 2 'Short release notes'             # signed build in android/build/distribution/
bash android/release.sh 2 'Short release notes' --publish   # also deploys, uploads and publishes the feed
```

The version code must be a strictly increasing integer. The script runs the unit tests, signs the APK, checks the signing certificate against `assetlinks.json` and the package name against `APP_ID`, and writes `latest.json` with the APK's SHA-256. With `--publish` it runs `deploy/deploy.sh`, uploads the APK to `<DEPLOY_DIR>/html/android/`, compares the bytes nginx serves, and only then publishes `latest.json`. There's no Play Store and no install permission in the app. Use `bash deploy/deploy.sh` alone for web-only releases, and run `dev/real_smoke.py` before publishing after a gateway update.

## Updates

The web client remembers the launching build (`?apk=<code>`) in session storage. It checks `/m/android/latest.json` at startup, on resume, when coming back online and every five minutes while visible. The browser verifies the download's SHA-256 against the feed, and Android verifies the signing identity at install. Open the downloaded file to approve the update.

## Checks before publishing

- Signed out, `/m/`, `/m/android/latest.json` and the APK must not be behind a forward-auth redirect, and `/.well-known/assetlinks.json` must serve JSON publicly. Keep the exact `Path` rule on the assetlinks router.
- On a physical phone: install, sign-in, no URL bar after returning from sign-in, drawer and back gesture, resuming a chat, streaming, dictation, attachments, read aloud, and installing a second build over the first.

To roll back an installed app, rebuild a known-good commit with a higher version code and the same signing key.
