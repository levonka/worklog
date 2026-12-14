# Готовая программа, часть 2: программа для мака Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Скачиваемый `Worklog.app` для мака (arm64 и x64) со встроенным Node и содержимым: сам разворачивает содержимое в папку программы, запускает сервер нужной версии, ставит команду `worklog` и навыки агентов; CI собирает его в выпуск рядом с содержимым.

**Architecture:** Вся логика запуска — на Node (`server/program-launch.ts`), чтобы её можно было тестировать и потом переиспользовать в окне Windows; Swift-окно в режиме программы только запускает встроенный Node с этим скриптом и показывает адрес, который тот напечатал. Запускальщик из встроенного содержимого разворачивает его и передаёт управление запускальщику текущей версии, так что обновления содержимого чинят и запуск. Команда `worklog` и навыки ставятся из папки программы и переставляются после каждого обновления.

**Tech Stack:** Node 24 (≥24.2), Swift/AppKit/WebKit (`swiftc`), zsh-скрипт сборки, GitHub Actions (macOS-раннер).

**Spec:** `docs/superpowers/specs/2026-12-14-installable-app-windows-design.md`. Контракты из части 1 — раздел «После итогового ревью» в `docs/superpowers/plans/2026-12-14-program-1-modes-releases.md`.

## Global Constraints

- Всё из Global Constraints части 1 (ничего о компании, без `as`, стираемый TS, тесты не трогают настоящие данные, профиль, env, порт 4317, связку ключей; коммиты одной строкой по-русски без трейлеров; полный набор четырёх команд — в конце пачки).
- Папка программы: `~/Library/Application Support/Worklog/` (`WORKLOG_HOME` перекрывает); `app/<версия>/`, `app/current`, `data/`, `snapshots/`, `logs/`, плюс новые `skills/` и `bin/`.
- Оболочка всегда пишет `app/current`, всегда передаёт серверу `WORKLOG_SHELL_VERSION`, `WORKLOG_INSTALL_MODE=program`, `WORKLOG_HOME`; не запускает сервер, пока `logs/update.json` в `running`; перезапускает работающий сервер, чья версия не совпадает с `app/current`; если версия из `app/current` не стартует — пробует другую полную версию из `app/`.
- Встроенный Node — официальный `node` ≥24.2 для своей архитектуры, проверенный по `SHASUMS256.txt` с nodejs.org.
- Ссылки: в программе — в браузер по умолчанию; в клоне — как сейчас, в Chrome; `WORKLOG_LINKS_BROWSER` (`system` | `chrome`) перекрывает.
- Чужое не трогать: ссылку `~/.local/bin/worklog` и ссылки навыков, указывающие на существующий клон или не на Worklog, программа не заменяет (переезд — часть 4).
- Выпуск: файлы оболочек — точно `Worklog-mac-arm64.zip`, `Worklog-mac-x64.zip`; версия оболочки = версия выпуска; подпись Apple нет — подпись ad hoc.
- Клон и его Swift-окно (`serve.sh`, `npm run launcher`) работают как раньше.

## Review Focus

1. Программа запущена прямо из «Загрузок» (App Translocation: путь пакета случайный и только для чтения) — содержимое разворачивается, запуск проходит (Task 1).
2. Два запуска подряд (двойной щелчок дважды, окно и CLI) — один сервер, одно развёртывание, без полуразвёрнутой папки (Task 1).
3. В момент запуска идёт обновление — второй сервер не стартует, окно дожидается нового (Task 1).
4. `~/.local/bin/worklog` и навыки уже указывают на живой клон (сопровождающий) — программа их не заменяет и говорит об этом в логе (Task 2).
5. Порт занят чужой программой — понятная ошибка в окне, без зависания (Task 1).

---

### Task 1: Запускальщик программы на Node

**Files:**
- Create: `server/program-launch.ts`, `server/program-launch-main.ts`, `server/program-launch.test.ts`
- Modify: `server/api.ts:75` (`/api/health` отдаёт `pid`), `server/env-file.ts` (`WORKLOG_LINKS_BROWSER`), `CLAUDE.md` (Layout)

