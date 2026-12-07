# Worklog

A personal local work tracker: directions (groups of Jira tickets, links and an event feed) on a status board, a continuous todo list, quick links, the daily stand-up note, history and a knowledge base. One user per machine, macOS, one window kept open all day: the app `~/Applications/Worklog.app` (a Swift wrapper around WKWebView), or a Chrome `--app` window where it is not built. Data is stored only on the machine; the network traffic (Jira reads, `git` to GitLab, the prompts handed to the chosen agent) is listed in `README.md`, «Что уходит с машины», and nothing beyond it is allowed. Everything about a company (Jira, projects, branches, stands, GitLab, sidebar links) comes from its profile; without one Worklog is a plain tracker.

Talk to the user in Russian.

## Read first

- Spec: `docs/specs/worklog.md` — goals, anti-goals, behaviour, data model.
- Installing, updating and repairing: `INSTALL.md` (written for an agent) and `worklog doctor`.
- Visual reference: the app itself.

## Working from another folder

Sessions usually start in the user's work project, where this file is not loaded. When changing Worklog from such a session: the clone is where `~/.local/bin/worklog` points (`readlink` gives `<clone>/bin/worklog`); run commands as `cd <clone> && …`, use absolute paths, and never touch the work project. Its rules do not apply here; the rules below do.

## Layout

