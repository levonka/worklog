# Installing Worklog — instructions for the agent

You are an AI coding agent (Claude Code or Codex) installing Worklog for a colleague. Usually they started you in their work project and wrote one line: «установи worklog по инструкции https://raw.githubusercontent.com/levonka/worklog/main/INSTALL.md. данные о компании бери здесь <profile link>». If you were given only the repository link, read this file before cloning anything. The profile link points to the company profile, a JSON file in the company's GitLab. Keep it for step 3. If there is no profile link, ask once whether the company has a profile; without one Worklog is a plain tracker: skip step 3, step 6 and the profile links of step 8. Jira, call transcription, a second agent, the terminal and the editor are not part of the install: the colleague connects them later on the «Интеграции» page of the Worklog window or with a phrase to the agent (section «Integrations»).

## Rules

- Talk to the colleague in Russian. Ask one question at a time and say what you are about to do before each step.
- **Never see a secret.** Do not run `security find-generic-password … -w` with output that reaches you, do not print files that hold a token or a password, and do not take screenshots or read the page while a Jira token is shown. The colleague types the certificate password and the Jira token on the «Интеграции» page of the window, never through you (section «Integrations»).
- **Nothing irreversible or foreign without asking.** Do not overwrite or delete skills, data, `~/.claude/settings.json` or files you did not create. When something is in the way, show it and ask.
- **Check every step.** After each step run `doctor` (`<clone>/bin/worklog doctor --json` until step 7, `~/.local/bin/worklog doctor --json` after) and go on only when the checks of that step (table below) pass: `ok` or `skip` (the check does not apply: no Jira in the profile, Codex is not installed). A `warn` passes only where the step says so; a `fail` never does. The output is `{ "ok": …, "checks": [{ "id", "status", "detail", "fix" }] }`; `status` is `ok`, `warn`, `fail` or `skip`; `fix` says what to do.
- **Browser steps.** If you have a browser tool (Claude in Chrome or another), do the browser steps yourself, except where a step says the colleague acts. Without one, tell the colleague exactly what to open and do, and wait until they say it is done.
- **Every step can be repeated.** «продолжи установку worklog» means: run `doctor` and continue from the first step whose checks do not pass. `skip` «не подключена» is not a failure: integrations are connected later, not during the install.
- **Dead end.** If a step cannot be fixed, stop and tell the colleague what broke and whom to ask: no access to the profile — the profile's author; Jira does not let them in — check the certificate and the VPN, then ask whoever issues Jira certificates, and leave Jira off meanwhile. Do not work around the problem.

| Step | doctor checks |
|---|---|
| 0. Prerequisites | `macos`, `node`, `git` |
| 1. Project folder | `code-root` |
| 3. Profile | `profile` |
| 4. Machine settings | `env`, `chrome`, `agents` |
| 5. Build | `web` |
| 6. Jira off | `p12`, `token`, `jira` (`skip`) |
| 7. Skills and CLI | `skills`, `codex-data`, `cli` |
| 8. Data | `data` |
| 10. Final check | all, `port` says `работает Worklog` |

## Install

**0. Prerequisites.** macOS, Node 24+, git, Google Chrome, Claude Code (`claude`) or Codex (`codex`). Check with `node --version`, `git --version`, `ls -d "/Applications/Google Chrome.app"`, `command -v claude`, `command -v codex`. If something is missing, say how to install it (Node — Homebrew or fnm; git — `xcode-select --install`) and install it only after the colleague agrees.

**1. Project folder.** Show the current folder and ask: «это папка рабочего проекта?». Say why it is asked: tasks handed to the agent open there, a branch's MR is found there with `git ls-remote origin`, and file paths in knowledge notes are relative to it; Worklog writes nothing into it. It must be a git repository (`git -C <folder> rev-parse --show-toplevel`). Then: `<clone>/bin/worklog config set WORKLOG_CODE_ROOT <full path>` (before the clone exists, remember the path and run this right after step 2).

**2. Where to clone.** Ask, offering the sibling folder `../worklog` of the project folder. Never clone inside a git repository. If you already cloned somewhere else (for example into the current folder before reading this file), move the clone to the chosen place after asking and remove what is left. If the chosen folder exists and is not empty, ask. Clone: `git clone <GitHub link> <folder>`.