**Interfaces:**
- Consumes: `programPaths`, `readCurrent`, `writeCurrent`, `versionDir`, `parseUpdateRun`, `VERSION_PATTERN`, `compareVersions`, `startServer`, `stopServer`, `healthy` (части 1).
- Produces:
  - `/api/health` → `{ ok, clients, version, pid }`.
  - `interface LaunchResult { url: string; links: 'system' | 'chrome' }`
  - `interface LaunchDeps { home: string; bundled: string; shellVersion: string; port: number; nodePath: string; env: NodeJS.ProcessEnv; health(port): Promise<{ version: string | null; pid: number } | null>; portBusy(port): Promise<boolean>; start(versionRoot: string): Promise<void>; stop(pid: number): Promise<void>; afterDeploy(version: string): Promise<void>; now(): Date; log(message: string): void }`
  - `deployBundled(paths, bundled: string): Promise<string>` — версия из `package.json` встроенного содержимого; копирует его в `app/<v>.next` → `app/<v>`, если `app/<v>` нет; пишет `app/current`, если его нет или он старше встроенной версии; возвращает версию; блокировка `<home>/launch.lock` (mkdir) на время развёртывания и запуска, ожидание чужой блокировки до 30 с, блокировка старше 2 мин считается брошенной.
  - `launchProgram(deps: LaunchDeps): Promise<LaunchResult>` — по шагам: развёртывание → `afterDeploy` (Task 2) → если `logs/update.json` в `running` и процесс жив — ждать здоровья сервера до `UPDATE_HEALTH_MS`*2 → если сервер отвечает версией `current` — готово → если отвечает другой версией — остановить по `pid` → если порт занят не Worklog — ошибка «Порт <p> занят другой программой» → запуск `app/<current>` и ожидание здоровья с нужной версией 10 с → не вышло — другая полная версия из `app/` (новейшая из остальных), `writeCurrent` её и запуск → не вышло — ошибка с последней строкой ошибки из `logs/server.log` (как `start_failure` в `scripts/serve.sh`).
  - `program-launch-main.ts`: `node server/program-launch-main.ts --bundled <dir> --shell-version <v> [--from-current]`; без `--from-current`, если `app/<current>` — другая версия и в ней есть `server/program-launch-main.ts`, после развёртывания запускает его с `--from-current` и печатает его вывод; печатает одну строку JSON `LaunchResult` в stdout, код 0; ошибка — текст в stderr, код 1. `links`: `WORKLOG_LINKS_BROWSER`, иначе `system`.

- [ ] **Step 1: Write the failing tests** (`program-launch.test.ts`, поддельные `health`/`start`/`stop`, настоящая файловая система во временной папке с пробелом и кириллицей; встроенное содержимое — папка с `package.json` `{ "version": "2026.12.20" }` и пустыми `server/main.ts`, `cli/worklog.ts`, `web/dist/web/browser/index.html`):

```ts
test('первый запуск: встроенное содержимое развёрнуто, current записан, сервер запущен', async t => { /* app/2026.12.20 есть, current = 2026.12.20, start(app/2026.12.20), результат { url: 'http://localhost:4398', links: 'system' } */ });
test('встроенное старше текущего — не понижаем', async t => { /* current 2026.12.25 (полная папка), встроено 2026.12.20 → current остаётся 2026.12.25 */ });
test('новая оболочка со встроенным новее — current переключается на встроенное', async t => { … });
test('встроенное лежит только для чтения (как из «Загрузок»)', async t => { /* chmod -R a-w на bundled → развёртывание проходит */ });
test('сервер уже отвечает версией current — второй не запускается', async t => { … });
test('сервер отвечает старой версией — остановлен по pid и запущен текущий', async t => { … });
test('идёт обновление — ждём, второй сервер не запускаем', async t => { /* update.json running с живым pid; health сначала null, потом версия → start не вызван */ });
test('current не стартует — запускается другая полная версия, current переписан', async t => { … });
test('порт занят чужой программой — понятная ошибка', async t => { … });
test('два запуска одновременно — одно развёртывание, один запуск сервера', async t => { /* Promise.all двух launchProgram с общим health-стабом → start вызван один раз, нет app/*.next */ });
test('/api/health отдаёт pid', async () => { /* в server/api.test.ts */ });
```

