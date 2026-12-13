#!/bin/sh
# Builds the apps that go in a release, into the repository's top folder:
#   DogEar-<version>.ipa      iPhone and iPad, unsigned (AltStore or Sideloadly sign it with your Apple ID)
#   DogEar-<version>-mac.zip  Mac, a universal app
#
# Without signing secrets the Mac app is signed to run locally (macOS asks once before opening
# it). With APPLE_TEAM_ID and an App Store Connect API key (APPLE_API_KEY_ID,
# APPLE_API_ISSUER_ID, APPLE_API_KEY_P8 as base64) the Mac app is signed with Developer ID and
# notarized, and when UPLOAD_TESTFLIGHT=true the iPhone app is also signed and uploaded to
# TestFlight. See apple/README.md.
#
# Needs: VERSION, BUILD_NUMBER; run from anywhere after `xcodegen generate`.
set -eu
cd "$(dirname "$0")/.."
top="$(cd .. && pwd)"
tmp="${RUNNER_TEMP:-$(mktemp -d)}"
: "${VERSION:?VERSION is required}"
: "${BUILD_NUMBER:?BUILD_NUMBER is required}"
common="MARKETING_VERSION=$VERSION CURRENT_PROJECT_VERSION=$BUILD_NUMBER"

signed=false
if [ -n "${APPLE_TEAM_ID:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER_ID:-}" ] && [ -n "${APPLE_API_KEY_P8:-}" ]; then
  signed=true
  key="$tmp/AuthKey_$APPLE_API_KEY_ID.p8"
  # The key base64'd (what the setup steps store) or pasted as-is, as apple-sign.sh accepts.
  if printf '%s' "$APPLE_API_KEY_P8" | grep -q "BEGIN PRIVATE KEY"; then printf '%s\n' "$APPLE_API_KEY_P8" > "$key"
  else printf '%s' "$APPLE_API_KEY_P8" | base64 --decode > "$key"; fi
  grep -q "BEGIN PRIVATE KEY" "$key" || { echo "::error::APPLE_API_KEY_P8 isn't an App Store Connect key"; exit 1; }
  auth="-allowProvisioningUpdates -authenticationKeyPath $key -authenticationKeyID $APPLE_API_KEY_ID -authenticationKeyIssuerID $APPLE_API_ISSUER_ID"
fi

echo "== iPhone and iPad (unsigned)"
# shellcheck disable=SC2086
xcodebuild archive -project DogEar.xcodeproj -scheme DogEar-iOS -destination generic/platform=iOS \
  -archivePath "$tmp/DogEar-iOS.xcarchive" CODE_SIGNING_ALLOWED=NO $common -quiet
rm -rf "$tmp/ipa" && mkdir -p "$tmp/ipa/Payload"
cp -R "$tmp/DogEar-iOS.xcarchive/Products/Applications/DogEar.app" "$tmp/ipa/Payload/"
(cd "$tmp/ipa" && zip -qry "$top/DogEar-$VERSION.ipa" Payload)

if [ "$signed" = true ] && [ "${UPLOAD_TESTFLIGHT:-false}" = true ]; then
  echo "== iPhone and iPad (signed, to TestFlight)"
  cat > "$tmp/export-ios.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST
  # shellcheck disable=SC2086
  xcodebuild archive -project DogEar.xcodeproj -scheme DogEar-iOS -destination generic/platform=iOS \
    -archivePath "$tmp/DogEar-iOS-signed.xcarchive" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic $auth $common -quiet
  # shellcheck disable=SC2086
  xcodebuild -exportArchive -archivePath "$tmp/DogEar-iOS-signed.xcarchive" -exportOptionsPlist "$tmp/export-ios.plist" \
    -exportPath "$tmp/export-ios" $auth
fi

echo "== Mac"
rm -rf "$tmp/mac" && mkdir -p "$tmp/mac"
if [ "$signed" = true ]; then
  cat > "$tmp/export-mac.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>developer-id</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>$APPLE_TEAM_ID</string>
</dict>
</plist>
PLIST
  # shellcheck disable=SC2086
  xcodebuild archive -project DogEar.xcodeproj -scheme DogEar-macOS -destination generic/platform=macOS \
    -archivePath "$tmp/DogEar-macOS.xcarchive" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic $auth $common -quiet
  # shellcheck disable=SC2086
  xcodebuild -exportArchive -archivePath "$tmp/DogEar-macOS.xcarchive" -exportOptionsPlist "$tmp/export-mac.plist" \
    -exportPath "$tmp/mac" $auth
  ditto -c -k --keepParent "$tmp/mac/DogEar.app" "$tmp/notarize.zip"
  xcrun notarytool submit "$tmp/notarize.zip" --key "$key" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER_ID" --wait
  xcrun stapler staple "$tmp/mac/DogEar.app"
  spctl --assess --type execute --verbose "$tmp/mac/DogEar.app"
else
  # shellcheck disable=SC2086
  xcodebuild archive -project DogEar.xcodeproj -scheme DogEar-macOS -destination generic/platform=macOS \
    -archivePath "$tmp/DogEar-macOS.xcarchive" CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= $common -quiet
  cp -R "$tmp/DogEar-macOS.xcarchive/Products/Applications/DogEar.app" "$tmp/mac/"
fi
codesign --verify --deep --strict "$tmp/mac/DogEar.app"
echo "Mac app architectures: $(lipo -archs "$tmp/mac/DogEar.app/Contents/MacOS/DogEar")"
rm -f "$top/DogEar-$VERSION-mac.zip"
ditto -c -k --sequesterRsrc --keepParent "$tmp/mac/DogEar.app" "$top/DogEar-$VERSION-mac.zip"

[ -n "${GITHUB_OUTPUT:-}" ] && echo "signed=$signed" >> "$GITHUB_OUTPUT"
ls -la "$top"/DogEar-*
