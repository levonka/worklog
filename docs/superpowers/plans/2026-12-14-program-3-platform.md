# Готовая программа, часть 3: слой платформы Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сервер, CLI и запускальщик работают на Windows так же, как на маке: всё системное (секреты, открыть ссылку или файл, терминал агента, редакторы, запуск `.cmd`, кто держит порт, папки Chrome и Rocket.Chat, команда `worklog` и навыки) — за одним слоем с вариантами для мака и Windows; на маке поведение не меняется.

**Architecture:** `server/platform.ts` даёт `Platform` (`'mac' | 'win'`) и чистые функции «что запустить» для каждой системной операции; вызывающий код берёт платформу из `PLATFORM` в `config.ts` (перекрывается `WORKLOG_PLATFORM` только в тестах и демо) и не ветвится сам. Секреты Windows читает и пишет маленькая программа оболочки `worklog-secrets.exe` (часть 4) через stdin/stdout, путь — `WORKLOG_SECRETS_BIN`; здесь — контракт и поддельная программа в тестах. Логика Windows проверяется на маке через подставленную платформу и подделки команд; настоящий Windows — задача CI на `windows-latest` для тестов слоя и сценарий пилота (часть 4).

**Tech Stack:** Node 24 (≥24.2), без новых зависимостей; GitHub Actions `windows-latest`.

**Spec:** `docs/superpowers/specs/2026-12-14-installable-app-windows-design.md` (разделы «Слой платформы», «Оболочка Windows»). Отложенное из части 2 — раздел «После итогового ревью» в `docs/superpowers/plans/2026-12-14-program-2-mac.md`.

Нумерация частей сдвигается: часть 4 — окно Windows, `worklog-secrets.exe`, установщик и выпуск для Windows, сценарий пилота; часть 5 — переезд с клона и документы.

## Global Constraints

- Всё из Global Constraints частей 1 и 2 (ничего о компании, без `as`, стираемый TS, тесты не трогают настоящие данные, профиль, env, порт 4317, связку ключей, `~/.local/bin`, `~/.claude`, `~/.agents`; коммиты одной строкой по-русски без трейлеров; полный набор четырёх команд — в конце пачки).
- На маке поведение и тексты прежние, кроме явно названного здесь; все существующие тесты проходят без правок ожиданий, кроме тех, что меняет сама задача.
- Секрет не попадает в аргументы командной строки, логи и ответы API — на обеих системах.
- Ни одна строка, собранная из данных пользователя (путь, промпт, имя ветки, URL), не передаётся через `cmd.exe` без проверки: запуск `.cmd`/`.bat` — только через `winCommand` (Task 3), он отвергает аргументы с `"`, `%`, `!`, `^`, `&`, `|`, `<`, `>`, переводом строки; промпт агента — только файлом или stdin.
- Имена записей секретов те же на обеих системах (`worklog-jira-p12`, `worklog-jira-token`, `worklog-jenkins-<хост>`, токены Толка и Rocket.Chat).
- Новые значения настроек: `WORKLOG_TERMINAL` += `windows-terminal`, `powershell`; `WORKLOG_SECRETS_BIN`; `WORKLOG_PLATFORM` (`mac` | `win`, только тесты и демо, в `SETTINGS` не показывается).

## Review Focus

