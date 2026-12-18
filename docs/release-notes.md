A security release, from a penetration test and fuzzing of the server and the apps: update soon if your DogEar is reachable from the internet. The biggest fixes: one malformed request could stop the server; someone you shared a notebook with could open your other notes and attachments; and wrong two-step codes are now limited per account. Everything that changed is in the [changelog](https://github.com/au12/DogEar/blob/main/CHANGELOG.md), and the details are in [docs/security.md](https://github.com/au12/DogEar/blob/main/docs/security.md).

- **Server**: pull the new image (below). On Unraid, also add `--restart=unless-stopped` to the container's **Extra Parameters** so it comes back by itself if it ever stops; the template has it for new installs.
- **Mac** (macOS 15 or newer, Apple silicon and Intel): **Check for Updates…** in the DogEar menu, or `DogEar-1.5.1-mac.zip` below.
- **Android**: `DogEar-1.5.1.apk` below; install it over the one you have. It now uses plain http only for home-network addresses: a server on the internet needs https.
- **iPhone and iPad** (iOS 18 or newer): from TestFlight if you've been invited, or `DogEar-1.5.1.ipa` below, which is unsigned: install it with [AltStore](https://altstore.io) or [Sideloadly](https://sideloadly.io).

```
docker pull ghcr.io/au12/dogear:1.5.1
```