**3. Profile.** `<clone>/bin/worklog profile fetch <profile link>`. It fetches the file through git over SSH, checks it and saves `~/.config/worklog/profile.json`, remembering the link for «обнови профиль». If SSH fails, the file comes through the browser, where the colleague is logged in to GitLab: the raw view of the link (`/-/raw/` instead of `/-/blob/`). With a browser tool read it and save the text to a temporary file; without one ask the colleague to open the raw view and save the page (⌘S) to `~/Downloads`. Then run `profile fetch --from <file> <profile link>`. A full local path instead of a link also works. An invalid profile changes nothing; show the error to the colleague — the profile's author fixes it. Without a profile `profile` stays `warn` «нет профиля», and that passes.

**4. Machine settings.** Each with `worklog config set <NAME> <value>`, full paths only:
- `WORKLOG_NODE` — a stable node path: Homebrew `/opt/homebrew/bin/node`, fnm `~/.local/share/fnm/aliases/default/bin/node` (expanded), nvm `~/.nvm/versions/node/<version>/bin/node`. Never a path under `fnm_multishells`: it disappears with the shell.
- `WORKLOG_AGENT` — you yourself: `claude` or `codex`.
- `WORKLOG_CLAUDE_BIN` or `WORKLOG_CODEX_BIN` — yours only, from `command -v claude` or `command -v codex`. A path under `fnm_multishells` (a tool installed with npm under fnm) disappears with the shell: take `realpath` of it instead. The other agent is not asked about: it is connected later as an integration.
- `WORKLOG_GITLAB_USER` — only when the profile has `gitlab`: `ssh -T -p <gitlab.sshPort> git@<gitlab.sshHost>` answers «Welcome to GitLab, @login!». If it does not, ask the colleague for their GitLab login.
- The terminal and the editor are not asked about. Tasks for the agent open in Terminal until the colleague picks another one. The editor: if `command -v` finds exactly one of `webstorm` (or `idea`), `code`, `cursor`, set it after step 7 with `~/.local/bin/worklog integration set editor <jetbrains|vscode|cursor>` without a question; none or several — leave it, the colleague picks on the page.

**5. Build.** In the clone: `npm ci`, `npm ci --prefix web`, `npm run build`.

**6. Jira off** — only when the profile has `jira`: `worklog config set WORKLOG_JIRA off`. Jira is connected later on the «Интеграции» page (certificate, password and token are typed there, never through you); until then `p12`, `token` and `jira` are `skip` «Jira не подключена».

**7. Skills and CLI.** In the clone: `npm run skills`. It links the skills into `~/.claude/skills` (if `~/.claude` exists) and `~/.agents/skills` (if `~/.codex` exists) and the CLI to `~/.local/bin/worklog`, and skips a name that is already taken by something else — then show it to the colleague and ask. Permissions, each only with the colleague's yes and keeping everything else in the file:
- Claude Code: the rule `Bash(~/.local/bin/worklog:*)` in `permissions.allow` of `~/.claude/settings.json`.
- Codex: its sandbox lets commands write only into the project, so the CLI cannot write Worklog's data. Add the full path of `<clone>/data` to `writable_roots` in the `[sandbox_workspace_write]` table of `~/.codex/config.toml` (create the table if there is none; add to the list if it exists). Without it Codex asks before every record — say so if the colleague declines; `codex-data` then stays `warn`, and that passes.

**8. Data.** `~/.local/bin/worklog data init` (its own git inside `data/`). With a profile also `~/.local/bin/worklog quicklink import` (its sidebar links) and `~/.local/bin/worklog data commit --message "Ссылки из профиля"`. Run `quicklink import` only here and on a direct request: after that the links are the colleague's own.

**9. App.** In the clone: `npm run launcher` — `~/Applications/Worklog.app` appears (Swift from the Command Line Tools builds it in seconds; no `swiftc` — `xcode-select --install` first). It replaces only an app of its own, removes the Desktop launcher of earlier versions and puts the link `~/Desktop/Worklog` to the app there (an update does not bring back a link the colleague removed); if it says another `Worklog.app` is there, show it to the colleague and ask. Suggest keeping it in the Dock.