1. Путь с пробелом и кириллицей (`C:\Users\Тест Тестов\…`) в любом запуске на Windows — команда терминала, редактора, агента, `worklog.cmd` (Tasks 3–6).
2. Промпт агента с кавычками, `%`, `&` и переводами строк — доходит до агента без искажений и без выполнения (Tasks 3, 4).
3. Секрет с `"`, `\`, пробелами и не-ASCII — записывается и читается обратно байт в байт, не виден в `ps`/логах (Task 2).
4. На маке ничего не поменялось: поручение агенту в Warp/iTerm/Terminal, редакторы, `doctor`, связка ключей (все задачи — существующие тесты).
5. PATH пользователя на Windows длиннее 1024 символов — добавление `~/.local/bin` его не обрезает (Task 6).

---

### Task 1: Отложенное из части 2

**Files:**
- Modify: `server/server-process.ts`, `server/main.ts:100`, `server/program-launch.ts` (`handOff`), `server/fs-utils.ts`, `server/data-snapshot.ts`, `server/update-program.ts`, `server/program-links.ts`, их тесты

**Interfaces:**
- Produces:
  - `liveNode(execPath: string, home: string | null): string` в `server-process.ts` — `execPath`, если файл есть; иначе уцелевший `<home>/runtime/node-*/bin/node` (`node.exe` в корне на Windows — Task 6 раскладка, здесь через `runtimeNode`), иначе `execPath` (и строка в лог). Используется при запуске `update-main` (`main.ts`) и `restart-main` (`launchRestart`).
  - Блокировка: живой владелец — устаревшая только старше `LIVE_LOCK_MAX_MS = 10 * 60_000`; мёртвый — сразу; без pid — прежний `staleMs`.
  - `windowsHide: true` у всех отсоединённых и фоновых `spawn` сервера (`startServer`, `launchRestart`, `launchUpdate`, `handOff`, `bot-agent`, `transcribe`).
  - `renameWithRetry(from, to)` в `fs-utils.ts`: при `EPERM`/`EBUSY`/`EACCES` повтор до 10 раз с паузой 100 мс → 1 с, затем исходная ошибка; заменяет `rename` в восстановлении снимка, переключении `app/<v>.next`, замене `skills/` и `runtime/`.
- [ ] **Step 1: Write the failing tests:** `liveNode` с удалённым `execPath` → копия из `runtime`; блокировка живого pid старше 10 мин — устаревшая, младше — нет; `renameWithRetry` с подделкой, бросающей `EBUSY` дважды, — успех; бросающей всегда — исходная ошибка после 10 попыток; `windowsHide` в опциях `spawn` (через подделку `spawn` там, где он уже подставляется, иначе проверка текста опций в тесте не нужна — достаточно typecheck и чтения ревьюером).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `git commit -m "Программа: запасной Node для обновления, срок блокировки живого процесса, повторы переименования, windowsHide"`

### Task 2: Слой платформы и секреты

**Files:**
- Create: `server/platform.ts`, `server/platform.test.ts`, `server/secrets.ts`, `server/secrets.test.ts`
- Modify: `server/config.ts` (`PLATFORM`, `CHROME_DIR` по платформе, `SECRETS_BIN`), `server/env-file.ts` (`WORKLOG_SECRETS_BIN`), `server/jira.ts` (`keychainPassword` → `readSecret`), `server/integration-secrets.ts` (`keychainWriter` → `writeSecret`), `server/doctor.ts` (тексты «связка ключей» → по платформе), все места, где сейчас `SECURITY_BIN`/`keychainPassword`/`keychainWriter`

**Interfaces:**
- Produces:
  - `type Platform = 'mac' | 'win'`; `platformOf(nodePlatform: NodeJS.Platform): Platform` (`win32` → `win`, иначе `mac`); `PLATFORM` в `config.ts` — `WORKLOG_PLATFORM`, иначе `platformOf(process.platform)`.
  - `SECRET_STORE_LABEL: Record<Platform, string>` — `'связке ключей'`, `'Диспетчере учётных данных Windows'` (для текстов вида «нет пароля от сертификата в …»).
  - `interface SecretStore { read(service: string): Promise<string | null>; write(service: string, secret: string): Promise<void> }`; `secretStore(platform: Platform, opts: { securityBin: string; secretsBin: string }): SecretStore`.
    - mac — нынешний код `security` (чтение `find-generic-password -s <service> -w`, запись `security -i` через stdin), перенесён без изменения поведения.
    - win — `spawn(secretsBin, ['get', service])`: stdout — секрет (UTF-8, без завершающего перевода строки), код 1 — нет записи (`null`), иной код — ошибка с stderr; `spawn(secretsBin, ['set', service])` с секретом в stdin, код 0 — успех. Имя записи — аргумент (не секрет), секрет — только stdin/stdout.
  - `SECRETS_BIN` — `WORKLOG_SECRETS_BIN`, иначе `worklog-secrets.exe` рядом с `process.execPath` оболочки не угадываем: пусто → на Windows чтение даёт `null`, запись — ошибка «Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)».
  - `CHROME_DIR` по платформе: mac — как сейчас; win — `%LOCALAPPDATA%\Google\Chrome\User Data`.
- [ ] **Step 1: Write the failing tests** (`secrets.test.ts`, поддельная программа секретов — node-скрипт с хранилищем в JSON во временной папке, запускаемый через shell-обёртку на маке):

```ts
test('win: запись и чтение секрета с кавычками, обратной чертой и кириллицей — байт в байт', async t => { … });
test('win: секрет не попадает в аргументы программы секретов', async t => { /* подделка пишет свои argv в файл → в нём нет секрета */ });
test('win: нет записи → null; сбой программы → ошибка с её stderr', async t => { … });
test('win: нет WORKLOG_SECRETS_BIN — чтение null, запись — понятная ошибка', async t => { … });
test('mac: чтение и запись через security — как раньше', async t => { /* подделка security, как в нынешних тестах integration-secrets */ });
test('platformOf и CHROME_DIR по платформе', () => { … });
```

- [ ] **Step 2: Run** `node --test server/secrets.test.ts server/platform.test.ts` — FAIL.
- [ ] **Step 3: Implement**; все вызывающие получают `SecretStore` из `main.ts`/`cli/setup.ts` вместо прямых `keychainPassword`/`keychainWriter`; тексты doctor и интеграций, где сейчас «связка ключей», — через `SECRET_STORE_LABEL[PLATFORM]` (на маке тексты те же).
- [ ] **Step 4: Run** — PASS, плюс `server/doctor.test.ts server/integrations.test.ts server/integration-secrets.test.ts server/jira.test.ts server/jenkins.test.ts`; `npm run typecheck`.
- [ ] **Step 5: Commit** `git commit -m "Слой платформы: секреты в связке ключей или Диспетчере учётных данных Windows"`

### Task 3: Запуск программ и открытие ссылок на Windows

**Files:**
- Create: `server/win-command.ts`, `server/win-command.test.ts`
- Modify: `server/platform.ts`, `server/main.ts:194` (`openWithSystem`), `server/config.ts` (`OPEN_BIN` по платформе), `server/integrations.ts:53-60` (поиск программы), `server/chat-app.ts` (`ROCKET_CHAT_APP_PATHS` по платформе), `server/code-files.ts` (`EDITOR_BINS` по платформе), `server/bot-agent.ts` (запуск бинаря агента)

**Interfaces:**
- Produces:
  - `winCommand(bin: string, args: readonly string[]): { file: string; args: string[]; options: { windowsVerbatimArguments?: boolean; shell?: false } }` — для `.exe` и без расширения — как есть; для `.cmd`/`.bat` — `cmd.exe /d /s /c "<"bin" "arg1" …>"` с `windowsVerbatimArguments: true`; аргумент или путь с `"`, `%`, `!`, `^`, `&`, `|`, `<`, `>`, `\r`, `\n` → ошибка «Недопустимый символ в аргументе для cmd» (до запуска).
  - `spawnCommand(platform, bin, args, options)` — единая точка: на маке `spawn(bin, args, options)`, на Windows — через `winCommand` и с `windowsHide: true`; её используют `bot-agent`, редакторы, `openWithSystem`, поиск программ.
  - `openTarget(platform): { bin: string; args(target: string): string[] }` — mac `/usr/bin/open <target>`; win `explorer.exe <target>` (URL — в браузер по умолчанию, файл — системной программе, схемы `rocketchat://` — системе).
  - `findProgram(platform, name)`: mac — нынешний `zsh -lc 'command -v "$1"'`; win — `where.exe <name>`, первая строка, предпочтение `.exe`, затем `.cmd`.
  - `EDITOR_BINS` по платформе: mac — как сейчас; win — `{ jetbrains: 'webstorm64.exe', vscode: 'code.cmd', cursor: 'cursor.cmd' }` (ищутся `findProgram`, путь из настроек перекрывает).
  - `ROCKET_CHAT_APP_PATHS` win — `%LOCALAPPDATA%\Programs\Rocket.Chat\Rocket.Chat.exe`, `%ProgramFiles%\Rocket.Chat\Rocket.Chat.exe`.
