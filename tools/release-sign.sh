#!/usr/bin/env bash
# Re-signs the built Sonic.apk with the private release key. apksigner asks for its password.
#   build/release/Sonic.apk   public, signed with the release key only
#   BRIDGE                    moves an install signed with build/pocket.jks to the release
#                             key without losing data (Android 9+). Don't publish it.
# Override: NEW_KEY, OLD_KEY, BRIDGE, OUT, LINEAGE, NEW_PASS (apksigner form, e.g. env:NAME).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
NEW_KEY=${NEW_KEY:-$HOME/keys/sonic-release.jks}
OLD_KEY=${OLD_KEY:-$root/build/pocket.jks}
LINEAGE=${LINEAGE:-$HOME/keys/sonic.lineage}
OUT=${OUT:-$root/build/release/Sonic.apk}
BRIDGE=${BRIDGE:-/sdcard/Download/Sonic-bridge.apk}
apk=$root/Sonic.apk
for file in "$apk" "$NEW_KEY" "$OLD_KEY"; do
  [ -f "$file" ] || { echo "Missing $file" >&2; exit 1; }
done
old=(--ks "$OLD_KEY" --ks-pass pass:android)
new=(--ks "$NEW_KEY")
[ -z "${NEW_PASS:-}" ] || new+=(--ks-pass "$NEW_PASS")
mkdir -p "$(dirname "$OUT")"

if [ ! -f "$LINEAGE" ]; then
  echo 'Linking the old key to the new one.'
  apksigner rotate --out "$LINEAGE" --old-signer "${old[@]}" --new-signer "${new[@]}"
fi
echo 'Signing the bridge APK for your phone.'
apksigner sign --v4-signing-enabled false --lineage "$LINEAGE" --rotation-min-sdk-version 28 \
  "${old[@]}" --next-signer "${new[@]}" --out "$BRIDGE" "$apk"
echo 'Signing the public APK.'
apksigner sign --v4-signing-enabled false "${new[@]}" --out "$OUT" "$apk"

for file in "$BRIDGE" "$OUT"; do
  apksigner verify "$file"
  echo "$file"
  apksigner verify --print-certs "$file" | grep 'certificate SHA-256'
done
