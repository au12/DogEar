The apps now keep everything for offline: every note, every picture and every attached file, opened before or not. **Update the server and the apps**: the apps ask the server which files there are. Everything that changed is in the [changelog](https://github.com/au12/DogEar/blob/main/CHANGELOG.md).

After updating, open the app on Wi-Fi and look at **Settings, Offline**: it says how many of your notes, pictures and files are on the device, and when they all are. The first download can be big if your notes have a lot of files, and it uses whatever connection the device has.

- **Server**: pull the new image (below).
- **Mac** (macOS 15 or newer, Apple silicon and Intel): **Check for Updates…** in the DogEar menu, or `DogEar-1.5.2-mac.zip` below.
- **Android**: `DogEar-1.5.2.apk` below; install it over the one you have.
- **iPhone and iPad** (iOS 18 or newer): from TestFlight if you've been invited, or `DogEar-1.5.2.ipa` below, which is unsigned: install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io).
- **Installed web app**: open it once online after updating the server. Its offline mode didn't work in 1.5.1; now it does.

```
docker pull ghcr.io/au12/dogear:1.5.2
```