- [ ] **Step 1: Write the failing tests** (`win-command.test.ts`, чистые функции): путь `C:\Users\Тест Тестов\AppData\Roaming\npm\claude.cmd` с аргументом-путём с пробелом → одна правильно закавыченная строка для `cmd /s /c`; каждый запретный символ в аргументе → ошибка до запуска; `.exe` — без `cmd`; `openTarget('win')` для URL и пути; `findProgram('win')` разбирает вывод `where.exe` (подделка) с `.cmd` и `.exe`; `EDITOR_BINS`/`ROCKET_CHAT_APP_PATHS` по платформе; на маке — прежние значения.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; `bot-agent` передаёт промпт только через stdin (проверить, что так уже есть; если промпт в аргументах — перенести в stdin с тестом).
- [ ] **Step 4: Run** — PASS, плюс `server/bot-agent.test.ts server/integrations.test.ts server/code-files.test.ts server/chat-app.test.ts`; typecheck.
- [ ] **Step 5: Commit** `git commit -m "Слой платформы: запуск .cmd без оболочки, открыть ссылку и файл, поиск программ на Windows"`

### Task 4: Терминал агента на Windows

**Files:**
- Modify: `shared/model.ts:1789` (`TERMINALS`), `server/agent-launch.ts`, `server/agent-launch.test.ts`, `web/src/app/integrations/integrations-view.ts` (+spec), сервер отдаёт платформу окну (поле в существующем ответе настроек интеграций или `/api/state` — выбрать то, откуда окно уже берёт список терминалов)