- [ ] **Step 2: Run** `node --test server/program-launch.test.ts server/api.test.ts` — FAIL.
- [ ] **Step 3: Implement.** Боевые `deps` в `program-launch-main.ts`: `health` — `GET http://127.0.0.1:<port>/api/health` с таймаутом 2 с; `portBusy` — пробное подключение; `start` — `startServer(versionRoot, logsDir, env)` из `server-process.ts` с env: `WORKLOG_INSTALL_MODE=program`, `WORKLOG_HOME`, `WORKLOG_SHELL_VERSION`, `PATH` с папкой Node впереди; `stop` — `stopServer(port, pid)`.
- [ ] **Step 4: Run** — PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `git commit -m "Программа: запускальщик на Node — развёртывание, выбор версии, запуск сервера"`

### Task 2: Команда `worklog` и навыки из программы

**Files:**
- Create: `server/program-links.ts`, `server/program-links.test.ts`
- Modify: `server/program-launch-main.ts` (`afterDeploy`), `server/update-program.ts` (после успешного обновления), `server/update-main.ts` (передать зависимость)

**Interfaces:**
- Consumes: `programPaths`, `readCurrent` (часть 1); `LaunchDeps.afterDeploy` (Task 1).
- Produces:
  - `interface LinkTargets { binDir: string; skillDirs: string[] }` и `linkTargets(env: NodeJS.ProcessEnv, home: string): LinkTargets` — `WORKLOG_BIN_DIR` или `~/.local/bin`; папки навыков — те же правила, что в `scripts/install-skills.sh` (`CLAUDE_SKILLS_DIR` или `~/.claude/skills`, если есть `~/.claude` или `WORKLOG_CLAUDE_BIN`; `CODEX_SKILLS_DIR` или `~/.agents/skills`, если есть `CODEX_HOME`/`~/.codex` или `WORKLOG_CODEX_BIN`).
  - `installProgramLinks(opts: { home: string; version: string; nodePath: string; targets: LinkTargets; log(message: string): void }): Promise<void>`:
    - `<home>/skills/` — копия `app/<version>/skills/` (через временную папку и `rename`);
    - `<home>/bin/worklog` — shell-скрипт (`#!/bin/sh`): `WORKLOG_INSTALL_MODE=program WORKLOG_HOME=<home> exec "<nodePath>" "<home>/app/$(cat "<home>/app/current")/cli/worklog.ts" "$@"`, права 755, пути в кавычках;
    - ссылки `<binDir>/worklog` → `<home>/bin/worklog` и `<skillDir>/<навык>` → `<home>/skills/<навык>`: ставятся, если места нет, ссылка уже наша (ведёт в `<home>`) или битая; существующая ссылка на другое место (клон) и чужой файл не трогаются — строка в лог «<имя>: оставляю, уже ведёт в <куда>»; наши ссылки на исчезнувшие навыки убираются.
  - Сбой любой ссылки не ломает запуск и обновление: только строка в лог.

- [ ] **Step 1: Write the failing tests:**

```ts
test('ставит команду и навыки в пустые папки', async t => { /* bin/worklog исполняемый, ссылка в binDir, ссылки навыков в обе skillDirs, <home>/skills — копия */ });
test('команда запускает cli текущей версии', async t => { /* nodePath — скрипт-заглушка, печатающий аргументы; после смены app/current вывод указывает на новую версию без переустановки */ });
test('ссылка на живой клон не заменяется', async t => { /* binDir/worklog → <tmp>/clone/bin/worklog (существует) → осталась, в логе «оставляю» */ });
test('битая или своя ссылка обновляется, чужой файл — нет', async t => { … });
test('навык исчез в новой версии — его ссылка убрана', async t => { … });
test('после обновления навыки переставлены', async t => { /* update-program.test: успешное обновление вызывает afterSwitch(версия) */ });
```

- [ ] **Step 2: Run** `node --test server/program-links.test.ts server/update-program.test.ts` — FAIL.
- [ ] **Step 3: Implement**; в `ProgramUpdateDeps` — `afterSwitch(version: string): Promise<void>`, вызывается после успешной проверки здоровья, его сбой только в лог.
- [ ] **Step 4: Run** — PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `git commit -m "Программа: команда worklog и навыки агентов из папки программы"`

