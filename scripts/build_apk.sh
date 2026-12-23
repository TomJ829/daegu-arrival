#!/bin/sh
# 안드로이드 설치 파일을 만들어 web/daegu-arrival.apk로 둔다. ANDROID_HOME, JAVA_HOME이 있어야 한다.
# 사용: sh scripts/build_apk.sh <gradle 실행 파일> <작업 폴더>
# 화면은 웹에서 오므로 주소, 이름, 아이콘을 바꿀 때만 다시 만든다. 그때는 android/app/build.gradle의 versionCode를 올린다.
set -e
root=$(cd "$(dirname "$0")/.." && pwd); work=$2
export $(cat "$root/android/signing/key.env")
export APK_KEY_FILE="$(cygpath -m "$root" 2>/dev/null || echo "$root")/android/signing/app.p12"
rm -rf "$work/src"; mkdir -p "$work/src"
cp -r "$root/android/app" "$root/android/settings.gradle" "$root/android/gradle.properties" "$work/src/"
"$1" -p "$work/src" --no-daemon -q assembleRelease
cp "$work/src/app/build/outputs/apk/release/app-release.apk" "$root/web/daegu-arrival.apk"
