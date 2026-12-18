#!/bin/sh
# Builds the apps that go in a release, into the repository's top folder:
#   DogEar-<version>.ipa      iPhone and iPad, unsigned (AltStore or Sideloadly sign it with your Apple ID)
#   DogEar-<version>-mac.zip  Mac, a universal app
#
# The Mac app: built plain, then signed with the Developer ID certificate that
# `apple-sign.sh setup` put in a keychain (SIGNED=1), and notarized and stapled when it also
# has the App Store Connect API key (NOTARIZE=1). It needs no provisioning profile and no
# registered devices. Without the certificate it's signed to run locally (macOS asks once
# before opening it).
#
# The iPhone and iPad app: when UPLOAD_TESTFLIGHT=true and APPLE_TEAM_ID and the API key
# (APPLE_API_KEY_ID, APPLE_API_ISSUER_ID, APPLE_API_KEY_P8) are set, it's also signed and
# uploaded to TestFlight. Xcode's automatic signing needs at least one device registered with
# the team for that; if the upload fails the release goes ahead without it, with a warning.
# See apple/README.md.
#
# Needs: VERSION, BUILD_NUMBER; run from anywhere after `xcodegen generate`.
set -eu
cd "$(dirname "$0")/.."
top="$(cd .. && pwd)"
tmp="${RUNNER_TEMP:-$(mktemp -d)}"
: "${VERSION:?VERSION is required}"
: "${BUILD_NUMBER:?BUILD_NUMBER is required}"
common="MARKETING_VERSION=$VERSION CURRENT_PROJECT_VERSION=$BUILD_NUMBER"

asc=false
if [ -n "${APPLE_TEAM_ID:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER_ID:-}" ] && [ -n "${APPLE_API_KEY_P8:-}" ]; then
  asc=true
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
  -archivePath "$tmp/DogEar-iOS.xcarchive" CODE_SIGNING_ALLOWED=NO DEVELOPMENT_TEAM="${APPLE_TEAM_ID:-}" $common -quiet
rm -rf "$tmp/ipa" && mkdir -p "$tmp/ipa/Payload"
cp -R "$tmp/DogEar-iOS.xcarchive/Products/Applications/DogEar.app" "$tmp/ipa/Payload/"
(cd "$tmp/ipa" && zip -qry "$top/DogEar-$VERSION.ipa" Payload)

testflight=no
if [ "$asc" = true ] && [ "${UPLOAD_TESTFLIGHT:-false}" = true ]; then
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
  # The unsigned archive above is signed here, at export, with Apple's cloud-managed distribution
  # certificate. Signing the archive itself made a new Apple Development certificate on every fresh
  # runner until Apple's limit ("the maximum number of certificates"). The iPhone app has no
  # entitlements, so nothing is lost by archiving unsigned; one that gains some must archive signed.
  # shellcheck disable=SC2086
  if xcodebuild -exportArchive -archivePath "$tmp/DogEar-iOS.xcarchive" -exportOptionsPlist "$tmp/export-ios.plist" \
       -exportPath "$tmp/export-ios" $auth; then
    testflight=yes
  else
    testflight=failed
    echo "::warning::The iPhone and iPad app didn't go to TestFlight (the error is above; \"no devices\" means the team needs one device registered at developer.apple.com, Devices). The release goes ahead without it. Once it's fixed, start the workflow by hand to upload this version."
  fi
fi

echo "== Mac"
rm -rf "$tmp/mac" && mkdir -p "$tmp/mac"
# shellcheck disable=SC2086
xcodebuild archive -project DogEar.xcodeproj -scheme DogEar-macOS -destination generic/platform=macOS \
  -archivePath "$tmp/DogEar-macOS.xcarchive" CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= $common -quiet
cp -R "$tmp/DogEar-macOS.xcarchive/Products/Applications/DogEar.app" "$tmp/mac/"
notarized=false
if [ "${SIGNED:-0}" = 1 ]; then
  bash scripts/apple-sign.sh app "$tmp/mac/DogEar.app" macOS/DogEar.entitlements
  # Check what was done rather than trusting it: apple-sign.sh quietly does nothing when it
  # can't see the certificate, and a release once went out ad-hoc signed that way.
  codesign -dvv "$tmp/mac/DogEar.app" 2>&1 | grep -q "^Authority=Developer ID Application" \
    || { codesign -dvv "$tmp/mac/DogEar.app" 2>&1 | head -20; echo "::error::The Mac app isn't signed with Developer ID"; exit 1; }
  if [ "${NOTARIZE:-0}" = 1 ]; then
    bash scripts/apple-sign.sh notarize "$tmp/mac/DogEar.app"
    xcrun stapler validate "$tmp/mac/DogEar.app" || { echo "::error::The Mac app has no notarization ticket stapled"; exit 1; }
    spctl --assess --type execute -vv "$tmp/mac/DogEar.app" 2>&1 | tee "$tmp/spctl.txt"
    grep -q "source=Notarized Developer ID" "$tmp/spctl.txt" || { echo "::error::Gatekeeper doesn't see the Mac app as notarized"; exit 1; }
    notarized=true
  fi
fi
codesign --verify --deep --strict "$tmp/mac/DogEar.app"
echo "Mac app architectures: $(lipo -archs "$tmp/mac/DogEar.app/Contents/MacOS/DogEar")"
rm -f "$top/DogEar-$VERSION-mac.zip"
ditto -c -k --sequesterRsrc --keepParent "$tmp/mac/DogEar.app" "$top/DogEar-$VERSION-mac.zip"

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "signed=$notarized" >> "$GITHUB_OUTPUT"
  echo "testflight=$testflight" >> "$GITHUB_OUTPUT"
fi
echo "Mac app notarized: $notarized; TestFlight: $testflight"
ls -la "$top"/DogEar-*