**Interfaces:**
- Produces:
  - `TERMINALS = ['warp', 'iterm', 'terminal', 'windows-terminal', 'powershell'] as const`; `TERMINALS_BY_PLATFORM: Record<Platform, readonly Terminal[]>` — mac: первые три; win: последние два. Окно показывает только терминалы своей платформы; по умолчанию на win — `windows-terminal`, если `findProgram('win', 'wt.exe')` нашёл, иначе `powershell`.
  - Поручение на Windows: промпт — в файле (как сейчас); команда сессии — PowerShell-скрипт во временном файле рядом с промптом (`<run>.ps1`), который читает промпт из файла (`Get-Content -Raw -Encoding UTF8`), запускает агента (`& <bin> [-C <folder>] $prompt`), затем `worklog agent exit <id> <код>`; все пути в скрипте — PowerShell-строки в одинарных кавычках с удвоением `'`.
    - `windows-terminal`: `wt.exe -w 0 new-tab -d <folder> powershell.exe -NoExit -ExecutionPolicy Bypass -File <run>.ps1`.
    - `powershell`: `spawn('powershell.exe', ['-NoExit', '-ExecutionPolicy', 'Bypass', '-File', <run>.ps1], { cwd: folder, detached: true, windowsHide: false })` — новое окно консоли.
  - На маке — без изменений.
- [ ] **Step 1: Write the failing tests:** для `windows-terminal` и `powershell` (подделка запуска) — аргументы, `cwd`, содержимое `.ps1`: путь с пробелом, кириллицей и `'`; промпт не в аргументах и не в `.ps1` (только путь к файлу промпта); `agent exit` с кодом; `TERMINALS_BY_PLATFORM`; окно — на `win` в списке только два терминала (spec компонента).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; `npm run typecheck`, `npx vitest run` по затронутым spec.
- [ ] **Step 5: Commit** `git commit -m "Поручение агенту на Windows: Windows Terminal или окно PowerShell"`

### Task 5: doctor на Windows

**Files:**
- Modify: `server/doctor.ts`, `server/doctor.test.ts`, `server/server-process.ts:86` (`listenerPid`)

**Interfaces:**
- Produces:
  - `portOwner(platform, port)`: mac — нынешние `lsof`/`ps`; win — `netstat -ano -p tcp`, строка `LISTENING` с локальным `:<port>` → pid; команда — `tasklist /fi "PID eq <pid>" /fo csv /nh` (первое поле). `listenerPid` — через него же.
  - Проверки, которых на Windows нет (`swiftc`, `app`, папка `~/Applications`), не появляются; проверки секретов — через `SecretStore` и `SECRET_STORE_LABEL`; Chrome — путь `chrome.exe` в `%ProgramFiles%`/`%ProgramFiles(x86)%`/`%LOCALAPPDATA%\Google\Chrome\Application` и `CHROME_DIR` по платформе.
