# Installing Worklog — instructions for the agent

You are an AI coding agent (Claude Code or Codex) installing Worklog for a colleague. Usually they started you in their work project and wrote one line: «установи worklog по инструкции https://raw.githubusercontent.com/levonka/worklog/main/INSTALL.md. данные о компании бери здесь <profile link>». If you were given only the repository link, read this file before cloning anything. The profile link points to the company profile, a JSON file in the company's GitLab. Keep it for step 3. If there is no profile link, ask once whether the company has a profile; without one Worklog is a plain tracker: skip step 3, step 6 and the profile links of step 8. Jira, call transcription, a second agent, the terminal and the editor are not part of the install: the colleague connects them later on the «Интеграции» page of the Worklog window or with a phrase to the agent (section «Integrations»).

**Program or clone.** Worklog is an installed program for the Mac and Windows from GitHub Releases; a git clone is the developer mode, Mac only. Start with `~/.local/bin/worklog where --json` (on Windows in PowerShell: `& "$HOME\.local\bin\worklog.exe" where --json`):
- `mode` is `program`: set the program up, as «Setting up the program» below says.
- `mode` is `clone`: «Install» below continues the clone from the first step whose checks do not pass.
- No command: unless the colleague asked for a clone to develop Worklog (then «Install» below, on a Mac only), tell them to download the program from https://github.com/levonka/worklog/releases/latest, open it once and say the phrase again:
  - Mac: `Worklog-mac-arm64.zip` (Apple silicon) or `Worklog-mac-x64.zip` (Intel); open the zip and drag `Worklog.app` into «Программы». macOS refuses the first start (not from an identified developer): System Settings → Privacy & Security → «Всё равно открыть»; on macOS before 15, right-clicking the app → «Открыть» also works.
  - Windows 10 or 11: `Worklog-setup-win-x64.exe`. SmartScreen says «Windows защитил ваш компьютер»: «Подробнее» → «Выполнить в любом случае». No administrator rights: it installs into `%LOCALAPPDATA%\Programs\Worklog` and starts Worklog at the end.
  - On every start the program links the `worklog` command and the skills itself; the skills only for an agent whose folder (`~/.claude`, `~/.codex`) exists by then.

**Setting up the program.** The steps of «Install», without what the program brings: skip 2 (clone), 5 (build) and 9 (app). Use `~/.local/bin/worklog` wherever a step says `<clone>/bin/worklog`, and `data` of `where` for `<clone>/data`. Step 0 needs only the agent: Node is inside the program, and Chrome is optional (links open in the default browser). git is needed only for task branches and agent runs in a worktree; without it `git` and `code-root` are `warn`, and that passes (offer `xcode-select --install` on the Mac, Git for Windows on Windows). Step 4 skips `WORKLOG_NODE`. Step 7 is only the permissions; if `doctor` says `skills` or `cli` fail, ask the colleague to quit Worklog and open it again. Step 10: the colleague opens Worklog themselves. On Windows the command is `worklog` in PowerShell (in a window opened after the install; else `& "$HOME\.local\bin\worklog.exe"`) and `~/.local/bin/worklog` only in Git Bash: in PowerShell that path names the extensionless Git Bash wrapper. Wherever this file says `~/.local/bin/worklog`, use the form of the shell the command runs in. Settings take full Windows paths (`(Get-Command claude).Source`, a `.cmd` is fine); the terminal is Windows Terminal or PowerShell, and there is no «Автоматизация» question.

## Rules

- Talk to the colleague in Russian. Ask one question at a time and say what you are about to do before each step.
- **Never see a secret.** Do not run `security find-generic-password … -w` (on Windows `worklog-secrets.exe get`) with output that reaches you, do not print files that hold a token or a password, and do not take screenshots or read the page while a Jira token is shown. The colleague types the certificate password and the Jira token on the «Интеграции» page of the window, never through you (section «Integrations»).
- **Nothing irreversible or foreign without asking.** Do not overwrite or delete skills, data, `~/.claude/settings.json` or files you did not create. When something is in the way, show it and ask.
- **Check every step.** After each step run `doctor` (`"<clone>/bin/worklog" doctor --json` until step 7, `~/.local/bin/worklog doctor --json` after) and go on only when the checks of that step (table below) pass: `ok` or `skip` (the check does not apply: no Jira in the profile, Codex is not installed). A `warn` passes only where the step says so; a `fail` never does. The output is `{ "ok": …, "checks": [{ "id", "status", "detail", "fix" }] }`; `status` is `ok`, `warn`, `fail` or `skip`; `fix` says what to do.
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

**1. Project folder.** Show the current folder and ask: «это папка рабочего проекта?». Say why it is asked: tasks handed to the agent open there, a branch's MR is found there with `git ls-remote origin`, and file paths in knowledge notes are relative to it; Worklog writes nothing into it. It must be a git repository (`git -C "<folder>" rev-parse --show-toplevel`). Then: `"<clone>/bin/worklog" config set WORKLOG_CODE_ROOT "<full path>"` (before the clone exists, remember the path and run this right after step 2).

**2. Where to clone.** Ask, offering the sibling folder `../worklog` of the project folder. Never clone inside a git repository. If you already cloned somewhere else (for example into the current folder before reading this file), move the clone to the chosen place after asking and remove what is left. If the chosen folder exists and is not empty, ask. Clone: `git clone <GitHub link> "<folder>"`.

