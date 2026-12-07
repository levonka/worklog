#!/bin/zsh
# Worklog on invented data for screenshots and manual checks: a fresh temporary folder, its own port, no Jira, no sessions or settings of this machine
set -eu

root=${0:A:h:h}
source "$root/scripts/settings.sh"
dir=$(mktemp -d -t worklog-demo)
mkdir -p "$dir/sessions"
export WORKLOG_DATA_DIR=$dir/data WORKLOG_PROFILE=$dir/profile.json WORKLOG_ENV_FILE=$dir/env WORKLOG_JIRA=off WORKLOG_JIRA_P12=/nonexistent WORKLOG_UPDATE_CHECK=off
# integrations: invented programs instead of this machine's, keychain names that do not exist
mkdir -p "$dir/bin"
for program in code codex osascript; do print '#!/bin/sh\nexit 0' > "$dir/bin/$program"; chmod 755 "$dir/bin/$program"; done
export WORKLOG_BIN_PATH=$dir/bin WORKLOG_JIRA_KEYCHAIN=worklog-demo-p12 WORKLOG_JIRA_TOKEN_KEYCHAIN=worklog-demo-token WORKLOG_TALK_KEYCHAIN=worklog-demo-talk WORKLOG_CHAT_KEYCHAIN=worklog-demo-chat
# a git project with the map direction's branches, so the card shows them and «Перейти» works; the agent's Terminal tab is a stand-in
export WORKLOG_CODE_ROOT=$dir/code WORKLOG_OSASCRIPT_BIN=$dir/bin/osascript WORKLOG_CLAUDE_PROJECTS_DIR=$dir/sessions WORKLOG_CODEX_SESSIONS_DIR=$dir/sessions WORKLOG_PORT=${WORKLOG_PORT:-4399}
"$NODE" "$root/scripts/demo-data.ts" "$WORKLOG_DATA_DIR" "$WORKLOG_PROFILE" "$WORKLOG_CODE_ROOT"
print "Демо: http://127.0.0.1:$WORKLOG_PORT — данные в $dir, выход — Ctrl+C"
exec "$NODE" "$root/server/main.ts"