- [ ] **Step 1: Write the failing tests** (подделка `probes.run` с выводом `netstat`/`tasklist` из Windows): порт занят Worklog / чужой программой / свободен; секреты на win; нет проверок `swiftc`/`app`; Chrome найден / не найден на win; mac — прежние ожидания.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; typecheck.
- [ ] **Step 5: Commit** `git commit -m "doctor на Windows: кто держит порт, секреты, Chrome"`

### Task 6: Команда `worklog` и навыки на Windows

**Files:**
- Modify: `server/program-links.ts`, `server/program-links.test.ts`, `server/doctor.ts` (`cliCheck`, `skillsCheck`), `server/update-main.ts` (`commandNode`)

**Interfaces:**
- Produces:
  - `runtimeNode(home, shellVersion, platform)` — mac `runtime/node-<v>/bin/node`, win `runtime/node-<v>/node.exe`.
  - Команда на Windows: `<home>\bin\worklog.cmd` — `@echo off`, `setlocal`, чтение версии из `app\current` (`set /p`), пустая — `echo Worklog: нет версии в …\app\current 1>&2` и `exit /b 1`; `set WORKLOG_INSTALL_MODE=program`, `set "WORKLOG_HOME=<home>"`, `"<node>" "<home>\app\%v%\cli\worklog.ts" %*`; пути в кавычках; файл в кодировке, которую `cmd` читает с кириллицей в путях (`chcp 65001 >nul` в начале и UTF-8 без BOM — проверить на пилоте, записать в сценарий).
  - Ссылки на Windows: в `<binDir>` (`%USERPROFILE%\.local\bin`) кладётся копия `worklog.cmd` (не ссылка: файловые ссылки требуют режима разработчика); «наша» копия узнаётся по строке-метке `rem worklog-program <home>` во втором ряду; чужой файл с тем же именем не трогается (лог «оставляю»). Навыки — junction (`symlink(target, path, 'junction')`), замена — удалить нашу junction и создать новую (без `rename` поверх); принадлежность — `realpath` внутри `<home>`, как на маке.
  - PATH пользователя: если `<binDir>` нет в PATH пользователя — добавить через `powershell.exe -NoProfile -Command` со скриптом `[Environment]::SetEnvironmentVariable('Path', <old> + ';' + <dir>, 'User')`, где старое значение читается тем же `[Environment]::GetEnvironmentVariable('Path','User')` внутри скрипта (не `setx`, он режет до 1024); путь передаётся через переменную окружения процесса, не строкой в скрипте. Сбой — строка в лог.
  - `doctor` `cliCheck`/`skillsCheck` на Windows — по метке в `worklog.cmd` и по junction.
- [ ] **Step 1: Write the failing tests** (платформа `win` подставлена, файловая система — временная папка на маке; junction на маке — обычная ссылка каталога, тест проверяет вызов с типом `'junction'` через подставленный `symlink`): `worklog.cmd` с путём с пробелом и кириллицей; наша копия заменяется, чужая — нет; навыки — junction, замена без `rename`; PATH: уже есть — не трогаем; нет — скрипт PowerShell получает путь через env, не аргументом; `runtimeNode` по платформе; doctor на win — по метке.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; typecheck.
- [ ] **Step 5: Commit** `git commit -m "Команда worklog и навыки на Windows: worklog.cmd, junction, PATH пользователя"`

### Task 7: Тесты слоя на настоящем Windows

**Files:**
- Create: `.github/workflows/windows-tests.yml`
- Modify: `scripts/release-manifest.test.ts` (или соседний тест сценариев — проверка текста нового сценария), `CLAUDE.md` (слой платформы: раздел Layout и правила)

**Interfaces:**
- Produces: сценарий `windows-tests.yml` — `workflow_dispatch` и `push` в `main`; `runs-on: windows-latest`, `permissions: contents: read`, `persist-credentials: false`, actions по хэшу (те же, что в `release.yml`); Node из `package.json` `worklogNode`; `npm ci --ignore-scripts`; запускает `node --test` по списку файлов слоя: `server/win-command.test.ts server/secrets.test.ts server/platform.test.ts server/program-links.test.ts server/program-launch.test.ts server/fs-utils.test.ts` — с `WORKLOG_PLATFORM` не заданной (настоящий `win32`); тесты, которые на настоящем Windows не имеют смысла (подделки zsh, `security`), помечены `{ skip: WIN_SKIP }` с причиной. В `CLAUDE.md` — абзац «Слой платформы»: всё системное через `server/platform.ts`, `spawnCommand`, `SecretStore`; прямые `spawn` системных программ в новом коде запрещены.
- [ ] **Step 1:** Тест текста сценария: `windows-latest`, `contents: read`, actions по хэшу, список файлов.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS. Сам сценарий не запускать (нужен пуш).
- [ ] **Step 5: Commit** `git commit -m "CI: тесты слоя платформы на Windows"`

