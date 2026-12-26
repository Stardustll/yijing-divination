#!/usr/bin/env bash
# Verify the distributed Capacitor 7 Android release APK signature, metadata, and web bundle.
set -euo pipefail
apk=${1:?Usage: verify-android-release.sh APK}
: "${ANDROID_HOME:?Missing Android SDK}" "${EXPECTED_CERT_SHA256:?Missing trusted release certificate fingerprint}"
: "${RELEASE_VERSION:?Missing release version}" "${VERSION_CODE:?Missing release version code}"
sdk_tools=""
if [[ -d "$ANDROID_HOME/build-tools" ]]; then
  for ver in 35.0.1 35.0.0 34.0.0; do
    cand="$ANDROID_HOME/build-tools/$ver"
    if [[ ( -x "$cand/apksigner" || -f "$cand/apksigner.bat" ) && ( -x "$cand/aapt" || -f "$cand/aapt.exe" ) ]]; then
      sdk_tools="$cand"
      break
    fi
  done
  if [[ -z "$sdk_tools" ]]; then
    versions=$(ls -1 "$ANDROID_HOME/build-tools" | { sort -Vr 2>/dev/null || sort -r; })
    while IFS= read -r ver; do
      [[ -n "$ver" ]] || continue
      cand="$ANDROID_HOME/build-tools/$ver"
      if [[ ( -x "$cand/apksigner" || -f "$cand/apksigner.bat" ) && ( -x "$cand/aapt" || -f "$cand/aapt.exe" ) ]]; then
        sdk_tools="$cand"
        break
      fi
    done <<< "$versions"
  fi
fi
[[ -n "$sdk_tools" ]] || { echo "Missing Android build-tools (apksigner + aapt) under $ANDROID_HOME/build-tools" >&2; exit 1; }
signer="$sdk_tools/apksigner"
aapt="$sdk_tools/aapt"
if [[ ! -x "$signer" && -f "$signer.bat" ]]; then signer="$signer.bat"; fi
if [[ ! -x "$aapt" && -f "$aapt.exe" ]]; then aapt="$aapt.exe"; fi

to_lower_hex() {
  printf '%s' "$1" | tr -d ':\r\n[:space:]' | tr '[:upper:]' '[:lower:]'
}

expected=$(to_lower_hex "$EXPECTED_CERT_SHA256")
[[ $expected =~ ^[0-9a-f]{64}$ ]] || { echo 'Invalid expected certificate SHA-256' >&2; exit 1; }

report=$("$signer" verify --print-certs "$apk")
raw_digests=$(printf '%s\n' "$report" | tr -d '\r' | sed -nE 's/^Signer([^:]*) certificate SHA-256 digest:[[:space:]]*([0-9a-fA-F:]+)[[:space:]]*$/\2/p')
normalized_digests=""
while IFS= read -r line; do
  [[ -n "$line" ]] || continue
  hex=$(to_lower_hex "$line")
  [[ -n "$hex" ]] && normalized_digests+="${hex}"$'\n'
done <<< "$raw_digests"

unique_digests=$(printf '%s' "$normalized_digests" | sed '/^$/d' | sort -u)
digest_count=$(printf '%s\n' "$unique_digests" | sed '/^$/d' | wc -l | tr -d '[:space:]')

if [[ "$digest_count" != "1" || "$unique_digests" != "$expected" ]]; then
  echo "Unexpected signing certificate or signer count (build-tools: $(basename "$sdk_tools"))" >&2
  echo "Expected SHA-256: $expected" >&2
  echo "Actual unique digests ($digest_count): ${unique_digests//$'\n'/ }" >&2
  printf '%s\n' "$report" >&2
  exit 1
fi

metadata=$("$aapt" dump badging "$apk")
prefix="package: name='com.yijing.divination' versionCode='$VERSION_CODE' versionName='$RELEASE_VERSION'"
if [[ $metadata != "$prefix "* ]]; then
  echo "Unexpected Android package ID or version (expected: $prefix)" >&2
  printf '%s\n' "$metadata" | head -n 5 >&2
  exit 1
fi
if grep -q '^application-debuggable' <<< "$metadata"; then echo 'Debuggable APK rejected' >&2; exit 1; fi
if ! unzip -Z1 "$apk" | grep -qx 'assets/public/index.html'; then
  echo 'Missing assets/public/index.html inside APK' >&2
  exit 1
fi
printf 'Verified Android release: %s (%s), build-tools: %s, signing certificate SHA-256: %s\n' "$RELEASE_VERSION" "$VERSION_CODE" "$(basename "$sdk_tools")" "$unique_digests"
