#!/usr/bin/env bash
# Runs package.cjs and compresses its native libraries only when their inputs
# change. Run from the APK staging directory: fills bundle/ and writes libs.zip.
#   cached-package.sh AAPT
set -eu
aapt=$1
tools=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$tools/../.." && pwd)
stage=$PWD
# Everything package.cjs copies comes from these. Any Termux package change counts.
key=$({
  node -v
  dpkg-query -W
  cat "$tools/package.cjs" "$tools/cached-package.sh" "$tools/package-lock.json" \
    "$tools/node_modules/.package-lock.json" "$PREFIX/lib/node_modules/npm/package.json" "$PREFIX/etc/tls/cert.pem"
} | sha256sum | cut -c1-16)
cache=$root/build/cache/native-$key
if [ ! -d "$cache" ]; then
  mkdir -p "$root/build/cache"
  work=$(mktemp -d "$root/build/cache/work.XXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  (
    cd "$work"
    node "$tools/package.cjs"
    "$aapt" add libs.zip lib/arm64-v8a/*.so >/dev/null
    mv bundle/runtime.zip bundle/runtime.id .
    mv runtime/packages.txt .
    rm -rf -- bundle runtime lib
  )
  rm -rf -- "$root"/build/cache/native-*
  mv "$work" "$cache"
  trap - EXIT
else
  echo 'Reusing the packaged runtime and native libraries.'
fi
mkdir -p "$stage/bundle"
cp "$cache/runtime.zip" "$cache/runtime.id" "$stage/bundle/"
cp "$cache/libs.zip" "$stage/libs.zip"
cp "$cache/packages.txt" "$root/build/bundled-packages.txt"