### Task 8: Проверка пачки целиком

**Files:** нет новых, кроме правок по найденному.

- [x] **Step 1:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — всё зелёное.
- [x] **Step 2:** Мак вживую не сломан: на временном порту (`WORKLOG_PORT=4398`, временные `WORKLOG_HOME`/данные, `WORKLOG_ENV_FILE`/`WORKLOG_PROFILE` — несуществующие) `worklog doctor` из клона и из программы части 2 отвечают как до пачки; поручение агенту — не запускать настоящий терминал, достаточно существующих тестов.
- [x] **Step 3:** Прогон тестов слоя с `WORKLOG_PLATFORM=win` на маке (те, что умеют подставлять платформу) — зелёные.
- [x] **Step 4:** `readlink ~/.local/bin/worklog` — по-прежнему клон; ссылки навыков в `~/.claude/skills` — на клон.
- [x] **Step 5:** Записать «Итог пачки 3» в конец плана: что сделано, что проверено, что ждёт настоящего Windows (CI после пуша, пилот).

## Итог пачки 3

Сделано (`486351d..51989b6`): слой платформы `server/platform.ts` (`Platform` = `mac` | `win`, `PLATFORM` в `config.ts`, `WORKLOG_PLATFORM` только для тестов и демо) и всё системное за ним.
- Отложенное из части 2: запасной Node при запуске обновления и перезапуска (уцелевшая копия из `runtime/`), запасной срок блокировки живого процесса 10 минут, `windowsHide` у запусков, повтор `rename` только на Windows (на маке обычный `rename`).
- Секреты: `SecretStore` с вариантами для связки ключей мака и Диспетчера учётных данных Windows через `worklog-secrets.exe` (контракт stdin/stdout, путь `WORKLOG_SECRETS_BIN`; сама программа — часть 4, в тестах поддельная). Секрет не попадает в аргументы и логи; те же имена записей на обеих системах. Нет программы секретов — понятный текст и строка с ошибкой на странице «Интеграции» и в `doctor`, а не падение страницы.
- Запуск программ: `spawnCommand` и `findProgram` (поиск по PATH×PATHEXT внутри процесса, без `where.exe`), запуск `.cmd` только через `winCommand` с отказом на `"`, `%`, `!`, `^`, `&`, `|`, `<`, `>` и перевод строки, системные программы Windows (`cmd.exe`, `taskkill.exe`, `explorer.exe`, `powershell.exe`) по полному пути из `%SystemRoot%\System32`, открыть ссылку и файл, редакторы (в том числе JetBrains через Toolbox).
- Терминал агента на Windows: Windows Terminal (только найденный) или окно PowerShell, открытое через `cmd.exe /d /c start`; задание лежит только в файле, агент получает одну фиксированную строку с путём к файлу, путь проверяется на символы `cmd`. `WORKLOG_TERMINAL` принимает `windows-terminal` и `powershell`.
- `doctor` на Windows: кто держит порт (`netstat` и `tasklist`), проверка секретов, Chrome, Rocket.Chat по путям Windows.
- Команда `worklog` и навыки на Windows: `worklog.cmd` в `<home>\bin` (версия читается из `app\current` через `for /f`, пути с пробелом и кириллицей), навыки junction'ами без `rename` поверх, PATH пользователя читается и пишется как сырое значение `HKCU\Environment` с прежним типом (длинный PATH не обрезается, `%…%` не раскрываются) и оповещением системы; чужая `worklog.cmd` не заменяется, устаревшая своя заменяется.
- CI: `.github/workflows/windows-tests.yml` (`windows-latest`, `contents: read`, actions по хэшу, Node из `worklogNode`, `npm ci --ignore-scripts`, восемь файлов слоя); тесты, у которых на настоящем Windows нет смысла (подделки zsh, `security`, права файлов), помечены `skip` с причиной. В `CLAUDE.md` — абзац «Слой платформы».

