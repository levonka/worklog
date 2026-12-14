#!/bin/zsh
# builds Worklog.app from launcher/ into ~/Applications; --update: only when an app of this clone is there
# --program: the program's Worklog.app into --out, with Node and the content inside and no clone path (PROGRAM_USAGE)
# no functions in the build steps: zsh skips the EXIT trap when set -e stops the script inside one
set -eu

ROOT=${0:A:h:h}
APP_DIR=${WORKLOG_APP_DIR:-$HOME/Applications}
APP=$APP_DIR/Worklog.app
SWIFTC=${WORKLOG_SWIFTC:-swiftc}
BUNDLE_ID=local.worklog.app
# its own id: a clone's build never takes the program's place, and its permissions stay its own
PROGRAM_BUNDLE_ID=local.worklog.program
DESKTOP_APPLET=$HOME/Desktop/Worklog.app
DESKTOP_LINK=$HOME/Desktop/Worklog

PROGRAM_USAGE='Использование: build-launcher.sh --program --arch <arm64|x86_64> --node <бинарь node> --content <папка содержимого> --version <версия> --out <папка>'

update=false
program=false
[[ ${1:-} == --update ]] && update=true
[[ ${1:-} == --program ]] && program=true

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

program_fail() {
  print -u2 -r -- "$1"
  print -u2 -r -- $PROGRAM_USAGE
  exit 1
}

# sets arch, node, content, version, out
read_program_args() {
  local -A opts
  shift
  while (( $# )); do
    case $1 in
      --arch | --node | --content | --version | --out)
        (( $# >= 2 )) && [[ -n $2 ]] || program_fail "Нет значения у $1"
        opts[${1#--}]=$2
        shift 2
        ;;
      *) program_fail "Неизвестный аргумент: $1" ;;
    esac
  done
  local name
  for name in arch node content version out; do
    [[ -n ${opts[$name]:-} ]] || program_fail "Не хватает --$name"
  done
  arch=$opts[arch] node=$opts[node] content=${opts[content]:a} version=$opts[version] out=${opts[out]:a}
  [[ $arch == (arm64|x86_64) ]] || program_fail "--arch: arm64 или x86_64, а не $arch"
  [[ $version =~ '^[0-9]{4}\.[0-9]{2}\.[0-9]{2}(\.[0-9]+)?$' ]] || program_fail "--version: версия выпуска ГГГГ.ММ.ДД или ГГГГ.ММ.ДД.N, а не $version"
  [[ -f $node && -x $node ]] || program_fail "--node: нет исполняемого файла $node"
  [[ -f $content/server/program-launch-main.ts ]] || program_fail "--content: в $content нет server/program-launch-main.ts, это не содержимое Worklog"
}

short_version=1.0
bundle_version=1
if $program; then
  read_program_args "$@"
  APP_DIR=$out
  APP=$APP_DIR/Worklog.app
  BUNDLE_ID=$PROGRAM_BUNDLE_ID
  short_version=$version
  bundle_version=$version
fi

ours=false
if [[ -e $APP || -L $APP ]]; then
  if [[ $(plist_value $APP CFBundleIdentifier) != $BUNDLE_ID ]]; then
    if $update && [[ $(plist_value $APP CFBundleIdentifier) == $PROGRAM_BUNDLE_ID ]]; then exit 0; fi
    print -u2 "$APP уже есть и это не Worklog: не трогаю. Убери или переименуй его и запусти снова"
    exit 1
  fi
  [[ $(plist_value $APP WorklogRoot) == $ROOT ]] && ours=true
fi

if $program; then
  plist_extra=(WorklogMode program WorklogShellVersion $version)
  swift_flags=(-target $arch-apple-macos14.0)
else
  if $update && ! $ours; then exit 0; fi

  hash=$(source_hash)
  if $ours && [[ $(plist_value $APP WorklogSourceHash) == $hash ]]; then
    remove_desktop_applet
    link_on_desktop
    print "Worklog.app уже собрано: $APP"
    exit 0
  fi
  plist_extra=(WorklogRoot $ROOT WorklogSourceHash $hash)
  swift_flags=()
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
  CFBundleShortVersionString $short_version \
  CFBundleVersion $bundle_version \
  LSMinimumSystemVersion 14.0 \
  NSAppleEventsUsageDescription 'Worklog открывает вкладку терминала, когда вы поручаете задачу агенту.' \
  $plist_extra; do
  plutil -insert $key -string $value $plist
done
plutil -insert NSHighResolutionCapable -bool YES $plist
plutil -insert NSAppTransportSecurity -dictionary $plist
plutil -insert NSAppTransportSecurity.NSAllowsLocalNetworking -bool YES $plist

$SWIFTC -O $swift_flags $ROOT/launcher/Worklog.swift -o $next/Contents/MacOS/Worklog

iconset=$work/Worklog.iconset
mkdir $iconset
for size in 16 32 128 256 512; do
  sips -z $size $size $ROOT/launcher/icon.png --out $iconset/icon_${size}x${size}.png >/dev/null
  sips -z $((size * 2)) $((size * 2)) $ROOT/launcher/icon.png --out $iconset/icon_${size}x${size}@2x.png >/dev/null
done
iconutil -c icns $iconset -o $next/Contents/Resources/Worklog.icns

if $program; then
  mkdir -p $next/Contents/Resources/node/bin
  cp -X $node $next/Contents/Resources/node/bin/node
  chmod 755 $next/Contents/Resources/node/bin/node
  # links out of the content are skipped; a clone's own folders never go in
  rsync -a --safe-links --exclude=.git --exclude=node_modules --exclude=/data --exclude=/logs $content/ $next/Contents/Resources/content/
  codesign --force -s - $next
  codesign --verify --strict $next
else
  codesign -s - --force $next 2>/dev/null
fi

if [[ -e $APP ]]; then mv $APP $work/previous.app; fi
mv $next $APP
if ! $program; then
  remove_desktop_applet
  link_on_desktop
fi
print "Собрано $APP"
