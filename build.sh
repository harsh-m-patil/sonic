#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
mkdir -p build
cd build
TOOLS=${TOOLS:-$PWD/tools}
ANDROID_JAR=${ANDROID_JAR:-$PWD/android.jar}
APP=../android
OUT=../Sonic.apk
rm -rf classes && mkdir classes
for script in "$APP"/assets/*.js "$APP"/assets/vendor/*.js; do node --check "$script"; done
node --check "$APP/assets/bridge.cjs"
"$TOOLS/bin/aapt" package -f -M "$APP/AndroidManifest.xml" -S "$APP/res" -A "$APP/assets" -I "$ANDROID_JAR" --min-sdk-version 26 --target-sdk-version 35 --version-code 4 --version-name 0.4.0 -J classes -m -F unsigned.apk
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
"$TOOLS/bin/aapt" add unsigned.apk classes.dex
"$TOOLS/bin/zipalign" -f 4 unsigned.apk aligned.apk
if [ ! -e pocket.jks ]; then
  keytool -genkeypair -keystore pocket.jks -alias pocket -keyalg RSA -keysize 3072 -validity 9000 -storepass android -keypass android -dname 'CN=Sonic Local Debug'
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
sign_apk sign --ks pocket.jks --ks-pass pass:android --out "$OUT" aligned.apk
sign_apk verify --verbose "$OUT"
ls -lh "$OUT"