Проверено на маке:
- `npm test` 1342 из 1342, `npm run test:web` 678 из 678 (65 файлов), `npm run typecheck`, `npm run build` — всё зелёное. Было в конце пачки 2: 1227 и 676.
- Программа собрана из кода пачки: `npm run content -- 2026.12.21`, `npm run program:mac -- 2026.12.21 arm64`, zip распакован `ditto` во временную папку (атрибут только `com.apple.provenance`, без карантина). Окно не открывалось: запущен тот же запускальщик, что запускает Swift-оболочка (`node/bin/node content/server/program-launch-main.ts --bundled … --shell-version 2026.12.21`), с временными `WORKLOG_HOME` («Мой Worklog»), `HOME`, `WORKLOG_BIN_DIR`, `CLAUDE_SKILLS_DIR`, `CODEX_SKILLS_DIR`, портом 4398, несуществующими `WORKLOG_ENV_FILE` и `WORKLOG_PROFILE`. Ответ запускальщика `{"url":"http://localhost:4398","links":"system"}`; `/api/health` — `version: 2026.12.21`; `app/current` — `2026.12.21`; навыки — в обеих временных папках; `bin/worklog` — ссылка на `<home>/bin/worklog`; Node команды — копия в `runtime/node-2026.12.21`.
- `worklog doctor` из программы отвечает: ✓ `macos`, `node`, `git`, `web`, `port`, `skills`, `cli`, `terminal`, `data`; две ошибки (`agents`, `code-root`) — ожидаемые при несуществующих настройках. `doctor` из клона и из клона на коммите до пачки (`486351d`, временный worktree) даёт тот же вывод, отличаются только путь клона и «фронт не собран» в чистом worktree.
- Тесты слоя с `WORKLOG_PLATFORM=win` на маке: 8 файлов из сценария CI (`win-command`, `secrets`, `platform`, `program-links`, `program-launch`, `fs-utils`, `port-owner`, `agent-launch`) — 159 из 159. Весь набор с принудительным `win` не предназначен: 5 тестов (`config leaves the code root unset without env`, `config prefers the environment over the env file over the default`, `integration settings are read anew from the env file, the start values stay`, `integration list --json answers every integration`, `integration set jira on wants every step first`) ждут мак и запускают CLI, который наследует `WORKLOG_PLATFORM`, — без принудительной платформы все проходят.
- `readlink ~/.local/bin/worklog` — `<клон>/bin/worklog`; все шесть ссылок навыков в `~/.claude/skills` — на клон. Настоящие данные, профиль, связка ключей, порт 4317 не тронуты; сервер на 4398 остановлен по pid, временный worktree удалён.

Ждёт настоящего Windows:
- CI после пуша: запустить `windows-tests.yml` (`workflow_dispatch`) и посмотреть, какие тесты слоя падают на `windows-latest`; проверить, как отрабатывают пропуски, короткий путь 8.3 временной папки против длинного домашнего и CRLF на раннере (`.gitattributes` нет).
- Пилот на настоящем Windows:
  - окно `cmd start` для PowerShell видно, PowerShell живёт после выхода сервера, Windows Terminal принимает кириллицу в аргументах, Ctrl+C в агенте, `stat` на псевдониме `wt.exe`;
  - `claude` может спросить разрешение прочитать файл задания вне рабочей папки (при необходимости — `--add-dir`);
  - скрипт PATH (сырое значение реестра, оповещение), `for /f` для `app\current`, `exit /b` с кодом ошибки, удаление junction, `chcp 65001` с кириллицей;
  - запуск `worklog-secrets.exe` — после части 4.
- Часть 4 обязательно: `worklog.exe` вместо `worklog.cmd` (аргументы агента проходят через `cmd.exe` при `%*`: искажения и инъекция), до него выпуск для Windows не публиковать; `worklog-secrets.exe` и тест настоящего запуска вместо подделки; шов кода оболочки.

