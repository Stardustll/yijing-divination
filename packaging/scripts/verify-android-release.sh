#!/usr/bin/env bash
# Verify the distributed APK itself, not the build variant or filename.
set -euo pipefail
apk=${1:?Usage: verify-android-release.sh APK}
: "${ANDROID_HOME:?Missing Android SDK}" "${EXPECTED_CERT_SHA256:?Missing trusted release certificate fingerprint}"
: "${RELEASE_VERSION:?Missing release version}" "${VERSION_CODE:?Missing release version code}"
sdk_tools="$ANDROID_HOME/build-tools/34.0.0"
signer="$sdk_tools/apksigner"
aapt="$sdk_tools/aapt"
if [[ -f "$signer.bat" ]]; then signer="$signer.bat"; aapt="$aapt.exe"; fi
expected=${EXPECTED_CERT_SHA256//:/}
expected=${expected,,}
[[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo 'Invalid expected certificate SHA-256' >&2; exit 1; }
report=$("$signer" verify --print-certs "$apk")
actual=$(printf '%s\n' "$report" | sed -nE 's/^Signer #[0-9]+ certificate SHA-256 digest: ([0-9a-fA-F]+)\r?$/\1/p')
[[ ${actual,,} == "$expected" ]] || { echo 'Unexpected signing certificate or signer count' >&2; exit 1; }
metadata=$("$aapt" dump badging "$apk")
prefix="package: name='com.yijing.divination' versionCode='$VERSION_CODE' versionName='$RELEASE_VERSION'"
[[ $metadata == "$prefix "* ]] || { echo 'Unexpected Android package ID or version' >&2; exit 1; }
if grep -q '^application-debuggable' <<< "$metadata"; then echo 'Debuggable APK rejected' >&2; exit 1; fi
printf 'Verified Android release: %s (%s), signing certificate SHA-256: %s\n' "$RELEASE_VERSION" "$VERSION_CODE" "$actual"
