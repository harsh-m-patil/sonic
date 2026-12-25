#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
mkdir -p build
ROOT=$PWD
TOOLS=${TOOLS:-$ROOT/build/tools}
ANDROID_JAR=${ANDROID_JAR:-$ROOT/build/android.jar}
APP=$ROOT/android
OUT=$ROOT/Sonic.apk
VERSION=0.5.0
CODE=5
MANIFEST=$APP/AndroidManifest.xml
ASSETS=()
NATIVE=()
STAGE=$(mktemp -d "$ROOT/build/apk.XXXXXX")
trap 'rm -rf -- "$STAGE"' EXIT
cd "$STAGE"
mkdir classes
case ${1:-termux} in
  standalone)
    OUT=$ROOT/sonic-alpha.apk
    VERSION=0.5.1-alpha
    CODE=6
    MANIFEST=$APP/standalone/AndroidManifest.xml
    node "$ROOT/tools/runtime/package.cjs"
    cp runtime/packages.txt "$ROOT/build/standalone-packages.txt"
    ASSETS=(-A bundle)
    NATIVE=(lib/arm64-v8a/*.so)
    ;;
  termux) ;;
  *) echo 'Usage: bash build.sh [termux|standalone]' >&2; exit 2;;
esac
for script in "$APP"/assets/*.js "$APP"/assets/vendor/*.js; do node --check "$script"; done
for script in "$APP"/assets/*.cjs; do node --check "$script"; done
"$TOOLS/bin/aapt" package -f -M "$MANIFEST" --custom-package dev.pipocket.app -S "$APP/res" -A "$APP/assets" "${ASSETS[@]}" -I "$ANDROID_JAR" --min-sdk-version 26 --target-sdk-version 35 --version-code "$CODE" --version-name "$VERSION" -J classes -m -F unsigned.apk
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
"$TOOLS/bin/aapt" add unsigned.apk classes.dex "${NATIVE[@]}"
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