Отложено (мелочи ревью):
- Слой и запуск: `liveNode` с голым `catch`; `server-process` импортирует `program-links` ради `runtimeNode`; повтор `rename` у p12 и на маке (до 5 с при `EACCES`); код выхода `explorer` не считается ответом, разбор его аргументов с запятыми; тихий отказ редактора `.cmd`; поле `secretsPlatform` в `doctor`; на маке `findProgram` убивает по таймауту `SIGKILL`; сообщение о документе бота сместилось за `withoutFolders`; синхронный сбой запуска не-`cmd` программы всё ещё отклоняет промис; не проверен пропуск `killCommand`.
- Секреты: маска считается после `trim`; запасной текст `doctor` при сломанных настройках на Windows; `jiraLine` при сбое помечает все строки как «сделать»; чтение секрета в CLI Толка и чата на Windows бросает.
- Терминал: `WORKLOG_TERMINAL` не проверяется по платформе; отсутствие PowerShell в режиме Windows Terminal видно только во вкладке; устаревший комментарий у `spawnDetached`; нет теста `terminalCheck` для Windows; запасной `wtBin` в `setup.ts` равен `null`; двойной пустой ряд в `model.test`.
- `doctor`: имя в `tasklist` в кодировке OEM (только показ); `listenerPid` на маке различается в мелочах (`ps` по каждому pid, ненулевой код `lsof`); `defaultMachine` берётся из окружения только для Chrome; нет теста на локализованное «Информация» в `tasklist`.
- Команда и навыки: `sameWinPath` только приводит к нижнему регистру; проверка «владелец мёртв» срабатывает и на размонтированном диске; логика скриптов PowerShell не проверена исполнением (пилот); тест настоящего запуска `SecretStore` на Windows — с `worklog-secrets.exe` (часть 4); ветки пропуска `program-links` для мака на Windows теряют нейтральные проверки файловой системы; `WIN_SKIP` задаёт и пропуск, и ветвление (читалось бы лучше как `IS_WIN`).
- Наследие из части 2 остаётся в списке «Отложено» части 2.

## После итогового ревью

Исправлено (`f041ae2`, `404f6a3`, `de08a01`, `ac964df`, `d8339af`):
- Поручение агенту на Windows в режиме программы вызывает свою `<home>\bin\worklog.cmd` по полному пути (проверка символов `cmd`), а не первую `worklog` из PATH сервера.
- Все фоновые запуски (git, tar, npm, CLI, обновление, профиль) — с `windowsHide`; тест следит за всеми запусками `server/` и `cli/`, видимые окна (терминал, `open`, `explorer`) исключены.
- `node_modules` в рабочей копии направления — junction на Windows (без режима разработчика ссылка не создаётся).
- Пути сравниваются одним помощником `samePath(platform, a, b)`: на Windows без учёта регистра, `/` и `\` одинаковы, хвостовой разделитель и `\\?\` не мешают; на маке — строго. Бот больше не путает `C:/…` из `git worktree list` с `C:\…`.
- Окно называет хранилище секретов по системе: «связке ключей» или «Диспетчере учётных данных Windows» (падеж по фразе).
- `.gitattributes`: LF в рабочей копии на любой системе, CRLF у `.cmd`/`.bat`, картинки и архивы — двоичные.
- Ответ программы секретов маскируется до обрезки пробелов.

Проверено: `npm test` 1414 из 1414, `npm run test:web` 700 из 700, `npm run typecheck`, `npm run build`.

Перенесено в часть 4 (обязательно до первого выпуска для Windows):
- `worklog.exe` вместо `worklog.cmd` — и в `<home>\bin`, и в папке команды: `%*` проходит через `cmd.exe`, а оболочка агентов (Git Bash) не запускает `.cmd` по имени `worklog`; путь команды в навыках проверить на пилоте.
- Настоящий прогон скрипта PATH на `windows-latest` — с сохранением и восстановлением значения реестра (на машине разработчика без этого небезопасно).

Отложено: переименование `secretsPlatform` в `platform` (затрагивает файлы, которые параллельно меняются); `spawnCommand` прячет окно всегда — на пилоте проверить, что `explorer` и редактор видны; тест-сканер запусков можно усилить (рекурсивный обход, повторный импорт); в `CLAUDE.md` нет строк про junction рабочей копии и `samePath`.