### Task 3: Полоса «отдельное приложение» и выбор браузера для ссылок

**Files:**
- Modify: `server/app-bundle.ts`, `server/main.ts:169`, `server/config.ts` (`LINKS_BROWSER`), `server/api.test.ts` (или соседний тест `app-bundle`)

**Interfaces:**
- Produces: в режиме программы `GET /api/app` отвечает состоянием, при котором окно полосу «Worklog теперь отдельное приложение» не показывает (выбрать существующее значение `AppBundleState`, которое уже её прячет, или `ours`), `POST /api/app/open` — 409 «Это и есть программа Worklog»; `scripts/build-launcher.sh` в режиме программы не вызывается никогда. `LINKS_BROWSER: 'system' | 'chrome'` — `WORKLOG_LINKS_BROWSER`, иначе `chrome` в клоне и `system` в программе (`program-launch-main.ts` берёт его отсюда).

- [ ] **Step 1: Write the failing tests:** программа → `GET /api/app` прячет полосу, `POST /api/app/open` — 409 и сборка не запускалась; клон — как раньше; `LINKS_BROWSER` по режиму и с перекрытием.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Программа: без сборки приложения из клона, ссылки в браузер по умолчанию"`

### Task 4: Swift-окно в режиме программы

**Files:**
- Modify: `launcher/Worklog.swift`, `scripts/build-launcher.sh`, `scripts/build-launcher.test.ts`, `CLAUDE.md` (launcher)

**Interfaces:**
- Consumes: `program-launch-main.ts` (Task 1): аргументы, строка JSON `{ url, links }` или stderr и код 1.
- Produces:
  - Info.plist программы: `WorklogMode` = `program`, `WorklogShellVersion` = `<версия>`, без `WorklogRoot`; встроенное — `Contents/Resources/node/bin/node` и `Contents/Resources/content/`.
  - `scripts/build-launcher.sh --program --arch <arm64|x86_64> --node <путь к бинарю node> --content <папка содержимого> --version <версия> --out <папка>` — собирает `<out>/Worklog.app` (не в `~/Applications`, без ссылки на рабочем столе, без замены чужого), `swiftc -target <arch>-apple-macos14.0`, иконка как сейчас, `codesign --force -s -` на пакет; проверка `codesign --verify --strict` в конце. Без `--program` — поведение прежнее.
  - Swift: в режиме программы `startServer` запускает `Resources/node/bin/node Resources/content/server/program-launch-main.ts --bundled <Resources/content> --shell-version <WorklogShellVersion>`, окружение процесса — своё плюс ничего не теряет (переменные `WORKLOG_*` из окружения программы проходят), разбирает JSON; `openOutside`: `links == "chrome"` и Chrome установлен — в Chrome, иначе `NSWorkspace.shared.open(url)`. В режиме клона — прежний `serve.sh` и Chrome. Текст ошибки «Не найдена папка Worklog…» — только для клона.

- [ ] **Step 1: Write the failing tests** в `scripts/build-launcher.test.ts` (только macOS, `{ skip: MAC_ONLY }`, `WORKLOG_SWIFTC` — заглушка, как в соседних тестах): `--program` кладёт `Resources/node/bin/node` (исполняемый), `Resources/content/server/program-launch-main.ts`, ключи `WorklogMode`/`WorklogShellVersion` в Info.plist, нет `WorklogRoot`; в `~/Applications` и на рабочем столе ничего не появилось; без обязательного аргумента — код 1 и понятный текст. Swift — компиляция настоящим `swiftc` в одном тесте (`swiftc -typecheck launcher/Worklog.swift`).
- [ ] **Step 2: Run** `node --test scripts/build-launcher.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Программа для мака: Swift-окно со встроенным Node и содержимым"`

### Task 5: Встроенный Node для сборки

**Files:**
- Create: `scripts/fetch-node.ts`, `scripts/fetch-node.test.ts`
- Modify: `package.json` (`"worklogNode": "<точная версия 24.x ≥24.2>"`, скрипт `node:fetch`), `.gitignore` (`/release/`, если папка загрузки там)

