#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
mkdir -p build
ROOT=$PWD
TOOLS=${TOOLS:-$ROOT/build/tools}
ANDROID_JAR=${ANDROID_JAR:-$ROOT/build/android.jar}
APP=$ROOT/android
OUT=$ROOT/Sonic.apk
VERSION=0.10.0
CODE=17
MANIFEST=$APP/AndroidManifest.xml
STAGE=$(mktemp -d "$ROOT/build/apk.XXXXXX")
trap 'rm -rf -- "$STAGE"' EXIT
cd "$STAGE"
mkdir classes
# Pinned JS for the embedded runtime (Pi only). Keep in sync with package-lock.json.
bash "$ROOT/tools/runtime/npm-ci.sh"
bash "$ROOT/tools/runtime/cached-package.sh" "$TOOLS/bin/aapt"
# Speech recognition for the microphone button.
bash "$ROOT/tools/speech/build.sh" "$PWD/speech"
mkdir -p lib/arm64-v8a
cp speech/libsonicspeech.so lib/arm64-v8a/
cp speech/tinyasr-LICENSE.txt bundle/
# The runtime is TypeScript in android/runtime. The app runs it from the APK as one
# file: see assets/runtime-loader.cjs.
bun install --cwd "$APP/runtime" --frozen-lockfile --ignore-scripts
node "$APP/runtime/node_modules/typescript/bin/tsc" -p "$APP/runtime"
node "$APP/runtime/build.mjs" "$PWD/bundle/runtime.cjs"
node --check bundle/runtime.cjs
cp "$APP/runtime/node_modules/effect/LICENSE" bundle/effect-LICENSE.txt
node "$APP/runtime/node_modules/typescript/bin/tsc" -p "$APP/web"
# Pinned WebView libraries (Marked, Highlight.js, Mermaid), generated into build/web-assets.
bun install --cwd "$ROOT/tools/markdown" --frozen-lockfile --ignore-scripts
node "$ROOT/tools/markdown/vendor.cjs"
# The page's scripts are TypeScript in android/web.
node "$APP/web/build.mjs"
for script in "$ROOT"/build/web-assets/*.js "$ROOT"/build/web-assets/vendor/*.js; do node --check "$script"; done
for script in "$APP"/assets/*.cjs; do node --check "$script"; done
"$TOOLS/bin/aapt" package -f -M "$MANIFEST" --custom-package dev.pipocket.app -S "$APP/res" -A "$APP/assets" -A "$ROOT/build/web-assets" -A bundle -I "$ANDROID_JAR" --min-sdk-version 26 --target-sdk-version 35 --version-code "$CODE" --version-name "$VERSION" -J classes -m -F unsigned.apk
javac --release 17 -cp "$ANDROID_JAR" -d classes classes/dev/pipocket/app/R.java "$APP"/src/*.java
D8_JAR="${TOOLS}/share/java/d8.jar"
if [ ! -f "$D8_JAR" ] && [ -f "${PREFIX:-}/share/java/d8.jar" ]; then
  D8_JAR="${PREFIX}/share/java/d8.jar"
fi
if command -v d8 >/dev/null 2>&1; then
  d8 --min-api 26 --lib "$ANDROID_JAR" --output . classes/dev/pipocket/app/*.class
elif [ -f "$D8_JAR" ]; then
  java -cp "$D8_JAR" com.android.tools.r8.D8 --min-api 26 --lib "$ANDROID_JAR" --output . classes/dev/pipocket/app/*.class
else
  echo "Install d8 (Termux: pkg install d8) or place d8.jar at $TOOLS/share/java/d8.jar" >&2
  exit 1
fi
"$TOOLS/bin/aapt" add unsigned.apk classes.dex lib/arm64-v8a/libsonicspeech.so
node "$ROOT/tools/runtime/zip-merge.cjs" unsigned.apk libs.zip
"$TOOLS/bin/zipalign" -f 4 unsigned.apk aligned.apk
KEYSTORE=$ROOT/build/pocket.jks
if [ ! -e "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -alias pocket -keyalg RSA -keysize 3072 -validity 9000 -storepass android -keypass android -dname 'CN=Sonic Local Debug'
fi
APKSIGNER_JAR="${TOOLS}/share/java/apksigner.jar"
if [ ! -f "$APKSIGNER_JAR" ] && [ -f "${PREFIX:-}/share/java/apksigner.jar" ]; then
  APKSIGNER_JAR="${PREFIX}/share/java/apksigner.jar"
fi
sign_apk() {
  if command -v apksigner >/dev/null 2>&1; then
    apksigner "$@"
  else
    java -jar "$APKSIGNER_JAR" "$@"
  fi
}
sign_apk sign --ks "$KEYSTORE" --ks-pass pass:android --out signed.apk aligned.apk
sign_apk verify --verbose signed.apk
mv signed.apk "$OUT"
if [ -f signed.apk.idsig ]; then mv signed.apk.idsig "$OUT.idsig"; fi
ls -lh "$OUT"