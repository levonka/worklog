#!/bin/zsh
# builds Worklog.app from launcher/ into ~/Applications; --update: only when an app of this clone is there
set -eu

ROOT=${0:A:h:h}
APP_DIR=${WORKLOG_APP_DIR:-$HOME/Applications}
APP=$APP_DIR/Worklog.app
SWIFTC=${WORKLOG_SWIFTC:-swiftc}
BUNDLE_ID=local.worklog.app
DESKTOP_APPLET=$HOME/Desktop/Worklog.app
DESKTOP_LINK=$HOME/Desktop/Worklog

update=false
[[ ${1:-} == --update ]] && update=true

plist_value() {
  plutil -extract "$2" raw -o - "$1/Contents/Info.plist" 2>/dev/null || true
}

# server/app-bundle.ts computes the same for doctor
source_hash() {
  local LC_ALL=C
  {
    print -r -- $ROOT
    for file in $ROOT/launcher/*(.on); do
      print -r -- ${file:t}
      cat $file
    done
  } | shasum -a 256 | cut -d' ' -f1
}

# the applet of earlier versions: it runs some clone's scripts/start.sh
remove_desktop_applet() {
  if [[ -d $DESKTOP_APPLET ]] && osadecompile "$DESKTOP_APPLET/Contents/Resources/Scripts/main.scpt" 2>/dev/null | grep -q '/scripts/start\.sh"$'; then
    rm -rf "$DESKTOP_APPLET"
    print "Убрано: $DESKTOP_APPLET"
  fi
}

# what the old launcher was: an icon on the Desktop; an update does not bring back a link the user removed
link_on_desktop() {
  if $update || [[ ! -d $HOME/Desktop || -e $DESKTOP_LINK || -L $DESKTOP_LINK ]]; then return; fi
  ln -s $APP $DESKTOP_LINK
  print "Ссылка на рабочем столе: $DESKTOP_LINK"
}

ours=false
if [[ -e $APP || -L $APP ]]; then
  if [[ $(plist_value $APP CFBundleIdentifier) != $BUNDLE_ID ]]; then
    print -u2 "$APP уже есть и это не Worklog: не трогаю. Убери или переименуй его и запусти снова"
    exit 1
  fi
  [[ $(plist_value $APP WorklogRoot) == $ROOT ]] && ours=true
fi
if $update && ! $ours; then exit 0; fi

hash=$(source_hash)
if $ours && [[ $(plist_value $APP WorklogSourceHash) == $hash ]]; then
  remove_desktop_applet
  link_on_desktop
  print "Worklog.app уже собрано: $APP"
  exit 0
fi

mkdir -p $APP_DIR
work=$(mktemp -d "$APP_DIR/.Worklog-build.XXXXXX")
trap 'rm -rf "$work"' EXIT
next=$work/Worklog.app
mkdir -p $next/Contents/MacOS $next/Contents/Resources

plist=$next/Contents/Info.plist
plutil -create xml1 $plist
for key value in \
  CFBundleIdentifier $BUNDLE_ID \
  CFBundleName Worklog \
  CFBundleDisplayName Worklog \
  CFBundleExecutable Worklog \
  CFBundlePackageType APPL \
  CFBundleIconFile Worklog \
  CFBundleShortVersionString 1.0 \
  CFBundleVersion 1 \
  LSMinimumSystemVersion 14.0 \
  NSAppleEventsUsageDescription 'Worklog открывает вкладку терминала, когда вы поручаете задачу агенту.' \
  WorklogRoot $ROOT \
  WorklogSourceHash $hash; do
  plutil -insert $key -string $value $plist
done
plutil -insert NSHighResolutionCapable -bool YES $plist
plutil -insert NSAppTransportSecurity -dictionary $plist
plutil -insert NSAppTransportSecurity.NSAllowsLocalNetworking -bool YES $plist

$SWIFTC -O $ROOT/launcher/Worklog.swift -o $next/Contents/MacOS/Worklog

iconset=$work/Worklog.iconset
mkdir $iconset
for size in 16 32 128 256 512; do
  sips -z $size $size $ROOT/launcher/icon.png --out $iconset/icon_${size}x${size}.png >/dev/null
  sips -z $((size * 2)) $((size * 2)) $ROOT/launcher/icon.png --out $iconset/icon_${size}x${size}@2x.png >/dev/null
done
iconutil -c icns $iconset -o $next/Contents/Resources/Worklog.icns

codesign -s - --force $next 2>/dev/null

if [[ -e $APP ]]; then mv $APP $work/previous.app; fi
mv $next $APP
remove_desktop_applet
link_on_desktop
print "Собрано $APP"
