#!/bin/zsh
# 把 Slate 編成 Mac App：mac/build/Slate.app（不需要 Xcode 專案；用 swiftc 直接編，再用「臨時簽名」簽好）
set -e
cd "${0:A:h}"
OUT=build/Slate.app
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"
swiftc -O -swift-version 5 -target arm64-apple-macos13.0 -o build/Slate-arm64 Slate.swift -framework Cocoa -framework WebKit
swiftc -O -swift-version 5 -target x86_64-apple-macos13.0 -o build/Slate-x86 Slate.swift -framework Cocoa -framework WebKit
lipo -create build/Slate-arm64 build/Slate-x86 -output "$OUT/Contents/MacOS/Slate"
rm build/Slate-arm64 build/Slate-x86
cp Info.plist "$OUT/Contents/"
cp ../index.html bridge.js "$OUT/Contents/Resources/"
[ -f AppIcon.icns ] && cp AppIcon.icns "$OUT/Contents/Resources/"
codesign --force --deep --sign - "$OUT"
echo "OK $OUT"
