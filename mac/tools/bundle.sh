#!/bin/sh
# Builds PhotoMini.app into mac/dist. Usage: tools/bundle.sh [test|public]. The public one also gets its downloads.
# A test build has its own name, identifier and saved data, so it lives next to the public app.
set -eu
cd "$(dirname "$0")/.."
kind="${1:-test}"
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../package.json)"
if [ "$kind" = public ]; then name="PhotoMini"; id="com.nrvllabs.photomini"; rank=Owner; else name="PhotoMini Native"; id="com.nrvllabs.photomini.native"; rank=Alternate; fi
[ -d Models/strip.mlmodelc ] || { echo "Models are missing. Run tools/models.sh first."; exit 1; }

archs=""; [ "$kind" = public ] && archs="--arch arm64 --arch x86_64"
swift build -c release $archs --product PhotoMini
bin="$(swift build -c release $archs --show-bin-path)"
app="dist/$name.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin/PhotoMini" "$app/Contents/MacOS/PhotoMini"
strip -x "$app/Contents/MacOS/PhotoMini"
cp -R Models/*.mlmodelc "$app/Contents/Resources/"
cp ../src/luts.json ../src/luts.bin ../build/icon.svg ../build/icon.icns ../LICENSE ../THIRD_PARTY.md "$app/Contents/Resources/"
cp ../node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2 "$app/Contents/Resources/archivo.woff2"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>$name</string>
<key>CFBundleDisplayName</key><string>$name</string>
<key>CFBundleIdentifier</key><string>$id</string>
<key>CFBundleExecutable</key><string>PhotoMini</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.photography</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSHumanReadableCopyright</key><string>An NRVL Product. Created by NRVL at NRVL Labs.</string>
<key>CFBundleDocumentTypes</key><array>
<dict><key>CFBundleTypeName</key><string>PhotoMini project</string><key>CFBundleTypeRole</key><string>Editor</string><key>LSHandlerRank</key><string>$rank</string><key>LSItemContentTypes</key><array><string>com.nrvllabs.photomini.project</string></array></dict>
<dict><key>CFBundleTypeName</key><string>Picture</string><key>CFBundleTypeRole</key><string>Editor</string><key>LSHandlerRank</key><string>Alternate</string><key>LSItemContentTypes</key><array><string>public.image</string></array></dict>
</array>
<key>UTExportedTypeDeclarations</key><array>
<dict><key>UTTypeIdentifier</key><string>com.nrvllabs.photomini.project</string><key>UTTypeDescription</key><string>PhotoMini project</string><key>UTTypeConformsTo</key><array><string>public.data</string></array><key>UTTypeTagSpecification</key><dict><key>public.filename-extension</key><array><string>photomini</string></array></dict></dict>
</array>
</dict></plist>
PLIST
plutil -lint -s "$app/Contents/Info.plist"
xattr -cr "$app"
codesign --force --sign - "$app"
# Nothing about the computer that built the app may be inside it.
if strings -a "$app/Contents/MacOS/PhotoMini" | grep -q "/Users/"; then echo "The app contains a home folder path."; exit 1; fi
du -sh "$app"
[ "$kind" = public ] || exit 0

cd dist
file="PhotoMini-$version-mac"
rm -rf "$file".* latest-mac.yml disk
ditto -c -k --norsrc --keepParent PhotoMini.app "$file.zip"
mkdir disk && cp -R PhotoMini.app disk/ && ln -s /Applications disk/Applications
hdiutil create -quiet -volname "PhotoMini $version" -srcfolder disk -format ULFO "$file.dmg"
rm -rf disk
sum() { openssl dgst -sha512 -binary "$1" | base64 | tr -d '\n'; }
# Version 0.1.6 and older read this file too. 24 is the system core of macOS 15, so older Macs are not offered the update.
cat > latest-mac.yml <<YML
version: $version
files:
  - url: $file.zip
    sha512: $(sum "$file.zip")
    size: $(stat -f %z "$file.zip")
  - url: $file.dmg
    sha512: $(sum "$file.dmg")
    size: $(stat -f %z "$file.dmg")
path: $file.zip
sha512: $(sum "$file.zip")
minimumSystemVersion: 24.0.0
releaseDate: '$(date -u +%Y-%m-%dT%H:%M:%S.000Z)'
YML
ls -l "$file".*
