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
"$TOOLS/bin/aapt" package -f -M "$APP/AndroidManifest.xml" -S "$APP/res" -A "$APP/assets" -I "$ANDROID_JAR" --min-sdk-version 26 --target-sdk-version 35 --version-code 3 --version-name 0.3.0 -J classes -m -F unsigned.apk
javac --release 17 -cp "$ANDROID_JAR" -d classes classes/dev/pipocket/app/R.java "$APP"/src/*.java
java -cp "$TOOLS/share/java/d8.jar" com.android.tools.r8.D8 --min-api 26 --lib "$ANDROID_JAR" --output . classes/dev/pipocket/app/*.class
"$TOOLS/bin/aapt" add unsigned.apk classes.dex
"$TOOLS/bin/zipalign" -f 4 unsigned.apk aligned.apk
if [ ! -e pocket.jks ]; then
  keytool -genkeypair -keystore pocket.jks -alias pocket -keyalg RSA -keysize 3072 -validity 9000 -storepass android -keypass android -dname 'CN=Sonic Local Debug'
fi
java -jar "$TOOLS/share/java/apksigner.jar" sign --ks pocket.jks --ks-pass pass:android --out "$OUT" aligned.apk
java -jar "$TOOLS/share/java/apksigner.jar" verify --verbose "$OUT"
ls -lh "$OUT"
