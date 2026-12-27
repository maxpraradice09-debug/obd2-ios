#!/bin/bash
# Builds out/OBD2CarScanner-<version>.ipa (unsigned: Sideloadly signs it) and a simulator copy with the
# self-test. Needs a Mac with Xcode. web/index.html comes from "python3 build.py --page-only".
set -euo pipefail
cd "$(dirname "$0")"
NAME=OBD2CarScanner
VERSION=$(tr -d '[:space:]' < ../VERSION)
CODE=$(python3 -c "print(sum(int(n)*100**i for i,n in enumerate(reversed('$VERSION'.split('.')))))")
MIN=15.0
rm -rf build out
mkdir -p out

app() {   # $1 sdk, $2 target, $3 folder, $4 platform name
  local dir="$3/$NAME.app"
  mkdir -p "$dir"
  xcrun --sdk "$1" swiftc -sdk "$(xcrun --sdk "$1" --show-sdk-path)" -target "$2" -O -parse-as-library \
    -module-name "$NAME" OBD2/*.swift -o "$dir/$NAME"
  cp OBD2/Info.plist OBD2/bridge.js web/index.html "$dir/"
  xcrun actool OBD2/Assets.xcassets --compile "$dir" --platform "$1" --minimum-deployment-target $MIN \
    --app-icon AppIcon --target-device iphone --output-partial-info-plist "$3/icons.plist" > "$3/actool.log"
  /usr/libexec/PlistBuddy -c "Merge $3/icons.plist" \
    -c "Set :CFBundleShortVersionString $VERSION" -c "Set :CFBundleVersion $CODE" \
    -c "Add :CFBundleSupportedPlatforms array" -c "Add :CFBundleSupportedPlatforms:0 string $4" "$dir/Info.plist"
}

app iphoneos "arm64-apple-ios$MIN" build/device iPhoneOS
app iphonesimulator "$(uname -m)-apple-ios$MIN-simulator" build/sim iPhoneSimulator
cp test/selftest.js "build/sim/$NAME.app/"        # the self-test is only ever in the simulator copy
codesign --force --sign - "build/device/$NAME.app"
codesign --force --sign - "build/sim/$NAME.app"

mkdir -p build/ipa/Payload
cp -R "build/device/$NAME.app" build/ipa/Payload/
(cd build/ipa && zip -qry "../../out/$NAME-$VERSION.ipa" Payload)
ls -l out