**Interfaces:**
- Produces: `fetchNode(opts: { version: string; platform: 'darwin' | 'win'; arch: 'arm64' | 'x64'; outDir: string; fetchBytes(url: string): Promise<Buffer> }): Promise<string>` — скачивает `https://nodejs.org/dist/v<версия>/SHASUMS256.txt` и архив (`node-v<v>-darwin-<arch>.tar.gz`; `win-x64` — `.zip`, для части 3), сверяет SHA-256 со строкой из `SHASUMS256.txt`, распаковывает только бинарь (`bin/node` / `node.exe`) и `LICENSE` в `<outDir>/node-<platform>-<arch>/`, возвращает путь к бинарю. Версия не ниже 24.2, иначе ошибка.

- [ ] **Step 1: Write the failing tests** (поддельный `fetchBytes`, маленький настоящий tar.gz, собранный в тесте): верная сумма — бинарь на месте и исполняемый; неверная сумма — ошибка «сумма не сошлась», ничего не распаковано; файла нет в `SHASUMS256.txt` — ошибка; версия `24.1.0` — ошибка.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Программа: встроенный Node, проверенный по суммам nodejs.org"`

### Task 6: Программа для мака в выпуске

**Files:**
- Create: `scripts/build-program-mac.ts`, `scripts/build-program-mac.test.ts`
- Modify: `.github/workflows/release.yml`, `scripts/release-manifest.test.ts` (текст сценария), `package.json` (скрипт `program:mac`), `CLAUDE.md` («Выпуски»)

**Interfaces:**
- Consumes: `buildContent` (часть 1), `fetchNode` (Task 5), `build-launcher.sh --program` (Task 4), `SHELL_FILES` в `release-manifest.ts` (часть 1).
- Produces: `npm run program:mac -- <версия> <arm64|x64>` — распаковывает `release/worklog-content-<версия>.tar.gz` во временную папку (встроенное содержимое = содержимое выпуска байт в байт), берёт Node из `fetchNode`, собирает `Worklog.app` и упаковывает `release/Worklog-mac-<arch>.zip` через `ditto -c -k --sequesterRsrc --keepParent`. В `release.yml`: задача `build` (macOS) после `npm run content` собирает обе архитектуры, кладёт zip в артефакт; `COPYFILE_DISABLE=1` на шаге содержимого; задача `sign-publish` скачивает артефакт в `${{ runner.temp }}` и передаёт оба zip в манифест (`shells`), загружает их в выпуск. Пробный запуск (`workflow_dispatch`) — так же, без публикации.

- [ ] **Step 1: Write the failing tests:** `build-program-mac.test.ts` (только macOS; заглушки `fetchNode` и сборки) — zip называется `Worklog-mac-<arch>.zip`, внутри `Worklog.app/Contents/Resources/content/package.json` с версией выпуска; неверная архитектура — ошибка. `release-manifest.test.ts`: в сценарии `COPYFILE_DISABLE=1`, артефакт в `runner.temp`, оба zip в загрузке и в манифесте, `program:mac` для `arm64` и `x64`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; `scripts/check-leaks.sh` — чисто.
- [ ] **Step 5: Commit** `git commit -m "Выпуски: программа для мака обеих архитектур"`

### Task 7: Проверка пачки целиком

**Files:** нет новых, кроме правок по найденному.

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — всё зелёное.
- [ ] **Step 2:** Собрать программу для своей архитектуры: `npm run content -- 2026.12.20`, `npm run program:mac -- 2026.12.20 <arch>`; распаковать zip во временную папку.
- [ ] **Step 3:** Запустить `open --env WORKLOG_HOME="<tmp>/Мой Worklog" --env WORKLOG_PORT=4398 --env WORKLOG_BIN_DIR=<tmp>/bin --env CLAUDE_SKILLS_DIR=<tmp>/claude-skills --env CODEX_SKILLS_DIR=<tmp>/codex-skills --env WORKLOG_ENV_FILE=/nonexistent --env WORKLOG_PROFILE=/nonexistent --env WORKLOG_UPDATE_CHECK=off <tmp>/Worklog.app`; проверить: `/api/health` на 4398 отвечает `version: 2026.12.20`; `app/current` = `2026.12.20`; `<tmp>/bin/worklog doctor` отвечает; навыки в обеих папках; окно открылось — снимок экрана окна (`screencapture -l <id окна>` или через computer-use) приложить к отчёту.
- [ ] **Step 4:** Вид ссылки «Скачать новый Worklog» (отложено из части 1): `npm run demo`, открыть в браузере через chrome-devtools, подменить ответ `GET /api/update` на `{ check: 'new-shell', page: 'https://example.com/r', version: '2026.12.20', run: null }` (перехват `fetch` в странице), снимок вкладок — кнопка выглядит как соседние; затем — что обычная «Обновить Worklog» не сдвинулась (`check: 'available'`).
- [ ] **Step 5:** Остановить только свои процессы (сервер на 4398 по pid, окно программы, демо). Записать «Итог пачки 2» в конец плана.

