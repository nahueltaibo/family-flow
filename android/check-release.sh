#!/usr/bin/env bash
# Stops a release whose APK and Play bundle couldn't replace each other on a phone.
# Both must be signed with the one release key, and the bundle must not carry the updater's permission.
# Usage: check-release.sh <certificate SHA-256> <apk> <aab>
set -euo pipefail

want="$(tr -d ':[:space:]' <<< "$1" | tr 'A-F' 'a-f')"
apk="$2"
aab="$3"

fail() {
  echo "::error::$1"
  exit 1
}

apksigner="$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)"
# apksigner names a signer "Signer #1" or "V2 Signer", depending on its version.
apk_certs="$("$apksigner" verify --print-certs "$apk" | sed -nE 's/^.*certificate SHA-256 digest: *([0-9a-f]{64}).*$/\1/p' | sort -u)"
# A bundle is signed like a jar, which apksigner doesn't read.
aab_certs="$(keytool -printcert -jarfile "$aab" | sed -nE 's/^[[:space:]]*SHA256: *([0-9A-F:]+).*$/\1/p' | tr -d ':' | tr 'A-F' 'a-f' | sort -u)"

[ "$apk_certs" = "$want" ] || fail "The APK is signed with ${apk_certs:-no key}, not the release key $want."
[ "$aab_certs" = "$want" ] || fail "The Play bundle is signed with ${aab_certs:-no key}, not the release key $want."

manifest="$(unzip -p "$aab" base/manifest/AndroidManifest.xml | tr -d '\0')"
grep -aq 'android.permission.INTERNET' <<< "$manifest" || fail "Couldn't read the Play bundle's manifest."
if grep -aq 'REQUEST_INSTALL_PACKAGES' <<< "$manifest"; then
  fail "The Play bundle asks to install apps, which Google Play refuses. The updater belongs in src/github."
fi

echo "Both are signed with $want, and the Play bundle has no updater."