**3. Profile.** `"<clone>/bin/worklog" profile fetch <profile link>`. It fetches the file through git over SSH, checks it and saves `~/.config/worklog/profile.json`, remembering the link for «обнови профиль». If SSH fails, the file comes through the browser, where the colleague is logged in to GitLab: the raw view of the link (`/-/raw/` instead of `/-/blob/`). With a browser tool read it and save the text to a temporary file; without one ask the colleague to open the raw view and save the page (⌘S) to `~/Downloads`. Then run `profile fetch --from "<file>" <profile link>`. A full local path instead of a link also works. An invalid profile changes nothing; show the error to the colleague — the profile's author fixes it. Without a profile `profile` stays `warn` «нет профиля», and that passes.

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
- Codex: its sandbox lets commands write only into the project, so the CLI cannot write Worklog's data. Add the full path of `<clone>/data` to `writable_roots` in the `[sandbox_workspace_write]` table of `~/.codex/config.toml` (create the table if there is none; add to the list if it exists). On Windows write the path as a TOML literal string, `'C:\Users\…\data'`, so the backslashes stay as they are. Without it Codex asks before every record — say so if the colleague declines; `codex-data` then stays `warn`, and that passes.

**8. Data.** `~/.local/bin/worklog data init` (its own git inside `data/`). With a profile also `~/.local/bin/worklog quicklink import` (its sidebar links) and `~/.local/bin/worklog data commit --message "Ссылки из профиля"`. Run `quicklink import` only here and on a direct request: after that the links are the colleague's own.

**9. App.** In the clone: `npm run launcher` — `~/Applications/Worklog.app` appears (Swift from the Command Line Tools builds it in seconds; no `swiftc` — `xcode-select --install` first). It replaces only an app of its own, removes the Desktop launcher of earlier versions and puts the link `~/Desktop/Worklog` to the app there (an update does not bring back a link the colleague removed); if it says another `Worklog.app` is there, show it to the colleague and ask. Suggest keeping it in the Dock.

**10. Final check.** `open ~/Applications/Worklog.app`; the Worklog window opens (its own, not Chrome). Then `doctor`: every check passes, `port` says `работает Worklog`, `app` names `~/Applications/Worklog.app`; `jira`, `transcribe` and, without an editor, `editor` are `skip` «не подключена». With Terminal or iTerm2 as the terminal, ask the colleague to hand one task to the agent from the window once («✦ Поручить агенту» → «Вопрос», any text): macOS asks whether Worklog may control the terminal («Автоматизация») — the answer must be «Разрешить». Close that tab afterwards. The first ▶ on a todo asks for notifications the same way. Tell the colleague what changed on their machine: the list from README «Что появляется на машине», only what this install really did, with the real paths (the clone, the skill folders it linked into). Then that Jira (when the profile has it), call transcription, a second agent, the terminal and the editor are connected on the «Интеграции» page (the plug icon at the top right of the window), or with a phrase such as «подключи расшифровку созвонов в worklog». Then that «обнови worklog», «обнови профиль worklog», «worklog не работает» and «удали worklog» work from any session, and that the end-of-session review is `/worklog` in Claude Code and `$worklog` in Codex.

## Update Worklog («обнови worklog»)

In the program (`where` says `program`) the update is the window's own: ask the colleague to press «Проверить обновления» in the help menu (the «?» icon at the top right; in older versions at the bottom of the sidebar), then «Обновить Worklog» beside it. A release with a newer program replaces it too: the window closes and opens again, or shows «Перезапустить» while something is being typed. Only when that failed does the button say «Скачать новый Worklog», with the reason in the error strip: on the Mac the new `Worklog.app` replaces the old one by hand, on Windows the new installer runs over the old program (`logs/install.log` of `home` is its log). The run is in `logs/update.json` and `logs/update.log` of `home`.

In a clone the window runs the steps below by itself from its «Обновить Worklog» button (`server/update-main.ts`, the run in `logs/update.json`, its output in `logs/update.log`); the phrase works as below either way.

1. `~/.local/bin/worklog data commit` — a snapshot of the data before anything changes.
2. `git -C "<clone>" status --porcelain` — if the code has local changes, stop and ask.
3. `git -C "<clone>" pull --ff-only`.
4. In the clone: `npm ci`, `npm ci --prefix web`, `npm run build`, then `~/.local/bin/worklog profile update`: the company may have changed its profile. A failed fetch keeps the old profile; say so in one line.
5. If the server runs (`lsof -tiTCP:4317 -sTCP:LISTEN` prints a pid), restart it as `CLAUDE.md` of the clone describes; the open window reconnects by itself.
6. `npm run skills` in the clone.
7. `doctor`, then tell the colleague what changed (`git log` of the pulled range, one line each).

## Update the profile («обнови профиль worklog»)

`~/.local/bin/worklog profile update`, then restart the server if it runs (step 5 above; in the program `~/.local/bin/worklog integration restart`). Sidebar links are left alone; when the colleague asks for the missing ones, `quicklink import` adds only links whose address they do not have yet.

A profile that came as a file needs no agent: the colleague picks it in the window, «Настройки» → «Профиль компании». The server checks it, adds the new sidebar links and restarts itself. That clears the recorded link (`doctor`: «источник не записан», which is `ok`), so `profile update` has nothing to fetch and the next version is loaded as a file too; `profile fetch <profile link>` brings the link back.

## Integrations

What is not part of the install. The window's «Интеграции» page shows each one, switches the settings itself and, for what needs programs installed, starts you with one of the phrases below; the colleague may also say the phrase in any session. `~/.local/bin/worklog integration list` shows the same state as the page.