## Итог пачки 2

Сделано (`f09bf43..a973027`): запускальщик программы на Node (`server/program-launch.ts`: блокировка с pid, ожидание идущего обновления, развёртывание встроенного содержимого через `app/<версия>.next` даже из пакета только для чтения, передача запуска запускальщику `app/<current>`, остановка сервера другой версии, запасная полная версия без смены `current`), команда `worklog` и навыки агентов из папки программы (`server/program-links.ts`: `<home>/bin/worklog` на копии Node в `<home>/runtime/node-<версия оболочки>/`, ссылки в живой клон и чужие файлы не заменяются), программа без сборки приложения из клона и с ссылками в браузер по умолчанию, `doctor` без проверок swiftc, приложения и Chrome, Swift-окно в режиме программы (`build-launcher.sh --program`, свой bundle id `local.worklog.program`, подпись ad hoc), встроенный Node, проверенный по `SHASUMS256.txt` и закреплённым суммам в `package.json`, `npm run program:mac` и обе архитектуры в `release.yml`. Полный набор зелёный: `npm test` 1219, `test:web` 676, typecheck, build.

Исправлено при проверке:
- `c82cccf`: `doctor` в программе считал команду и навыки чужими («не из этого клона»), потому что сверял ссылки с папкой версии, а не с папкой программы; теперь сверяет с `<home>/bin/worklog` и `<home>/skills`, совет при пропаже — открыть программу Worklog.
- `a973027`: тест запускальщика запускал настоящий `program-launch-main.ts` без `WORKLOG_BIN_DIR`, `CLAUDE_SKILLS_DIR`, `CODEX_SKILLS_DIR` и `HOME`, и каждый `npm test` ставил `~/.local/bin/worklog` сопровождающего на временную папку теста (навыки остались: они вели в живой клон). Теперь всё уходит во временную папку, тест заодно проверяет, что `afterDeploy` ставит команду и навыки. Саму ссылку `~/.local/bin/worklog` сопровождающий возвращает сам: `npm run skills` в клоне.

Проверка на собранной программе (`npm run content -- 2026.12.20`, `npm run program:mac -- 2026.12.20 arm64`, zip распакован `ditto` во временную папку, `open --env …` с `WORKLOG_HOME=…/Мой Worklog`, порт 4398):
- Скачанная из браузера (`com.apple.quarantine` на всех файлах): Gatekeeper не дал запустить — «Файл «Worklog» не был открыт», «Переместить в Корзину» / «Готово»; процесс остановлен системой, папка программы не создана. Так и задумано спекой (подпись ad hoc, первый запуск — «Всё равно открыть» в настройках конфиденциальности). Второй запуск такой копии шёл уже из App Translocation и тоже ждал диалога.
- Без карантина: окно открылось с экскурсией; `/api/health` — `version: 2026.12.20`; `app/current` — `2026.12.20`; `launch.log` — «Запускаю версию 2026.12.20», «Готово»; навыки — ссылками в `<home>/skills` в обеих папках агентов; `bin/worklog` — ссылка на `<home>/bin/worklog`; `worklog doctor` из оболочки отвечает (Node из `runtime/node-2026.12.20`), после исправления `skills` и `cli` — ✓.
- Повторный `open` при открытом окне и два параллельных запуска запускальщика из оболочки: один сервер (тот же pid), одна версия в `app/`, без `.next`, в логе «Сервер версии 2026.12.20 уже работает».
- Карантин и Node команды: встроенный Node подписан Developer ID фонда Node.js и нотаризован (`codesign --test-requirement="=notarized"`), а `copyFile` при копировании в `runtime/` карантин не переносит (у копии только `com.apple.provenance`) — команда в терминале после «Всё равно открыть» карантином не заблокируется.
- Кнопка «Скачать новый Worklog» в демо с подменённым `GET /api/update`: в строке вкладок справа от «2 на фоне», та же высота 24, отступы, радиус и цвет, что у «Обновить Worklog» (`check: 'available'`); правый край обеих кнопок совпадает.
- Приложение клона и сервер на 4317 не тронуты.