**10. Final check.** `open ~/Applications/Worklog.app`; the Worklog window opens (its own, not Chrome). Then `doctor`: every check passes, `port` says `работает Worklog`, `app` names `~/Applications/Worklog.app`; `jira`, `transcribe` and, without an editor, `editor` are `skip` «не подключена». With Terminal or iTerm2 as the terminal, ask the colleague to hand one task to the agent from the window once («✦ Поручить агенту» → «Вопрос», any text): macOS asks whether Worklog may control the terminal («Автоматизация») — the answer must be «Разрешить». Close that tab afterwards. The first ▶ on a todo asks for notifications the same way. Tell the colleague what changed on their machine: the list from README «Что появляется на машине», only what this install really did, with the real paths (the clone, the skill folders it linked into). Then that Jira (when the profile has it), call transcription, a second agent, the terminal and the editor are connected on the «Интеграции» page in the sidebar of the window, or with a phrase such as «подключи расшифровку созвонов в worklog». Then that «обнови worklog», «обнови профиль worklog», «worklog не работает» and «удали worklog» work from any session, and that the end-of-session review is `/worklog` in Claude Code and `$worklog` in Codex.

## Update Worklog («обнови worklog»)

The window runs the same steps by itself from its «Обновить Worklog» button (`server/update-main.ts`, the run in `logs/update.json`, its output in `logs/update.log`); the phrase works as below either way.

1. `~/.local/bin/worklog data commit` — a snapshot of the data before anything changes.
2. `git -C <clone> status --porcelain` — if the code has local changes, stop and ask.
3. `git -C <clone> pull --ff-only`.
4. In the clone: `npm ci`, `npm ci --prefix web`, `npm run build`, then `~/.local/bin/worklog profile update`: the company may have changed its profile. A failed fetch keeps the old profile; say so in one line.
5. If the server runs (`lsof -tiTCP:4317 -sTCP:LISTEN` prints a pid), restart it as `CLAUDE.md` of the clone describes; the open window reconnects by itself.
6. `npm run skills` in the clone.
7. `doctor`, then tell the colleague what changed (`git log` of the pulled range, one line each).

## Update the profile («обнови профиль worklog»)

`~/.local/bin/worklog profile update`, then restart the server if it runs (step 5 above). Sidebar links are left alone; when the colleague asks for the missing ones, `quicklink import` adds only links whose address they do not have yet.

## Integrations

What is not part of the install. The window's «Интеграции» page shows each one, switches the settings itself and, for what needs programs installed, starts you with one of the phrases below; the colleague may also say the phrase in any session. `~/.local/bin/worklog integration list` shows the same state as the page.

- Ask before installing anything or editing a file you did not create, as in the install. Run `doctor` after each change.
- **Never type a secret.** The Jira certificate password and token are entered on the «Интеграции» page only; when the colleague wants Jira, send them there. The same for the Talk key and the Rocket.Chat token (avatar → «Учетная запись» → «Токены для личного доступа» → «Добавить»; the user id is shown with the token): the colleague types them on the page, never to you.
- **Codex: leave the sandbox for these commands.** Its sandbox has no network and writes only into the project and Worklog's data, so inside it `integration list`, `integration set|restart`, `doctor`, `brew`, downloads and writing `~/.config/worklog` fail or lie: a network or keychain error from inside the sandbox says nothing about the integration. Run each of them with escalated permissions (the colleague approves the request). If the approval policy allows no requests, ask the colleague to run the command in their terminal and tell you its output — `integration list` and `doctor` print no secrets.
- The phrase may come for an integration that already works (said in a session, or the page changed state meanwhile). Start every phrase with `integration list` and `doctor`: if the integration works, say so and stop without changing or restarting anything.
- A setting changes with `~/.local/bin/worklog integration set <setting> <value>`: a running Worklog writes it and restarts by itself (while it updates, it refuses — try again after). After `worklog config set` the running Worklog keeps the old values until `~/.local/bin/worklog integration restart`.

