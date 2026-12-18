#!/bin/zsh
# starts the server unless it is up; prints the window address, or the reason it did not start to stderr with code 1.
# Worklog.app of any version runs it: keep this contract
set -eu

ROOT=${0:A:h:h}
source "$ROOT/scripts/settings.sh"
worklog_setting WORKLOG_PORT
PORT=${REPLY:-4317}
APP_URL=http://localhost:$PORT
HEALTH_URL=$APP_URL/api/health
LOG=$ROOT/logs/server.log

# a server that takes the connection and never answers must not keep the launch waiting
is_up() {
  curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1
}

# what the server printed after the log had $1 bytes: its error line, else its last line, up to 200 characters
start_failure() {
  local LC_ALL=en_US.UTF-8 reason
  reason=$(tail -c +$(($1 + 1)) "$LOG" 2>/dev/null | awk '
    /^[A-Za-z]*Error[^:]*: / { error = $0 }
    NF && !/^Node\.js v/ { last = $0 }
    END { print (error != "" ? error : last) }')
  REPLY=${reason[1,200]}
}

if [[ -z $NODE ]]; then
  print -u2 "Не найден node — укажи WORKLOG_NODE в ~/.config/worklog/env"
  exit 1
fi

if [[ ! -f $ROOT/web/dist/web/browser/index.html ]]; then
  PATH=${NODE:h}:$PATH npm --prefix "$ROOT" run build >/dev/null
fi

# an installed program's server says its version, a clone's says null: the window of this clone must not attach to it.
# One without windows stops by itself WORKLOG_CLOSE_MS after its last window: wait up to twice that
worklog_setting WORKLOG_CLOSE_MS
close_ms=${REPLY:-15000}
deadline=$(( $(date +%s) * 1000 + 2 * close_ms + 2000 ))
while health=$(curl -fsS --max-time 2 "$HEALTH_URL" 2>/dev/null) && [[ $health =~ '"version" *: *"' ]]; do
  if [[ ! $health =~ '"clients" *: *0[,}]' ]] || (( $(date +%s) * 1000 >= deadline )); then
    print -u2 "На порту $PORT работает установленная программа Worklog, не этот клон — закройте её и откройте Worklog снова"
    exit 1
  fi
  sleep 0.2
done

if ! is_up; then
  # a second server would only fail on the taken port
  if lsof -tiTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1; then
    print -u2 "Порт $PORT занят, а Worklog на нём не отвечает. Подробности: worklog doctor"
    exit 1
  fi
  mkdir -p "$ROOT/logs"
  log_size=$(stat -f %z "$LOG" 2>/dev/null || echo 0)
  # the app starts with a bare PATH: the server's tools (claude, the editor) may be scripts that need node
  PATH=${NODE:h}:$PATH nohup "$NODE" "$ROOT/server/main.ts" >>"$LOG" 2>&1 </dev/null &
  for _ in {1..50}; do
    is_up && break
    sleep 0.1
  done
  if ! is_up; then
    start_failure $log_size
    print -u2 "${REPLY:+$REPLY

}Подробности: logs/server.log"
    exit 1
  fi
fi

print $APP_URL
