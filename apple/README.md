# DogEar for iPhone, iPad and Mac

Native apps for iOS 18 and macOS 15 (and newer), from one SwiftUI codebase. They do what the web app does: notebooks inside notebooks, the rich-text and Markdown editors, reading mode, live editing with cursors, dog-ears, tags, search, links between notes and the notes that link back, pictures and files, version history, sharing, the trash, your account and two-step sign-in, and people and security for admins. Everything is kept on the device and synced both ways, so it all works offline.

On a Mac it's a proper Mac app: a sidebar, the note list and the note side by side, a formatting toolbar, menus with keyboard shortcuts (⌘N new note, ⇧⌘N new notebook, ⌥⌘F search, ⌘R sync, ⌘D dog-ear, ⌘B, ⌘I, ⌘K and the rest under Format), and Settings in its own window. On an iPhone it's one column at a time with a formatting bar above the keyboard, a New note quick action on the Home Screen icon, and swipe actions in lists. An iPad gets all three columns.

## Installing

Each [release](https://github.com/au12/DogEar/releases/latest) has `DogEar-<version>.ipa` (iPhone and iPad) and `DogEar-<version>-mac.zip` (Mac, Apple silicon and Intel).

**iPhone and iPad.** Releases go to TestFlight (see [Signing](#signing)): once you're invited, install the TestFlight app, accept the invite, and install DogEar from there. The `.ipa` attached to releases is unsigned, for everyone else: install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io), which sign it with your own Apple ID (with a free Apple ID it has to be refreshed every 7 days; AltStore does it for you over Wi-Fi). Then sign in with your server's address, the one you use in the browser.

**Mac.** Unzip it and drag DogEar to Applications. It's signed with a Developer ID and notarized by Apple, so it opens like any other app.

**Updating the Mac app.** Choose **Check for Updates…** in the DogEar menu. If a newer release is out, DogEar downloads it, quits, swaps it in and opens again by itself (it asks for a password only if it's in a folder you can't change without one). It needs to run from your Applications folder, or any folder of your own, rather than straight from Downloads, where macOS runs apps from a read-only copy. What happened is logged in `~/Library/Logs/DogEar/update.log`. (1.4.1 and earlier have no updater, and 1.4.2 won't take 1.5.0 because the app's ID changed: install 1.5.0 by hand once.)

The address can be `https://notes.example.com`, or `http://192.168.1.10:3643` at home; the first time you use an address on your home network, iOS and macOS ask to let DogEar find devices on your local network. If your server requires two-step sign-in, the app walks you through setting it up.

## Creating notes from elsewhere

`dogear://new?title=Shopping&text=Milk` starts a new note (both parameters are optional), so a Shortcut can make one with **Open URL**. On an iPhone, press and hold the app icon for **New note**.

## Building

You need Xcode 26 or newer, Node 22 and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```sh
npm ci && npm run build:apple   # in the repository's top folder: the note editor page
cd apple
brew install xcodegen
xcodegen generate
open DogEar.xcodeproj
```

Pick the **DogEar-iOS** or **DogEar-macOS** scheme. To run on your own iPhone, choose your team under Signing & Capabilities (a free Apple ID works for your own devices).

What's where:

- `DogEarKit/` is the data layer, in plain Foundation (it builds and tests on Linux too): the server's API, the copy of everything on the device (SQLite), the outbox that sends changes in order, and syncing, the same way as the web and Android apps.
- `App/` is the SwiftUI app for both platforms. The note editor is the same page the Android app uses (`mobile/editor`), in a WKWebView; the app serves it from the bundle, shows pictures from the device's own copy (every picture and file is downloaded with the notes, see `FileStore` in DogEarKit), and runs the live-editing connection itself.
- `UITests/` signs in to a real server, reads and writes notes, checks that the server got them, and takes the screenshots.

## Tests

```sh
cd apple/DogEarKit
swift test                                               # unit tests
DOGEAR_TEST_SERVER=http://localhost:3643 swift test      # also against a server
```

The server tests sign in as `alex` with the password `correct-horse-battery` (start a server with `DOGEAR_ADMIN_USER=alex DOGEAR_ADMIN_PASSWORD=correct-horse-battery`), and the UI tests expect the demo notes from `scripts/demo-notes.sh`. CI runs them on a Mac and an iPhone simulator for pushes that touch the apps, and on an iPad simulator too for each release; a release doesn't wait for them. A push whose commits are all headed "Mac: …" tests only the Mac app, and one headed "iPhone: …", "iPad: …" or "iOS: …" only the iPhone app (the code is shared, so each release tests both). Put "[full ci]" in a commit message to run everything. The screenshots, updated with each release, are on the [`screenshots-apple`](https://github.com/au12/DogEar/tree/screenshots-apple) branch.

## Signing

With a paid Apple Developer account, CI can sign the apps: the Mac app with Developer ID and notarized by Apple (it then opens without the warning), and the iPhone and iPad app uploaded to TestFlight with each release, for installing on your own devices from the TestFlight app. Everything uses one App Store Connect API key.

1. In [App Store Connect](https://appstoreconnect.apple.com/access/integrations/api), under Users and Access, Integrations, App Store Connect API, create a team key with the **Admin** role and download it (`AuthKey_XXXXXXXXXX.p8`; you can only download it once). Note its Key ID and the Issuer ID above the list.
2. For TestFlight, create the app once in App Store Connect (Apps, +, New App) with the bundle ID `com.au12.dogear`, and register at least one iPhone or iPad with the team at [developer.apple.com, Devices](https://developer.apple.com/account/resources/devices/list) (Xcode's automatic signing won't sign anything until the team has a device; Finder shows a connected iPhone's UDID when you click the line under its name). Apple has no command for either step.
3. Give the key and your Team ID (Membership details at [developer.apple.com/account](https://developer.apple.com/account)) to GitHub:

```sh
gh secret set APPLE_TEAM_ID --repo au12/DogEar --body "ABCDE12345"
gh secret set APPLE_API_KEY_ID --repo au12/DogEar --body "XXXXXXXXXX"
gh secret set APPLE_API_ISSUER_ID --repo au12/DogEar --body "00000000-0000-0000-0000-000000000000"
base64 -i AuthKey_XXXXXXXXXX.p8 | gh secret set APPLE_API_KEY_P8 --repo au12/DogEar
```

4. For the Mac, export your Developer ID Application and Developer ID Installer certificates from Keychain Access as `.p12` files (the same ones the other au12 Mac apps use) and add them as `DEVELOPER_ID_APP_P12`, `DEVELOPER_ID_INSTALLER_P12` (base64) and `DEVELOPER_ID_P12_PASSWORD`.

The next release builds a signed, notarized Mac app and uploads the iPhone and iPad app to TestFlight. If the TestFlight upload fails, the release still goes out, with a warning; once it's fixed, start the workflow by hand (Actions, Build and publish, Run workflow) to upload the current version. The `.ipa` attached to releases stays unsigned, for sideloading. To go back to unsigned builds, delete the secrets (`gh secret delete APPLE_TEAM_ID --repo au12/DogEar`).

Signing is done by `scripts/release-builds.sh` (the Mac app with `scripts/apple-sign.sh`, the same script as the other au12 Mac apps), which you can also run on your own Mac with the same variables set.

## Not yet

- A share extension (sharing text or a page from another app into DogEar) needs an App Group, which needs a signed app. It comes with signing; until then, use a Shortcut with the `dogear://new` link.