**«подключи расшифровку созвонов в worklog».** Local transcription of call recordings: ffmpeg, whisper.cpp and a model; nothing leaves the machine.
1. `brew install ffmpeg whisper-cpp`, after the colleague agrees. If brew cannot write as this user (another user owns Homebrew), say so and stop: the colleague installs them and says when it is done.
2. The model into `~/.local/share/whisper/`: by default `ggml-large-v3-turbo-q5_0.bin` from `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/` — about 550 MB, say so before the download; with little free space offer `ggml-small.bin` (about 470 MB, worse Russian).
3. Full paths: `worklog config set WORKLOG_WHISPER_BIN <command -v whisper-cli>`, `WORKLOG_WHISPER_MODEL <model file>`, `WORKLOG_FFMPEG_BIN <command -v ffmpeg>`. `WORKLOG_WHISPER_LANG` only when the colleague wants a fixed language instead of detection.
4. Check: `transcribe` in `doctor` is `ok`; then `ffmpeg -f lavfi -i sine=d=10 -y $TMPDIR/worklog-check.mp4` and `~/.local/bin/worklog call transcribe $TMPDIR/worklog-check.mp4` print a transcript file; remove both files.

**«почини расшифровку созвонов в worklog».** Follow the `fix` of `transcribe` in `doctor`; a missing program or model — the steps above.

**«удали расшифровку созвонов из worklog».** `worklog config set <NAME> ''` for `WORKLOG_WHISPER_BIN`, `WORKLOG_WHISPER_MODEL`, `WORKLOG_WHISPER_LANG`, `WORKLOG_FFMPEG_BIN`; remove the model file after asking; `brew uninstall whisper-cpp` and `ffmpeg` only on a separate yes — other programs may use ffmpeg.

**«подключи второго агента в worklog», «почини второго агента в worklog».** The agent that is not `WORKLOG_AGENT`: its path as in step 4 (`realpath` for `fnm_multishells`), `worklog config set WORKLOG_CLAUDE_BIN|WORKLOG_CODEX_BIN <path>`, `npm run skills` in the clone, its permission as in step 7, each with the colleague's yes. Skip what is already in place. Finish with `~/.local/bin/worklog integration restart`: then the window offers both agents. Switching it off is `worklog integration set second-agent off`: skills and permissions stay.