- Ask before installing anything or editing a file you did not create, as in the install. Run `doctor` after each change.
- **Never type a secret.** The Jira certificate password and token are entered on the «Интеграции» page only; when the colleague wants Jira, send them there. The same for the Talk key and the Rocket.Chat token (avatar → «Учетная запись» → «Токены для личного доступа» → «Добавить»; the user id is shown with the token): the colleague types them on the page, never to you.
- **Codex: leave the sandbox for these commands.** Its sandbox has no network and writes only into the project and Worklog's data, so inside it `integration list`, `integration set|restart`, `doctor`, `brew`, downloads and writing `~/.config/worklog` fail or lie: a network or keychain error from inside the sandbox says nothing about the integration. Run each of them with escalated permissions (the colleague approves the request). If the approval policy allows no requests, ask the colleague to run the command in their terminal and tell you its output — `integration list` and `doctor` print no secrets.
- The phrase may come for an integration that already works (said in a session, or the page changed state meanwhile). Start every phrase with `integration list` and `doctor`: if the integration works, say so and stop without changing or restarting anything.
- A setting changes with `~/.local/bin/worklog integration set <setting> <value>`: a running Worklog writes it and restarts by itself (while it updates, it refuses — try again after). After `worklog config set` the running Worklog keeps the old values until `~/.local/bin/worklog integration restart`.

**«подключи расшифровку созвонов в worklog».** Local transcription of call recordings: ffmpeg, whisper.cpp and a model; nothing leaves the machine.
1. `brew install ffmpeg whisper-cpp`, after the colleague agrees. If brew cannot write as this user (another user owns Homebrew), say so and stop: the colleague installs them and says when it is done. On Windows there is no brew: ask the colleague where their `ffmpeg.exe` and `whisper-cli.exe` lie, and stop if they have none; the model and the settings below take full Windows paths.
2. The model into `~/.local/share/whisper/`: by default `ggml-large-v3-turbo-q5_0.bin` from `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/` — about 550 MB, say so before the download; with little free space offer `ggml-small.bin` (about 470 MB, worse Russian). On Windows in PowerShell: `New-Item -ItemType Directory -Force "$HOME\.local\share\whisper"`, then `curl.exe -fL -o "$HOME\.local\share\whisper\<model>" <url>`.
3. Full paths: `worklog config set WORKLOG_WHISPER_BIN <command -v whisper-cli>`, `WORKLOG_WHISPER_MODEL <model file>`, `WORKLOG_FFMPEG_BIN <command -v ffmpeg>`. `WORKLOG_WHISPER_LANG` only when the colleague wants a fixed language instead of detection.
4. Check: `transcribe` in `doctor` is `ok`; then `ffmpeg -f lavfi -i sine=d=10 -y "$TMPDIR/worklog-check.mp4"` and `~/.local/bin/worklog call transcribe "$TMPDIR/worklog-check.mp4"` print a transcript file; remove both files. On Windows in PowerShell: `& "<full path to ffmpeg.exe>" -f lavfi -i sine=d=10 -y "$env:TEMP\worklog-check.mp4"`, then `worklog call transcribe "$env:TEMP\worklog-check.mp4"`.

**«почини расшифровку созвонов в worklog».** Follow the `fix` of `transcribe` in `doctor`; a missing program or model — the steps above.

**«удали расшифровку созвонов из worklog».** `worklog config set <NAME> ''` for `WORKLOG_WHISPER_BIN`, `WORKLOG_WHISPER_MODEL`, `WORKLOG_WHISPER_LANG`, `WORKLOG_FFMPEG_BIN`; remove the model file after asking; `brew uninstall whisper-cpp` and `ffmpeg` only on a separate yes — other programs may use ffmpeg.

**«подключи второго агента в worklog», «почини второго агента в worklog».** The agent that is not `WORKLOG_AGENT`: its path as in step 4 (`realpath` for `fnm_multishells`), `worklog config set WORKLOG_CLAUDE_BIN|WORKLOG_CODEX_BIN <path>`, `npm run skills` in the clone, its permission as in step 7, each with the colleague's yes. Skip what is already in place. Finish with `~/.local/bin/worklog integration restart`: then the window offers both agents. In the program there is no `npm run skills`: ask the colleague to quit Worklog and open it again — the program links the agent's skills when it starts, and `integration restart` does not link them. Switching it off is `worklog integration set second-agent off`: skills and permissions stay.