Не проверено:
- Запуск скачанной копии после «Всё равно открыть»: нажимать системный диалог безопасности при проверке нельзя — развёртывание из App Translocation и `xattr` на `runtime/node-*` в этом случае проверены только косвенно (нотаризация Node, копирование без карантина).
- Сборка и запуск x64 (собиралась только arm64), выпуск на CI.
- Уведомления программы (из временной папки они не работают), занятый чужой программой порт и запуск во время обновления — только тестами.
- При запуске в фоне (Stage Manager) окно программы осталось миниатюрой сбоку, пока его не вывели вперёд; поведение окна клона не сравнивалось.

Отложено (мелочи ревью):
- Запускальщик: `cp` без `verbatimSymlinks`; `lsof` без таймаута и `-nP`; запуск возвращается во время загрузки обновления (окно переподключается к перезапущенному серверу); гонка новой оболочки с проверкой здоровья обновления; снятие блокировки по таймауту передачи — чтение и удаление не атомарны, блокировка без pid живёт до 2 минут, ожидание обновления на обычном пути дважды.
- Команда и навыки: проверка `~/.claude` и `~/.codex` через `existsSync`, а в скрипте через `-d`; `/bin/sh` как dash не проверен; одновременные `afterDeploy` и `afterSwitch` могут оставить `.old-*` и поменять навыки местами; копия Node проверяется только по наличию; `runtime` чистится до записи команды; две `.app` разных версий копируют Node друг за другом; `runtime/.node-*.tmp-*` не подметаются; `app/current` из одних пробелов.
- Прочее: отказ в `app-bundle` проверяется дважды; `README.md` описывает сборку приложения без оговорки о режиме (часть 4); `CFBundleVersion` всегда 1; `--update` только первым аргументом; замена готового архива — `rm` и `rename`, не атомарно; нет теста, что 24.10 > 24.2; без `worklogNode` — невнятная ошибка, нестроковые суммы молча отбрасываются; Node скачивается заново на каждую архитектуру; простой `unzip` показывает `__MACOSX/` (обновлятор оболочки должен распаковывать `ditto -x -k`); в манифесте нет размера файла.

## После итогового ревью

Исправлено (`0b127a2`, `bdfa86c`, `4cc1040`): сервер, обновление и перезапуск работают на копии Node из `runtime/` (не на Node внутри приложения, которое могут перенести или удалить), при сбое копии — Node оболочки; старые копии убираются только после записи команды; ссылки после обновления ставятся под блокировкой запуска; блокировку живого процесса не снимают по возрасту; сборка программы проверяет обязательные файлы содержимого; `CFBundleVersion` — версия выпуска; `serve.sh` клона не цепляется к установленной программе на том же порту. Полный набор: `npm test` 1227, `test:web` 676, typecheck, build.

Первым делом в пачке 3:
- запасной Node при запуске обновления и перезапуска: если Node работающего сервера уже убран (запустили оболочку другой версии), брать уцелевшую копию из `runtime/`;
- блокировке живого процесса — запасной срок 10 минут (pid может достаться чужому процессу);
- шов по платформам в `program-links.ts`: команда (`worklog.cmd` и PATH на Windows), ссылки навыков (junction вместо symlink, без `rename` поверх), раскладка `runtime` (`node.exe` в корне); `windowsHide` также у запуска в `handOff`.

Перед первым тегом с программой: запуск скачанной копии после «Всё равно открыть» (атрибуты копии Node, `worklog` из терминала); пробный запуск выпуска (`workflow_dispatch`) — в нём впервые собирается x64; будущий обновлятель оболочки распаковывает zip через `ditto -x -k`, не `unzip`.
