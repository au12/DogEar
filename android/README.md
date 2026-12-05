# DogEar for Android

A native Android app for a DogEar server: Kotlin and Jetpack Compose for the app, and for the
note itself the same rich-text editor as the web app, running in a WebView from files inside
the APK (nothing is loaded from the internet). Android 8.0 or newer.

What it does:

- Keeps a copy of every note you can see on the phone, so notes open and can be written in with
  no connection. Changes go to the server when you're back, merged with whatever changed there
  meanwhile, the same way the installed web app does it.
- Writes notes the way a word processor does: bold, headings, checklists, lists, quotes, links,
  tables, pictures and formulas from a bar above the keyboard. The note is saved as Markdown.
- Live editing with anyone else in the same note, with their cursor.
- Notebooks inside notebooks, dog-ears, search (on the server, or on the phone when offline),
  the trash, sharing text from other apps into a new note, and a "New note" shortcut on the
  launcher icon.

## Building it

The note editor is built by the web app's tooling into `app/src/main/assets/editor`, so build
that first, from the top of the repository:

```sh
npm ci --ignore-scripts
npm run build:mobile
cd android
./gradlew assembleRelease        # app/build/outputs/apk/release/app-release.apk
./gradlew testDebugUnitTest      # unit tests
```

You need JDK 17 or newer and the Android SDK (platform 36). `./gradlew assembleDebug` builds a
debug version. With the editor's dev server (`npm run dev:mobile`) you can work on the editor in
a desktop browser at `http://localhost:5174/?u=alex&p=…&note=<id>`.

`app/src/androidTest` has a test that runs on a phone or emulator against a real server: it
signs in, opens and writes notes, checks the server got them, and saves screenshots. CI runs it
on an emulator, followed by a few thousand random taps (`adb shell monkey`); see
`.github/workflows/docker.yml`.

## Signing

Android only installs an update over an app signed with the same key, so releases need one key
that stays the same forever. CI signs the APK with the key in these four repository secrets
(**Settings → Secrets and variables → Actions → New repository secret**):

| Secret | What goes in it |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | The keystore file, base64-encoded |
| `ANDROID_KEYSTORE_PASSWORD` | The keystore's password |
| `ANDROID_KEY_ALIAS` | The key's alias (`dogear` below) |
| `ANDROID_KEY_PASSWORD` | The key's password (the same as the keystore's below) |

To make the key, once (any machine with Java; keep the file and the password somewhere safe,
because losing them means everyone has to uninstall and reinstall the app):

```sh
keytool -genkeypair -v -keystore dogear-release.jks -alias dogear \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=DogEar"
base64 -w0 dogear-release.jks     # on macOS: base64 -i dogear-release.jks
```

Paste the base64 output into `ANDROID_KEYSTORE_BASE64`, and the password you chose into both
password secrets. Locally, the same four values can go in environment variables
(`DOGEAR_KEYSTORE` with the path to the file, `DOGEAR_KEYSTORE_PASSWORD`, `DOGEAR_KEY_ALIAS`,
`DOGEAR_KEY_PASSWORD`) or in `android/keystore.properties` (`storeFile`, `storePassword`,
`keyAlias`, `keyPassword`), which git ignores.

Without the secrets, CI signs with `app/debug.keystore`, a development key that is in this
repository on purpose (password `android`) so that development builds can update each other.
Because it's public, an APK signed with it proves nothing about who built it, and anyone could
make an "update" Android would accept. Fine for trying the app; set up the real key for keeps.
When you switch from the development key to your own, Android sees a different app: sync, then
uninstall the old one and install the new one (your notes are on the server; only the sign-in
and offline copy go).
