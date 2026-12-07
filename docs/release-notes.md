DogEar now has apps for the iPhone, iPad and Mac, and the Android app does everything the web app does.

- **iPhone and iPad** (iOS 18 or newer): `DogEar-1.3.0.ipa` below. It's unsigned for now, so install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io), which sign it with your Apple ID.
- **Mac** (macOS 15 or newer, Apple silicon and Intel): `DogEar-1.3.0-mac.zip` below. Unzip it and move DogEar to Applications. It isn't notarized yet, so the first time, open System Settings, Privacy & Security, and click **Open Anyway**.
- **Android**: `DogEar-1.3.0.apk` below; install it over the one you have. New: version history, the notes that link here, reading mode, the Markdown editor, attachments, notebooks inside notebooks and sharing them, your account and two-step sign-in, and people and security for admins.

Every app keeps your notes on the device, works offline and edits live with everyone else. Signing the Apple apps (Developer ID for the Mac, TestFlight for the iPhone) is a few `gh secret set` commands once there's an Apple Developer account: see [apple/README.md](https://github.com/au12/DogEar/blob/main/apple/README.md).

```
docker pull ghcr.io/au12/dogear:1.3.0
```

See the [changelog](https://github.com/au12/DogEar/blob/main/CHANGELOG.md).