**«подключи jira в worklog».** Connect Jira from scratch or check a connected one; the colleague may press it at any time. Start with `~/.local/bin/worklog integration list` and `doctor`, and skip what already passes.
1. The certificate (only when the profile asks for one, and only when the file doctor's `p12` check names is missing — a missing password is step 2, not this one): ask where the `.p12` the company gave them lies, or look for `*.p12`/`*.pfx` in `~/Downloads`, `~/Desktop` and `~/Documents` and ask which one it is. With the colleague's yes, `install -m 600 <file> <path from doctor>`; if a file is there already, move it to `<path>.bak` first. Their original stays where it was.
2. The password and the token: send the colleague to the «Интеграции» page, Jira, and wait until they say both are saved (the page shows «✓ В связке ключей»). For the token, the page has the link to the token page.
3. If the page says the certificate has the old format, repack it as «перепакуй сертификат jira для worklog» says.
4. `~/.local/bin/worklog integration set jira on`, then `integration list`: Jira «Подключено — отвечает». Otherwise follow «почини jira в worklog».

**«перепакуй сертификат jira для worklog».** The page says the certificate has the old format (RC2). Repack it with the same password. Ask the colleague first and make sure their original `.p12` is still where they keep it: it is the copy to go back to. It needs OpenSSL 3 (`brew install openssl@3`); macOS's own `/usr/bin/openssl` is LibreSSL and writes the old format again. The password goes through a variable and is never printed; `jira.p12` is replaced only once the new file is written, and the decrypted key in `jira.tmp.pem` is removed whatever happens:
```bash
OPENSSL="$(brew --prefix openssl@3)/bin/openssl"
cd ~/.config/worklog && umask 077 && export P12PASS="$(security find-generic-password -s worklog-jira-p12 -w)" && "$OPENSSL" pkcs12 -legacy -in jira.p12 -nodes -passin env:P12PASS -out jira.tmp.pem && "$OPENSSL" pkcs12 -export -in jira.tmp.pem -out jira.new.p12 -passout env:P12PASS && mv jira.new.p12 jira.p12; rm -f jira.tmp.pem jira.new.p12; unset P12PASS
```
Then `~/.local/bin/worklog integration restart` if Jira is on.

**«почини jira в worklog».** Follow the `fix` of `p12`, `token`, `jira` in `doctor`. A network error usually means the VPN is off. If the server certificate is not trusted, ask the colleague for the company's root certificate and save it as `~/.config/worklog/jira-ca.crt`, then `~/.local/bin/worklog integration restart`. A new token or password — the «Интеграции» page.

**«подключи толк в worklog».** Connect Talk from scratch or check a connected one. `integration list` first; if it is connected and works, say so and stop. Otherwise ask the colleague to open any recording in Talk and paste its address into the Talk field on the «Интеграции» page, then to issue a personal key in Talk (avatar → Настройки → API ключи → «Выпустить ключ», up to a year) and paste it there, and press «Сохранить». Wait until they say it is saved, then `integration list`. A network error usually means the VPN is off.

**«подключи rocket.chat в worklog».** Connect Rocket.Chat from scratch or check a connected one. `integration list` first; if it works, stop. Otherwise ask the colleague to paste the chat's address into the Rocket.Chat field on the page, then in the chat: avatar → «Учетная запись» → «Токены для личного доступа» → «Добавить» (the token is shown once, the user id with it), paste both on the page and press «Сохранить». Wait, then `integration list`.

**«подключи jenkins в worklog».** Connect the Jenkins servers of the profile or check them. `integration list` shows each one. For each one not connected: ask the colleague to press «Выпустить токен» next to it on the page (avatar → Security → API Token → «Add new Token»), paste the login and the token there and press «Сохранить». Jenkins uses Jira's client certificate: if doctor's `p12` check fails, do steps 1–3 of «подключи jira в worklog» (not step 4: Jira itself may stay off). Wait, then `integration list`.

**Terminal, editor, Jira on and off.** `worklog integration set terminal warp|iterm|terminal`, `worklog integration set editor jetbrains|vscode|cursor|none`, `worklog integration set jira on|off` — no questions needed. Jira turns on only when the certificate, password and token are in place; otherwise the command says what is missing.

## Uninstall («удали worklog»)

Every step is the colleague's to decide: say what it removes, ask, and skip what they decline. Read `jira.url` from `~/.config/worklog/profile.json` before step 4 deletes it.

1. **Data.** `~/.local/bin/worklog data commit`, then ask whether to keep the data. Offer a copy: `cp -R <clone>/data ~/Documents/worklog-data-<YYYY-MM-DD>`. The copy keeps its own git; put it in place of `data/` of a new clone to get everything back. Go on only once this is answered.
2. **What points at the clone.** Ask the colleague to close the Worklog window, then `zsh <clone>/scripts/uninstall.sh`. It stops this clone's server and removes the skill and CLI links into the clone, `~/Applications/Worklog.app` when it is built from this clone with its link `~/Desktop/Worklog`, `~/Desktop/Worklog.app` when it is this clone's old launcher and the Warp tab files of agent runs; anything foreign stays. Show its output.
3. **Permissions.** Remove only what the install added and keep the rest of each file: the rule `Bash(~/.local/bin/worklog:*)` in `permissions.allow` of `~/.claude/settings.json`; the `<clone>/data` path in `writable_roots` of `~/.codex/config.toml`.
4. **Settings and secrets.** `rm -rf ~/.config/worklog` (machine settings, profile, Jira certificates), the transcription model from `~/.local/share/whisper/` if Worklog's integration downloaded it, `security delete-generic-password -s worklog-jira-p12` and `security delete-generic-password -s worklog-jira-token` (a missing item is an error that changes nothing). The token itself stays valid in Jira until the colleague revokes the `worklog` token on `<jira.url>/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens`: say so.
5. **The clone.** Only on a clear yes after step 1: `rm -rf <clone>`. It takes `data/` with it.
6. **Report.** List what was removed, with the real paths. Say what stays for the colleague to remove by hand if they want: the «Автоматизация» permission of the terminal (System Settings → Privacy & Security → Automation), Worklog in System Settings → Notifications and Node, git, OpenSSL 3, ffmpeg or whisper-cpp if the install or an integration added them.

## Worklog does not work («worklog не работает»)

Run `doctor`, fix the `fail` lines from the top by their `fix`, run `doctor` again after each fix. If everything is `ok` but the problem stays, look at `<clone>/logs/server.log` and tell the colleague what you found.