- `shared/model.ts` — the only model file, no imports; used by server, CLI and web (`@worklog/model`). Types, `as const` arrays, pure functions.
- `server/` — `node:http` on 127.0.0.1:4317: `store.ts` (mkdir lock + atomic writes; dailies and the daily draft too), `sessions.ts` (reads Claude Code transcripts), `summarizer.ts` (prompt + `claude -p` or `codex exec`), `daily.ts` (runs the summary in the background), `api.ts`, `http.ts` (Host and Content-Type checks), `live.ts` (SSE `/api/live` + idle shutdown), `static.ts` (serves `web/dist/web/browser` from disk), `main.ts`, `config.ts` (settings).
- `server/config.ts` — every setting comes from the environment, then `~/.config/worklog/env` (`WORKLOG_ENV_FILE`, read by `server/env-file.ts`: `WORKLOG_NAME=value` lines, names in `SETTINGS`), then a default: node, the project folder (no default: without it opening files, the agent and MR links are off), `claude`, terminal (`warp`/`iterm`/`terminal`), editor (`jetbrains`/`vscode`/`cursor`, or `none`: note file links do not open), Jira (`WORKLOG_JIRA=off` puts it off: no poller, `doctor` skips its checks). The shell scripts read the same file through `scripts/settings.sh` (`worklog_setting NAME`): node, the port, which agents are set.
- `server/profile.ts` — loads the company profile `~/.config/worklog/profile.json` (`WORKLOG_PROFILE`): Jira, projects and their platform labels, branch format, segments, stand/build/Storybook templates, GitLab, link hosts, starter links. Its type and `parseProfile` live in the model; every function that needs the company takes `profile: Profile | null`. `Store` gets it in its options, the frontend from `GET /api/profile` through `ProfileStore`.
- Repeating todos: rules in `data/repeats.json`, applied by the server every 5 minutes and by `state`/`todo list`.
- `server/note-file.ts` — knowledge notes as `data/notes/<id>.md` (JSON-valued metadata between `---`, then the body; `parseFrontMatter` is shared with `server/call-file.ts`, calls as `data/calls/<id>.md` with the transcript as the body); `server/code-files.ts` — broken-file check and opening a file in the chosen editor on its line (`POST /api/open-file`; JetBrains `--line`, VS Code and Cursor `--goto`).
- `server/agent-launch.ts` — an agent run: the prompt in `data/runs/<id>.md`, then the chosen terminal: Warp through a tab config in `~/.warp/tab_configs/worklog-run-<id>.toml` and `open warp://tab_config/…`, iTerm2 and Terminal.app through `osascript` with the command as an argument (macOS asks once for the Automation permission); `GET /api/agent/launcher` tells the window which terminal and folder; the branch check (`git show-ref` in the project folder). `server/worktree.ts` — the run's git worktree beside the project folder (`<folder>-<branch's last segment>`, the base branch detached as `<folder>-<base>-<run id>` from a fetched `origin/<base>`, a branch already checked out is reused, `node_modules` linked); tabs and integration runs start in the project folder itself. The prompt itself is `agentPrompt` in the model.
- Colleagues: `data/colleagues.json`, `data/agreements.json` and `data/calls/`; a mention is `@[Имя](id)` inside any text (`parseMentions`/`renderMentions` in the model): the CLI takes and prints `@Полное Имя`, the daily and the agent prompt get the plain name; a colleague's history is `colleagueHistory` in the model, never stored. `server/resolve-colleague.ts` — a colleague by id or name; `server/transcribe.ts` — `call transcribe`: ffmpeg + whisper.cpp from optional settings (`WORKLOG_WHISPER_*`, `WORKLOG_FFMPEG_BIN`), not part of the installation or `doctor`. Calls in detail: blocks, series, unread and promises are pure functions in the model (`callSeries`, `isCallUnread`, `promisesOf`, `callMatches`); `server/call-frames.ts` — `call frames` candidates and importing a frame into `data/calls/<id>/` (same ffmpeg); `server/call-frame-http.ts` — `GET /api/call-frame` for the window; `web/src/app/calls/` — the «Созвоны» page (`wl-calls-view`), the call card shared with the feed and the colleague history (`wl-call-card`), the frame overlay; `core/call-nav.ts` opens a call from anywhere. `server/talk.ts` — `call talk`: a Kontur Talk recording, its summary chapters and its transcript with the speakers' names, read with the user's personal key (keychain `worklog-talk-token`) from the space set on the «Интеграции» page (`WORKLOG_TALK_URL`); the key goes to no other address. A transcript downloaded from Talk is recognised by `call add|edit --transcript` (`talkTranscript` in the model). `server/chat.ts` — `chat history`: a Rocket.Chat conversation (direct, channel or group of the chat set on the «Интеграции» page, `WORKLOG_CHAT_URL` and `WORKLOG_CHAT_USER`) as a file for the agent, read with the user's personal token (keychain `worklog-chat-token`), and the profile of a login for `colleague add|edit --from-chat`; the colleague's `chatReadAt` mark moves only with `--mark-read`; the token goes to no other address. `server/chat-app.ts` — `GET /api/chat-app` and `POST /api/chat-app/open`: a link to a conversation (`chatAppLink` in the model) goes to the Rocket.Chat app through `open rocketchat://…` when it is installed; the window's `web/src/app/core/chat-app.ts` catches the plain click on such a link.
- `server/chrome-tabs.ts` — reads open Chrome tabs from the profile's SNSS session file (`worklog tabs`).
- `server/jira.ts` — the Jira client (client certificate `.p12` if the profile asks for one + personal token from the keychain, `GET /rest/api/2/search` for status and Segment, `/myself` for `doctor`); `server/jira-poller.ts` — polls every 5 minutes and on `POST /api/jira/refresh`, keeps the Jira state in memory (`GET /api/jira`), writes statuses through `Store.applyJira`. Stand and build links of a branch are pure functions in the model (`envUrl`, `envSegments`, `envCopyText`). `server/merge-requests.ts` — `git ls-remote origin` in the project folder by the base branches' prefixes: each base, its child branches (`isChildBranch` in the model) and their MRs (MR head = branch head). `server/branches.ts` — scans them with the Jira poll and refresh, keeps them in memory (`GET /api/branches`, with the checked-out branch), adds «MR !N» links through `Store.applyMergeRequests`, and checks out a found branch (`POST /api/branches/checkout`, `git switch`, a fetch first when it is not local).
- `cli/` + `bin/worklog` — CLI used by Claude sessions; commands are in `README.md`. `cli/setup.ts` holds `config set` and `doctor`, which never import `server/config.ts` up front, so they work while the env file is broken.
- Agents: `server/agents.ts` resolves the main agent and the installed ones (`WORKLOG_AGENT`, `WORKLOG_CLAUDE_BIN`, `WORKLOG_CODEX_BIN`); `server/codex-sessions.ts` reads Codex rollouts for the daily next to `sessions.ts` (Claude); `summarizer.ts` runs `claude -p` or `codex exec`; the agent window offers both when both are installed. `AGENTS.md` is a link to this file.
- Installation and removal: `INSTALL.md` and the `worklog-setup` skill; `scripts/uninstall.sh` removes only what points at the clone (its server, skill and CLI links, its launcher, Warp run tabs), the rest the agent removes after asking. `server/doctor.ts` — `worklog doctor` checks with injected probes; `server/profile-source.ts` — `profile fetch|update` (a GitLab file over SSH or a full path); `server/data-git.ts` — `data/` as its own git repository (`data init|commit`).
- Self-update: `server/update-check.ts` fetches the clone's tracked branch on start and every 6 hours and tells the window `none`/`available`/`local-changes`; `server/update-routes.ts` — `GET|POST /api/update`, `POST /api/update/check`, `DELETE /api/update/run`; `server/update-main.ts` (detached, started by the server) runs the steps of `server/update-run.ts`, restarts the server and rolls back on any failure, the run in `logs/update.json`. `WORKLOG_UPDATE_CHECK=off` turns it off (tests, the demo). In the window: `web/src/app/update/` — `UpdateStore`, the `wl-update-button` in the tab bar, the scroll kept across the reload.
- `skills/` — Claude Code skills (`worklog-update`, `worklog-chrome-tabs`, `worklog-notes`, `worklog-calls`, `worklog`, `worklog-setup`), linked into `~/.claude/skills/` and `~/.agents/skills/` (Codex) by `npm run skills` (`scripts/install-skills.sh`), which also links `~/.local/bin/worklog` to `bin/worklog`. The skills and the agent prompt call the CLI only as `~/.local/bin/worklog …`, so one permission rule covers them wherever the clone lies. `worklog` is `/worklog` (`$worklog` in Codex) at the end of a session, invoked by the user only (`disable-model-invocation`, and `agents/openai.yaml` for Codex).
- `web/` — Angular 22 (zoneless, standalone, signals, Vitest). This file overrides the generated `web/CLAUDE.md`: keep explicit `ChangeDetectionStrategy.OnPush` and `@Injectable({ providedIn: 'root' })`.
- «Что нового»: the releases are `shared/whats-new.ts` (`@worklog/whats-new` in `web/`; no imports, `scripts/whats-new.test.ts` checks them and their pictures), the pictures `web/public/whats-new/<release id>/*.png`; `web/src/app/whats-new/` — `WhatsNewStore` (started by the root with `autoShow()`; on a new install it marks the releases seen in `onboarding.json` without a window), the `wl-whats-new` window and the sidebar item.
- `web/src/app/focus/` — the current todo and its pomodoros: `FocusStore` (the countdown, the phase ends the window saw, the window title), `FocusSignal` (Web Audio chime and the Chrome notification), the `wl-focus-pill` in the tab bar with its bubble. The state is `data/focus.json`, outside undo: only `POST /api/focus` and the server's timer (`server/app.ts`) write it; the phase changes are `advanceFocus` in the model, so a done or deleted todo stops being current without a write.
- `web/src/app/background/` — `wl-background-pill` in the tab bar: todos marked «на фоне» (`Todo.backgroundSince`, set by `PATCH /api/todos/:id` `{ background }`, cleared when done) and running agents, with a bubble to take them off.
- `web/src/app/agent/` — the task window (`wl-agent-sheet`, a native `<dialog>` opened through `AgentSheet`) and the «агент работает» time.
- `web/src/app/onboarding/` — the first-run tour (`Tour` service, steps in `tour-steps.ts`, the `wl-tour` overlay, the `wl-tour-demo` drag animations), «Первые шаги» as a button in the bottom right corner of `.rt__main` (it sets `--wl-corner-room`, which the screens' scrolls add to their bottom padding) and the `wl-prompt` copy row; the example direction and the onboarding state live in the model and `server/store.ts`.
- `web/src/app/chrome-tabs/` — «Разобрать вкладки Chrome» at the bottom of the sidebar: a fixed bubble with the phrase and the launch of the directionless `tabs` run.
- `web/src/app/daily/` — the Дейлик screen; `web/src/app/history/` — История; `web/src/app/done/` — Сделано (done directions by month); `web/src/app/knowledge/` — Знания and a direction's notes; `rich-text/` and `link-description/` are shared by notes and link descriptions.
- `launcher/` — the app: `Worklog.swift` (window, menu, links to Chrome, `window.Notification` backed by macOS notifications, the `WorklogApp` mark in the user agent; `WORKLOG_APP_URL` in its environment loads that address instead of starting the server — for checks on the demo) and `icon.png`. `scripts/build-launcher.sh [--update]` builds `~/Applications/Worklog.app` (`WORKLOG_APP_DIR`, `WORKLOG_SWIFTC` for tests) with the clone path and the sources' hash in `Info.plist`, skips an unchanged build, replaces only a bundle of its own, removes the Desktop applet of earlier versions and puts the link `~/Desktop/Worklog` (not with `--update`). Notifications work only from a registered place such as `~/Applications`, not from a temporary folder. `scripts/serve.sh` starts the server if needed and prints the window address (any version of the app runs it: keep its contract). `scripts/start.sh` — the Chrome fallback: `serve.sh`, then raises or opens the Chrome window. `server/app-bundle.ts` — `GET /api/app` and `POST /api/app/open` for the «Worklog теперь отдельное приложение» strip (`web/src/app/app-bundle/`). `scripts/check-leaks.sh` — the leak check (see Rules).
- `data/` — **the user's real data**, its own git repository, ignored by this one.

## Rules

- **Nothing about a company or a person** in code, tests, docs, file names or commit messages: no domains, addresses, ticket keys, project, platform or segment names, Jira workflow, colleagues' names, user paths. All of it lives in the company profile; tests use `TEST_PROFILE` (`shared/test-profile.ts`, `@worklog/test-profile` in `web/`), `example.com` and invented names. On the maintainer's machine `scripts/check-leaks.sh` checks this against a private list (`~/.config/worklog/denylist`) as git hooks; without the list it is skipped.
- Jira secrets live only in `~/.config/worklog/` and the keychain; never in `data/`, logs, API answers, `doctor` output or error texts. Tests never reach the real Jira: they pass a fake `JiraFetch`/`JiraRequest`, and anything that spawns `server/main.ts` sets `WORKLOG_JIRA_P12` to a missing file.
- Tests never read the real profile or machine settings: anything that spawns `server/main.ts`, the CLI or a script sets `WORKLOG_PROFILE` and `WORKLOG_ENV_FILE` to a test file or a missing path, and `CLAUDE_SKILLS_DIR`/`WORKLOG_BIN_DIR` when it looks at skills.
- Never write test data into `data/`. Tests and manual checks use `WORKLOG_DATA_DIR=$(mktemp -d)` and a port other than 4317 (`WORKLOG_PORT`). Checks of the agent launch also set `WORKLOG_OPEN_BIN` to a recorder unless a real terminal tab is wanted. Data changes the user asks for go through `bin/worklog`, not hand edits.
- Port 4317 is the live app. Restart it only as described below.
- Server/CLI TypeScript: erasable syntax only (no enum, namespace, parameter properties), `.ts` import extensions, `import type` for types.
- No `as` casts (`as const` is fine); derive union types from `as const` arrays.
- Angular: standalone, OnPush, `inject()` fields above the fields that use them, signals, selector prefix `wl`.
- CSS: classic BEM. Host class `wl-<name>`; inner elements use the abbreviation (`direction-card` → `dc__title`); modifiers `_mod`, always with the base class; flat SCSS selectors. Colours and sizes from the `--wl-*` tokens in `web/src/styles.scss`.
- Look: native macOS, like Apple's own apps; light and dark via `prefers-color-scheme`.
- UI copy in Russian. Statuses: В работе, Жду, В мерж реквесте, Тестирование, Ждёт релиза, Отложено, Готово; Жду and Отложено are marks over a stage, which comes from Jira for directions with tickets in the profile's projects.
- No external network requests from the frontend (no CDN fonts, no favicon services). External links: `<a target="_blank" rel="noopener">`.
- Texts the app produces for other people (daily text, events, Jira/MR) never mention AI, Claude or agents.
- A new version that changes the data format converts old data when the server starts; `worklog data commit` before an update keeps the snapshot.
- Minimal comments: one short line only where the code cannot say it.
- Test first: write the failing test, watch it fail, then implement.
- A change the user will notice comes with a «Что нового» item in `shared/whats-new.ts` (a new release on top, id `YYYY-MM-DD`) and its picture from `npm run demo`: 2x, 1080 px wide, up to 580 px tall (the frame of the window) and 300 KB, invented data only. Fixes without new behaviour get none.

## Commands

- `npm test` — shared, server, CLI, scripts (`node --test`)
- `npm run typecheck`
- `npm run test:web` — Angular (Vitest)
- `npm run build` — frontend into `web/dist`

Run all four before committing.

`npm run demo` — the app on invented data (`scripts/demo-data.ts`) in a temporary folder on port 4399, for screenshots and manual checks; `docs/screenshot.png` is taken from it.

## Applying a change to the running app

- Frontend change: `npm run build`, then ask the user to press ⌘R in the Worklog window. The server reads `web/dist` from disk on every request.
- Server or shared-model change: restart the server, but only if something listens on 4317 (otherwise the next double-click starts the new code):

  ```bash
  kill $(lsof -tiTCP:4317 -sTCP:LISTEN) 2>/dev/null
  mkdir -p logs
  nohup "$(sed -n 's/^WORKLOG_NODE=//p' ~/.config/worklog/env | tail -1)" server/main.ts >>logs/server.log 2>&1 </dev/null &
  ```

  The open window reconnects by itself and reloads the data. Do not use `scripts/start.sh` for this: right after a restart no window is connected yet, so it would open a second one.
- App change (`launcher/`): `npm run launcher` rebuilds `~/Applications/Worklog.app`; the running app takes it after ⌘Q and a new start. Manual checks: build into another folder under `~/Applications` with `HOME` set to a temporary one (or the user's Desktop applet goes), then `open --env WORKLOG_APP_URL=http://127.0.0.1:4399 <app>` on `npm run demo`.

## Git

- `origin` is the public repository on GitHub. Work directly on `main`, no feature branches. Push only when the user asks.
- Commit messages: one short line in Russian, no `Co-Authored-By` or any other trailer, no AI mentions. They are public: the leak rule applies to them too.
- On the maintainer's machine `pre-commit` and `commit-msg` hooks run `scripts/check-leaks.sh`; never bypass them (`--no-verify`).
- `data/` is not part of this repository. Snapshots of it: the server's daily one (`snapshotData`) and `worklog data commit`.