**«подключи jira в worklog».** Connect Jira from scratch or check a connected one; the colleague may press it at any time. Start with `~/.local/bin/worklog integration list` and `doctor`, and skip what already passes.
1. The certificate (only when the profile asks for one, and only when the file doctor's `p12` check names is missing — a missing password is step 2, not this one): ask where the `.p12` the company gave them lies, or look for `*.p12`/`*.pfx` in `~/Downloads`, `~/Desktop` and `~/Documents` and ask which one it is. With the colleague's yes, `install -m 600 "<file>" "<path from doctor>"`; if a file is there already, move it to `<path>.bak` first. Their original stays where it was. On Windows look in `Downloads`, `Desktop` and `Documents` of `%USERPROFILE%` and copy with `Copy-Item "<file>" "<path from doctor>"` (the folder `~\.config\worklog` is the colleague's own; `New-Item -ItemType Directory -Force` it first).
2. The password and the token: send the colleague to the «Интеграции» page, Jira, and wait until they say both are saved (the page shows «✓ В связке ключей», on Windows «✓ В Диспетчере учётных данных Windows»). For the token, the page has the link to the token page.
3. If the page says the certificate has the old format, repack it as «перепакуй сертификат jira для worklog» says.
4. `~/.local/bin/worklog integration set jira on`, then `integration list`: Jira «Подключено — отвечает». Otherwise follow «почини jira в worklog».

**«перепакуй сертификат jira для worklog».** The page says the certificate has the old format (RC2). Repack it with the same password. Ask the colleague first and make sure their original `.p12` is still where they keep it: it is the copy to go back to. It needs OpenSSL 3 (`brew install openssl@3`); macOS's own `/usr/bin/openssl` is LibreSSL and writes the old format again. The password goes through a variable and is never printed; `jira.p12` is replaced only once the new file is written, and the decrypted key in `jira.tmp.pem` is removed whatever happens:
```bash
OPENSSL="$(brew --prefix openssl@3)/bin/openssl"
cd ~/.config/worklog && umask 077 && export P12PASS="$(security find-generic-password -s worklog-jira-p12 -w)" && "$OPENSSL" pkcs12 -legacy -in jira.p12 -nodes -passin env:P12PASS -out jira.tmp.pem && "$OPENSSL" pkcs12 -export -in jira.tmp.pem -out jira.new.p12 -passout env:P12PASS && mv jira.new.p12 jira.p12; rm -f jira.tmp.pem jira.new.p12; unset P12PASS
```
On Windows run it in Git Bash with Git's own `openssl` (`openssl version` must say 3) as `OPENSSL`, and take the password with `"<home>\bin\worklog-secrets.exe" get worklog-jira-p12` (`home` of `where`) instead of `security …`. Then `~/.local/bin/worklog integration restart` if Jira is on.

**«почини jira в worklog».** Follow the `fix` of `p12`, `token`, `jira` in `doctor`. A network error usually means the VPN is off. If the server certificate is not trusted, ask the colleague for the company's root certificate and save it as `~/.config/worklog/jira-ca.crt`, then `~/.local/bin/worklog integration restart`. A new token or password — the «Интеграции» page.

**«подключи толк в worklog».** Connect Talk from scratch or check a connected one. `integration list` first; if it is connected and works, say so and stop. Otherwise ask the colleague to open any recording in Talk and paste its address into the Talk field on the «Интеграции» page, then to issue a personal key in Talk (avatar → Настройки → API ключи → «Выпустить ключ», up to a year) and paste it there, and press «Сохранить». Wait until they say it is saved, then `integration list`. A network error usually means the VPN is off.

**«подключи rocket.chat в worklog».** Connect Rocket.Chat from scratch or check a connected one. `integration list` first; if it works, stop. Otherwise ask the colleague to paste the chat's address into the Rocket.Chat field on the page, then in the chat: avatar → «Учетная запись» → «Токены для личного доступа» → «Добавить» (the token is shown once, the user id with it), paste both on the page and press «Сохранить». Wait, then `integration list`.

**«подключи jenkins в worklog».** Connect the Jenkins servers of the profile or check them. `integration list` shows each one. For each one not connected: ask the colleague to press «Выпустить токен» next to it on the page (avatar → Security → API Token → «Add new Token»), paste the login and the token there and press «Сохранить». Jenkins uses Jira's client certificate: if doctor's `p12` check fails, do steps 1–3 of «подключи jira в worklog» (not step 4: Jira itself may stay off). Wait, then `integration list`.

**Terminal, editor, Jira on and off.** `worklog integration set terminal warp|iterm|terminal` (on Windows `windows-terminal|powershell`), `worklog integration set editor jetbrains|vscode|cursor|none`, `worklog integration set jira on|off` — no questions needed. On Windows `integration set editor` looks on PATH for `webstorm64.exe`, `webstorm.cmd`, `idea64.exe` or `idea.cmd` (JetBrains), `code.cmd` (VS Code), `cursor.cmd` (Cursor). When it finds none, ask where the editor lies, then `worklog config set WORKLOG_EDITOR_BIN "<full path>"`, `worklog config set WORKLOG_EDITOR <jetbrains|vscode|cursor>` and `worklog integration restart`. Jira turns on only when the certificate, password and token are in place; otherwise the command says what is missing.

## Move to the program («переведи worklog на программу»)

A clone on a Mac moves to the installed program: the program's `Worklog.app` takes the place of the clone's, the data is copied into the program folder, the `worklog` command and the skills point at the program. Windows has only the program: there is nothing to move.

- **The clone is never changed.** The move copies `<clone>/data`, never moves or deletes it, and changes nothing else in the clone. Only «удали старую копию worklog» below deletes the clone, on a clear yes.
- **The phrase said again continues the move.** Each step first checks whether it is already done and then skips it.
- Codex: the move writes outside the project (`~/Applications`, `~/Library/Application Support`, `~/.local/bin`, `~/.codex/config.toml`) and downloads, so run those commands with escalated permissions, as in «Integrations».
- Names used below, each a full path with `~` and `$HOME` expanded (inside quotes, `~` stays a literal `~`, and `find -lname` then matches nothing). `<program folder>` has a space on the Mac: quote every path, as the commands below do.
  - `<clone>`: the clone's real path (`realpath`), as its links and app name it.
  - `<program folder>`: `$HOME/Library/Application Support/Worklog`, or `WORKLOG_HOME` from `~/.config/worklog/env`.
  - `<program data>`: `<program folder>/data`.
  - `<port>`: `WORKLOG_PORT` from `~/.config/worklog/env`, else 4317. Only one Worklog runs at a time: the clone and the program both listen on it.
  - `<link folders>`: `WORKLOG_BIN_DIR` (else `$HOME/.local/bin`), `CLAUDE_SKILLS_DIR` (else `$HOME/.claude/skills`) and `CODEX_SKILLS_DIR` (else `$HOME/.agents/skills`), each from the environment if set, as `scripts/install-skills.sh` and the program take them, each quoted.
- **Who runs `/api/health` on `<port>`.** `curl -s http://127.0.0.1:<port>/api/health`. A string `version` means the program, and `pid` is its server. `version: null` or no `version` means the clone.

**1. Where Worklog is.** `~/.local/bin/worklog where --json`.
- `mode` is `clone`: `root` is the clone; go on.
- `mode` is `program`, the `clone` named in `<data>/migration.json` is still on the disk and `~/Applications/Worklog (клон).app` exists: the move is done up to the question, go to step 7. Warn first: going back to the clone loses what was entered in the program since; it stays in the program's `data`.
- `mode` is `program` without that file, but `~/Applications/Worklog (клон).app` exists: the move stopped in step 6. The clone is `plutil -extract WorklogRoot raw -o - "$HOME/Applications/Worklog (клон).app/Contents/Info.plist"`; go to step 6.
- `mode` is `program` otherwise: the move is finished, or Worklog was the program from the start. Say so and stop; a clone left on the disk goes with «удали старую копию worklog».
- No command: 6.1 removed it and the program has not put its own yet. With `~/Applications/Worklog (клон).app`, the clone is its `WorklogRoot`, as above; go to step 6. With only a clone's `~/Applications/Worklog.app`, the clone is its `WorklogRoot`; go on with the checks below. With neither, ask the colleague where the clone is.

Then check the clone:
- **Code.** If `git -C "<clone>" status --porcelain` or `git -C "<clone>" log --oneline @{u}..` prints anything, it is a developer's working copy: say so and ask whether to go on. If `@{u}..` fails (the branch has no upstream), whether it has commits of its own is unknown: say so and ask.
- **Settings.** `cat ~/.config/worklog/env`. A setting whose value lies inside the clone (such as `WORKLOG_DATA_DIR` under the clone), and `WORKLOG_INSTALL_MODE`, would keep the program on the clone. Show each one and ask. Before removing one, save its line for the way back: `grep '^<NAME>=' ~/.config/worklog/env >> "<program folder>/env-before-move"` (`mkdir -p "<program folder>"` first). Then `"<clone>/bin/worklog" config set <NAME> ''`.
- With `WORKLOG_DATA_DIR` outside the clone, the program uses the same folder: skip step 4.
- `WORKLOG_NODE`, the agent paths and the other settings stay.

**2. Stop the clone.** Ask the colleague to quit the Worklog window (⌘Q) and not to open Worklog again until step 6. Then stop the clone's server, the way `scripts/uninstall.sh` finds it. Do not run the script: it removes the app this move still renames.
- `lsof -tiTCP:<port> -sTCP:LISTEN` prints nothing: nothing runs.
- `/api/health` names the program: the program already runs. Ask the colleague to quit it; the data copied in step 4 must not be written meanwhile.
- Otherwise, if `ps -o command= -p <pid>` ends with `<clone>/server/main.ts`, or with `server/main.ts` and `lsof -a -p <pid> -d cwd -Fn` names the clone: `kill <pid>`. Anything else on the port: show it and ask.

Then, with nothing writing the data, `"<clone>/bin/worklog" data commit`.

**3. The app.** Done when `plutil -extract WorklogMode raw -o - ~/Applications/Worklog.app/Contents/Info.plist` prints `program`.
1. The architecture: `uname -m` prints `arm64` → `arm64`, `x86_64` → `x64`. If `sysctl -n hw.optional.arm64` prints `1`, it is `arm64` anyway: the shell runs under Rosetta.
2. Download: `mktemp -d`, then `curl -fL -o "<tmp>/Worklog-mac-<arch>.zip" https://github.com/levonka/worklog/releases/latest/download/Worklog-mac-<arch>.zip`.
3. Unpack: `ditto -x -k "<tmp>/Worklog-mac-<arch>.zip" "<tmp>/app"`. `WorklogMode` of `<tmp>/app/Worklog.app` must print `program`.
4. The clone's app is `~/Applications/Worklog.app` with `CFBundleIdentifier` `local.worklog.app` and `WorklogRoot` the clone. Rename it: `mv ~/Applications/Worklog.app "$HOME/Applications/Worklog (клон).app"`. It is the way back in step 7.
   - `Worklog (клон).app` is there already: this was done.
   - No app at all (built without `swiftc`): nothing to rename.
   - Another app is in the way: show it and ask.
5. `mv "<tmp>/app/Worklog.app" ~/Applications/Worklog.app`, then `rm -rf "<tmp>"`.
6. `~/Desktop/Worklog` is a link to `~/Applications/Worklog.app`: it now opens the program by itself. If there is no link, offer `ln -s ~/Applications/Worklog.app ~/Desktop/Worklog`.
7. If Worklog is kept in the Dock, the Dock follows the renamed clone's app. Ask the colleague to remove it from the Dock, and to keep the program there after step 6.
8. Do not open the program yet: on a first start without data it makes the example direction in an empty data folder.

**4. Data.** Copy `<clone>/data` to `<program data>` (the `data` of `where` in the clone is the folder to copy).
- `<program data>` has `.git` and `git -C "<program data>" rev-parse HEAD` equals `git -C "<clone>/data" rev-parse HEAD`: done.
- `<program data>` exists and is not empty otherwise: show what is in it (`ls -la`) and ask. Never delete it. With a yes, move it aside to `<program folder>/data-before-move-<YYYY-MM-DD>` (if taken, add `-2`, `-3`, … until the name is free), then copy.
- `<program folder>/data.moving` is left from a copy that broke off: `rm -rf "<program folder>/data.moving"`, it is the move's own.
- Copy:
  1. `mkdir -p "<program folder>"`
  2. `rmdir "<program data>"` if it is an empty folder
  3. `ditto "<clone>/data" "<program folder>/data.moving"`
  4. `mv "<program folder>/data.moving" "<program data>"`

  The copy comes into place whole or not at all.
- Check: `diff -rq "<clone>/data" "<program data>"` prints nothing.

**5. Settings, secrets and permissions.** `~/.config/worklog/` and the keychain stay as they are: the program reads them in the same place.
- Claude Code: the rule `Bash(~/.local/bin/worklog:*)` stays; it covers the program's command.
- Codex: if `writable_roots` in `~/.codex/config.toml` lists `<clone>/data`, add the full path of `<program data>` beside it, keeping everything else in the file. The clone's path goes only when the clone is deleted.

**6. Command and skills.**
1. The clone's links: `find <link folders> -maxdepth 1 -type l -lname '<clone>/*'` lists them (a missing folder is only an error line). Remove only those: the same `find` with `-delete`. Nothing listed: done.
2. `open ~/Applications/Worklog.app`. The program puts its version in place, and links `~/.local/bin/worklog` and the skills to `<program folder>` by itself. Wait for the window.
   - If macOS says the app cannot be opened (it is not signed by an identified developer): System Settings → Privacy & Security → «Всё равно открыть».
   - On macOS before 15, right-clicking the app → «Открыть» also works.
3. `~/.local/bin/worklog where --json`: `mode` is `program` and `data` is `<program data>`, or the `WORKLOG_DATA_DIR` that step 1 kept outside the clone. This `data` is the program's data in step 7. A link that did not change is named in `<program folder>/logs/launch.log`: show it.
4. If the window does not come up, or 6.3 does not show the program, do not repair it in place: go straight to step 7 «Нет».
5. `~/.local/bin/worklog migration done "<clone>"`: in a week the window reminds the colleague of the clone if it is still on the disk. Saying it again is harmless.
6. `~/.local/bin/worklog doctor --json`: everything passes as in the install; `port` says `работает Worklog`.

**7. Check with the colleague.** Ask: «направления, дела и заметки на месте?».

**Да.** Tell the colleague what changed:
- the program is in `~/Applications/Worklog.app`;
- the data is in `data` of 6.3;
- the command and the skills point at the program;
- the clone and «Worklog (клон).app» are still there.

Say also that macOS asks again for notifications and for «Автоматизация» of the terminal: the program is a different app. Unless `~/.config/worklog/env` sets `WORKLOG_LINKS_BROWSER`, links now open in the default browser, not in Chrome; to keep Chrome, with a yes: `~/.local/bin/worklog config set WORKLOG_LINKS_BROWSER chrome`, then quit Worklog (⌘Q) and open it again. Offer to delete the clone now («удали старую копию worklog» below, a separate yes). If they decline: the window reminds them in a week, and the phrase works any time.

**Нет.** Go back to the clone, and keep what the program made:
1. Ask the colleague to quit the window (⌘Q). If `/api/health` names the program, `kill` its `pid`.
2. Remove the program's links: `find <link folders> -maxdepth 1 -type l -lname '<program folder>/*'`, then the same with `-delete`.
3. Swap the apps:
   - If `~/Applications/Worklog.app` is the program (`WorklogMode` prints `program`), move it aside with `mv ~/Applications/Worklog.app "$HOME/Applications/Worklog (программа).app"`. If «Worklog (программа).app» already exists, show it and ask first; never overwrite it.
   - If `$HOME/Applications/Worklog (клон).app` exists and `~/Applications/Worklog.app` is now free, `mv "$HOME/Applications/Worklog (клон).app" ~/Applications/Worklog.app`.
   - If there is no clone's app (it was built without `swiftc`), there is nothing to put back.
4. Restore each setting saved in `<program folder>/env-before-move` with `"<clone>/bin/worklog" config set <NAME> "<value>"`, then `rm -f "<program folder>/env-before-move"`.
5. `rm -f "<data>/migration.json"`, with `<data>` the program's data of 6.3: the `WORKLOG_DATA_DIR` that step 1 kept outside the clone, else `<program data>`. The program then never reminds about a clone that is in use again.
6. `npm run skills` in the clone, then `open ~/Applications/Worklog.app`.
7. Remove the `<program data>` path that step 5 added to `writable_roots`.
8. Say what stays: `<program data>` (when step 4 copied it) and «Worklog (программа).app». Offer to delete each, a separate yes for each.
9. Ask what was missing, so the colleague can report it.

### Remove the old copy («удали старую копию worklog»)

After the move, the clone stays on the disk until the colleague says this phrase, or acts on the window's reminder.

1. **Find the clone.** `~/.local/bin/worklog where --json`; below, `<home>` and `<data>` are its `home` and `data`, and every path is quoted (the Mac `home` has a space). In a clone this phrase does not apply: say so and stop (to remove Worklog, «удали worklog»). The clone is `clone` in `<data>/migration.json`. No file: ask the colleague where the old copy is.
2. **Check that it is the clone.**
   - It must have `.git` and `bin/worklog`, and must be neither `root`, `home` nor `data` of `where`, nor hold any of them. Otherwise say what does not fit and stop.
   - If the folder is gone, say so and go to step 6.
3. **Check what only the clone has.**
   - Code: step 1's check of the move (`git -C "<clone>" status --porcelain`, `git -C "<clone>" log --oneline @{u}..`).
   - Data. The clone's data must already be in the program's data git.
     - `git -C "<clone>/data" status --porcelain` must print nothing.
     - `git -C "<data>" merge-base --is-ancestor <clone HEAD> HEAD` must succeed, with `<clone HEAD>` from `git -C "<clone>/data" rev-parse HEAD`. The commit is in the program's git because the data was copied with its `.git`. The program's own later commits do not matter.
   - If the data check fails (any non-zero exit, 128 included: the commit is unknown there), show what only the clone has.
     - Fetch the clone's commits without touching the program's branches: `git -C "<data>" fetch --no-tags "<clone>/data" HEAD`.
     - Show them: `git -C "<data>" log --oneline HEAD..FETCH_HEAD`, together with the changed files from `status`.
     - Say plainly that these entries are only in the clone and will be lost.
   - If `<clone>/data` does not exist, there is nothing to compare.
   - If `<clone>/data` exists but `<data>` has no `.git`, the check cannot be made. Say plainly that the clone may hold the only copy of these entries, then ask.
4. **Ask.** Show the path and `du -sh "<clone>"`. Say that this deletes the clone's code and its `data/` with its own git; the program keeps its copy in `data` of `where`. Then ask.
5. **Delete.** Only on a clear yes: `rm -rf "<clone>"`.
6. **Codex.** Remove `<clone>/data` from `writable_roots` in `~/.codex/config.toml`, keeping everything else.
7. **The old app.** If `plutil -extract WorklogRoot raw -o - "$HOME/Applications/Worklog (клон).app/Contents/Info.plist"` prints the clone, `rm -rf "$HOME/Applications/Worklog (клон).app"`. If it names another folder, show the app and ask.
8. **Leftovers of the move.** `rm -f "<home>/env-before-move"`.
9. **Report.** Tell the colleague what was removed, with the real paths.

## Uninstall («удали worklog»)

Every step is the colleague's to decide: say what it removes, ask, and skip what they decline. Read `jira.url` from `~/.config/worklog/profile.json` before step 4 deletes it. To remove only the clone left after the move to the program («удали старую копию worklog»), follow «Remove the old copy» in «Move to the program» instead.

Start with `~/.local/bin/worklog where --json` (on Windows in PowerShell `worklog where --json`) and follow one branch by its `mode`: `clone` — steps 1–6 below, and nothing of «Remove the program»; `program` — skip steps 1–6 and go straight to «Remove the program» below.

1. **Data.** `~/.local/bin/worklog data commit`, then ask whether to keep the data. Offer a copy: `cp -R "<clone>/data" ~/Documents/worklog-data-<YYYY-MM-DD>`. The copy keeps its own git; put it in place of `data/` of a new clone to get everything back. Go on only once this is answered.
2. **What points at the clone.** Ask the colleague to close the Worklog window, then `zsh "<clone>/scripts/uninstall.sh"`. It stops this clone's server and removes the skill and CLI links into the clone, `~/Applications/Worklog.app` when it is built from this clone with its link `~/Desktop/Worklog`, `~/Desktop/Worklog.app` when it is this clone's old launcher and the Warp tab files of agent runs; anything foreign stays. Show its output.
3. **Permissions.** Remove only what the install added and keep the rest of each file: the rule `Bash(~/.local/bin/worklog:*)` in `permissions.allow` of `~/.claude/settings.json`; the `<clone>/data` path in `writable_roots` of `~/.codex/config.toml`.
4. **Settings and secrets.** `rm -rf ~/.config/worklog` (machine settings, profile, Jira certificates), the transcription model from `~/.local/share/whisper/` if Worklog's integration downloaded it, `security delete-generic-password -s <name>` for `worklog-jira-p12`, `worklog-jira-token`, `worklog-talk-token`, `worklog-chat-token` and each `worklog-jenkins-<host>` (`security dump-keychain | grep '"worklog-'` lists the names without the values; a missing item is an error that changes nothing). The token itself stays valid in Jira until the colleague revokes the `worklog` token on `<jira.url>/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens`: say so.
5. **The clone.** Only on a clear yes after step 1: `rm -rf "<clone>"`. It takes `data/` with it.
6. **Report.** List what was removed, with the real paths. Say what stays for the colleague to remove by hand if they want: the «Автоматизация» permission of the terminal (System Settings → Privacy & Security → Automation), Worklog in System Settings → Notifications and Node, git, OpenSSL 3, ffmpeg or whisper-cpp if the install or an integration added them.

### Remove the program

The same questions as for the clone. `home` and `data` are those of `where`: `~/Library/Application Support/Worklog` on the Mac, `%LOCALAPPDATA%\Worklog` on Windows, with `data` inside unless `WORKLOG_DATA_DIR` moved it. The Mac `home` has a space: quote every path. On Windows run the commands in PowerShell, with `worklog` for the command.

1. **Data.** `~/.local/bin/worklog data commit` (on Windows `worklog data commit`; a snapshot copy), then offer a copy as for the clone: `cp -R "<data>" ~/Documents/worklog-data-<YYYY-MM-DD>`; on Windows `Copy-Item -Recurse "<data>" "$HOME\Documents\worklog-data-<YYYY-MM-DD>"`. Put it in place of `data` of a new install, with Worklog closed, to get everything back. Go on only once this is answered.
2. **Stop Worklog.** Ask the colleague to quit the window: ⌘Q on the Mac, «Выход» in the window's system menu on Windows. If `curl -s http://127.0.0.1:<port>/api/health` (on Windows `curl.exe`; `<port>` as in «Move to the program») still answers with a string `version`, stop its `pid`: `kill <pid>`, on Windows `taskkill /pid <pid> /f`.
3. **The app.**
   - Mac: the `Worklog.app` whose `plutil -extract WorklogMode raw -o - "<app>/Contents/Info.plist"` prints `program`: `~/Applications/Worklog.app` after a move from a clone, otherwise where the colleague put it, usually `/Applications/Worklog.app`. `rm -rf "<app>"`, and `rm ~/Desktop/Worklog` when it is a link to it. A clone or «Worklog (клон).app» left from the move goes with «Remove the old copy».
   - Windows: the colleague removes it in «Параметры → Приложения → Установленные приложения → Worklog → Удалить». The uninstaller removes `%LOCALAPPDATA%\Programs\Worklog` and the shortcuts only; the steps below remove the rest.
4. **Command and skills.** Only what points into `home`.
   - Mac: `find <link folders> -maxdepth 1 -type l -lname "<home>/*"` (`<link folders>` as in «Move to the program», each quoted) lists them; the same with `-delete` removes them.
   - Windows, the command folder `%USERPROFILE%\.local\bin` (`WORKLOG_BIN_DIR` if set). Each file by its own mark, as the program itself decides:
     - `worklog.exe` and `worklog-program.txt` together, while `worklog-program.txt` says `home=<home>`;
     - the Git Bash wrapper `worklog`, while its line 1 is `#!/bin/sh` and line 2 `# worklog-program <home>`;
     - an old `worklog.cmd`, while its line 2 is `rem worklog-program <home>`;
     - leftovers `worklog.exe.old-*` and `*.tmp-*` of these names, once ours are removed.
     Remove them with `Remove-Item -LiteralPath "<file>"`. Show anything else and leave it.
   - Windows, the skills: the junctions in `CLAUDE_SKILLS_DIR` (else `%USERPROFILE%\.claude\skills`) and `CODEX_SKILLS_DIR` (else `%USERPROFILE%\.agents\skills`) whose `(Get-Item "<path>").Target` lies in `<home>\skills`. Remove each with `cmd /c rmdir "<path>"`, which never touches the target; Windows PowerShell 5.1 `Remove-Item` on a junction may delete the target's files.
   - Windows, PATH: the program added the command folder to the user's PATH, expanded (`C:\Users\<name>\.local\bin`, not `%USERPROFILE%`). If the folder is now empty, offer to remove it and its PATH entry: the colleague does it in «Изменение переменных среды текущего пользователя» (`rundll32 sysdm.cpl,EditEnvironmentVariables`); never `setx`, which cuts PATH to 1024 characters. If anything else is in the folder (Claude Code puts its `claude.exe` there), leave both.
5. **Permissions, settings and secrets.** Steps 3 and 4 of the clone, with `<data>` in place of `<clone>/data`. On Windows `~/.config/worklog` is `"$HOME\.config\worklog"` (`Remove-Item -Recurse -Force -LiteralPath "$HOME\.config\worklog"`), and the secrets live in the Windows Credential Manager: `cmdkey /list | findstr worklog` shows which of the same names are there, and `& "<home>\bin\worklog-secrets.exe" delete <name>` removes each (exit code 1: no such entry). Do this before step 6: the helper lies in `<home>\bin`.
6. **The program folder.** Only on a clear yes after step 1: `rm -rf "<home>"`, on Windows `Remove-Item -Recurse -Force -LiteralPath "<home>"`. It holds the versions, `data` and its `snapshots`, `logs`, the Node copy in `runtime`, the command and the skills; on Windows also `bin` with `worklog.exe` and `worklog-secrets.exe`, and `shell` (the window's place and WebView2 data). A `data` outside `home` is asked about on its own.
7. **Report.** As step 6 of the clone. On Windows what stays is the PATH entry if it was kept, and Worklog's notifications in Settings → System → Notifications.

## Worklog does not work («worklog не работает»)

Run `doctor`, fix the `fail` lines from the top by their `fix`, run `doctor` again after each fix. If everything is `ok` but the problem stays, look at `<clone>/logs/server.log` and tell the colleague what you found.

In the program the logs are in `logs` of `home` (`where`): `server.log`, `launch.log` (the start of the window, the command and skill links it put or left), `update.log` and `update.json`.
- On Windows the logs are in `%LOCALAPPDATA%\Worklog\logs`. Run `worklog doctor` in a new PowerShell window (in Git Bash `~/.local/bin/worklog doctor`): a window opened before the install does not see the new PATH. If `worklog` is not found, run `& "$HOME\.local\bin\worklog.exe" doctor`, and `reg query HKCU\Environment /v Path` shows whether the expanded `C:\Users\<name>\.local\bin` is in the user's PATH; opening Worklog puts the command and PATH back.
- On Windows `port` names the program holding the port by `netstat` and `tasklist`; it cannot tell a hung Worklog from another program. Stop it with `taskkill /pid <pid> /f` only when `tasklist /fi "PID eq <pid>"` says `node.exe` and the colleague agrees.
- A Windows window that says «Не найден Microsoft Edge WebView2 Runtime» needs that Runtime: its link is in the window, then «Попробовать снова».
