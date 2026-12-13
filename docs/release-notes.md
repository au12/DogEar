- **Mac** (macOS 15 or newer, Apple silicon and Intel): `DogEar-1.5.0-mac.zip` below. It's now signed and notarized, so it opens without a warning. Install this one by hand (unzip it and move DogEar to Applications, replacing the old one): the app's ID changed, so 1.4.2's **Check for Updates…** won't take it. Your notes on the Mac, your session and your settings carry over, and **Check for Updates…** handles the releases after this one.
- **Android**: `DogEar-1.5.0.apk` below; install it over the one you have.
- **iPhone and iPad** (iOS 18 or newer): from TestFlight if you've been invited, or `DogEar-1.5.0.ipa` below, which is unsigned: install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io). The app's ID changed, so it installs next to an older copy: sign in, then delete the old one.

```
docker pull ghcr.io/au12/dogear:1.5.0
```

See the [changelog](https://github.com/au12/DogEar/blob/main/CHANGELOG.md).
