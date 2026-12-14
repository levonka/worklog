# Готовая программа, часть 1: режимы, снимки без git, выпуски и обновление Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сервер Worklog умеет работать как установленная программа (без `.git`): своя папка с данными и логами, снимки данных копиями, проверка и обновление содержимого с GitHub Releases с подписью и откатом; CI собирает и подписывает выпуск содержимого.

**Architecture:** Режим (`clone` | `program`) определяется в `server/config.ts` по `.git` в корне. В режиме программы папка программы (`app/<версия>/`, `app/current`, `data/`, `snapshots/`, `logs/`) вне содержимого; проверка новой версии читает подписанный `latest.json`, обновление — отдельный `runProgramUpdate` рядом с нынешним `runUpdate`, тот же `update-main.ts` и те же маршруты. Оболочки (части 2 и 3) только запускают Node с `app/<current>/server/main.ts` и передают `WORKLOG_SHELL_VERSION`.

**Tech Stack:** Node 24 (`node:test`, `node:crypto` Ed25519, `fetch`), системный `tar` (bsdtar на маке, `%SystemRoot%\System32\tar.exe` на Windows), Angular 22, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-14-installable-app-windows-design.md`

Остальные части — отдельными планами после этой: 2 — программа для мака (Swift-режим программы, встроенный Node, развёртывание содержимого, CLI и навыки из программы, ссылки в браузер по умолчанию, CI мака); 3 — слой платформы и окно Windows (секреты, терминал, открытие, вкладки Chrome, `doctor`, запуск агента бота, WebView2-оболочка, Inno Setup, CI Windows); 4 — переезд с клона, документы, «Что нового», сценарий пилота.

## Global Constraints

- Ничего о компании в коде, тестах, CI, выпусках, коммитах; тесты — `TEST_PROFILE`, `example.com`; хуки `check-leaks.sh` не обходить.
- Версия — `YYYY.MM.DD`, при нескольких за день `YYYY.MM.DD.N`.
- Папка программы: `~/Library/Application Support/Worklog/` (мак), `%LOCALAPPDATA%\Worklog\` (Windows); настройки и профиль — `~/.config/worklog/` на обеих.
- Проверка: при старте и раз в 6 часов; `latest.json` и `latest.json.sig` по прямым ссылкам `…/releases/latest/download/…`, не API GitHub.
- Подпись Ed25519 через `node:crypto`; открытый ключ в `shared/`, закрытый — только секрет GitHub Actions и резервная копия сопровождающего, никогда в репозитории.
- Снимки данных в режиме программы — копии в `snapshots/<время>/`, ежедневный и перед обновлением, хранить последние 14; в режиме клона — git, как сейчас.
- Хранить две последние версии содержимого.
- Выпуск, требующий новый профиль, при неудаче `profile update` останавливает обновление с текстом «нужен новый профиль компании» без отсылки к git и агенту.
- TypeScript сервера: только стираемый синтаксис, `.ts` в импортах, `import type`; без `as` (кроме `as const`); тесты не читают настоящий профиль и env (`WORKLOG_PROFILE`, `WORKLOG_ENV_FILE`), данные — `mktemp -d`, порт не 4317.
- Тексты интерфейса на русском; коммиты — одна строка по-русски, без трейлеров.
- Перед каждым коммитом: `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — по правилу пачки в конце пачки, а не после каждой задачи; в задаче — только её тесты.

## Review Focus

1. Сети нет или github.com закрыт — автоматическая проверка молча «ничего нового», ручная — «не удалось проверить»; сервер не падает и не зависает дольше таймаута (Task 4).
2. Подпись `latest.json` не сходится или SHA-256 архива другой — обновление не начинается, версия прежняя, скачанное удалено (Tasks 3, 5).
3. Обрыв загрузки, нехватка места, распаковка без `server/main.ts` или `web/…/index.html` — `app/current` не переключается, `app/<v>.next` удалён (Task 5).
4. Сравнение версий: `2026.12.9` < `2026.12.10`, `2026.12.10` < `2026.12.10.1`; мусор вместо версии — манифест отвергнут (Task 3).
5. Путь программы с пробелами и кириллицей (имя пользователя Windows) — снимки, распаковка и переключение работают (Tasks 2, 5).

---

### Task 1: Режим работы и папка программы

**Files:**
- Create: `server/install-mode.ts`, `server/install-mode.test.ts`
- Modify: `shared/model.ts` (типы), `server/env-file.ts` (`SETTINGS`), `server/config.ts`, `server/main.ts:76`, `server/server-process.ts:46,83`, `server/update-run.ts:48`, `CLAUDE.md` (Layout)

**Interfaces:**
- Produces:
  - `shared/model.ts`: `export const INSTALL_MODES = ['clone', 'program'] as const; export type InstallMode = (typeof INSTALL_MODES)[number];`
  - `server/install-mode.ts`: `installModeOf(rootDir: string, override?: string): InstallMode`; `programHome(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string`; `programPaths(home: string): { app: string; current: string; data: string; snapshots: string; logs: string; downloads: string }`
  - `server/config.ts`: `INSTALL_MODE: InstallMode`, `PROGRAM_HOME: string`, `LOGS_DIR: string`, `SNAPSHOTS_DIR: string`; `DATA_DIR` по умолчанию `programPaths(PROGRAM_HOME).data` в программе; `UPDATE_RUN_FILE = path.join(LOGS_DIR, 'update.json')`.
  - Новые настройки: `WORKLOG_INSTALL_MODE` (`clone`|`program`, для тестов и демо), `WORKLOG_HOME` (папка программы), `WORKLOG_SHELL_VERSION` (передаёт оболочка), `WORKLOG_RELEASES_URL` и `WORKLOG_RELEASE_PUBLIC_KEY` (Task 4).

- [ ] **Step 1: Write the failing test** `server/install-mode.test.ts`

```ts
test('режим: .git в корне — клон, без него — программа, настройка перекрывает', async t => {
  const root = await tempDir(t);
  assert.equal(installModeOf(root), 'program');
  await mkdir(path.join(root, '.git'));
  assert.equal(installModeOf(root), 'clone');
  assert.equal(installModeOf(root, 'program'), 'program');
});
test('папка программы по системе', () => {
  assert.equal(programHome('darwin', {}, '/Users/u'), '/Users/u/Library/Application Support/Worklog');
  assert.equal(programHome('win32', { LOCALAPPDATA: 'C:\\Users\\Лев\\AppData\\Local' }, 'C:\\Users\\Лев'), path.win32.join('C:\\Users\\Лев\\AppData\\Local', 'Worklog'));
  assert.equal(programHome('darwin', { WORKLOG_HOME: '/tmp/w' }, '/Users/u'), '/tmp/w');
});
test('части папки программы', () => {
  const p = programPaths('/h');
  assert.deepEqual(p, { app: '/h/app', current: '/h/app/current', data: '/h/data', snapshots: '/h/snapshots', logs: '/h/logs', downloads: '/h/downloads' });
});
```

Также в `server/config.test.ts` (по образцу его соседних тестов, через запуск с `WORKLOG_INSTALL_MODE=program`, `WORKLOG_HOME=<tmp>`): `DATA_DIR` = `<tmp>/data`, `UPDATE_RUN_FILE` = `<tmp>/logs/update.json`; без них в клоне — `<клон>/data`, `<клон>/logs/update.json`.

- [ ] **Step 2: Run** `node --test server/install-mode.test.ts server/config.test.ts` — Expected: FAIL (нет модуля).
- [ ] **Step 3: Implement** функции выше; на Windows без `LOCALAPPDATA` — `<home>\AppData\Local\Worklog`; на других системах — `~/.local/share/worklog`. В `config.ts` заменить все `path.join(ROOT_DIR, 'logs')` (main.ts, server-process.ts — принимает `logsDir` параметром вместо `rootDir` для логов, update-run.ts — `deps.logsDir`) на `LOGS_DIR`. Добавить строку о режимах в `CLAUDE.md`, Layout.
- [ ] **Step 4: Run** те же тесты и `npm test` по затронутым файлам (`server/update-run.test.ts`, `server/server-process*.test.ts`) — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Режим программы: своя папка данных и логов"`

### Task 2: Снимки данных копиями

**Files:**
- Create: `server/data-snapshot.ts`, `server/data-snapshot.test.ts`
- Modify: `server/app.ts:193` (ежедневный снимок), `cli/commands.ts:850-857` (`data init|commit`), `server/doctor.ts:463` (`dataCheck`), `server/main.ts` (выбор по режиму)

**Interfaces:**
- Consumes: `INSTALL_MODE`, `SNAPSHOTS_DIR` (Task 1); `LOCK_DIR_NAMES`, `TMP_MARKER` из `server/fs-utils.ts`.
- Produces (`server/data-snapshot.ts`):
  - `SNAPSHOT_KEEP = 14`
  - `takeSnapshot(dataDir: string, snapshotsDir: string, now: Date): Promise<string>` — папка `snapshots/<YYYY-MM-DDTHH-mm-ss>`; копирует всё, кроме `.git`, папок блокировок и полуписаных файлов; после — удаляет старейшие сверх 14.
  - `restoreSnapshot(snapshot: string, dataDir: string): Promise<boolean>` — содержимое `dataDir` (кроме `.git`) заменяется снимком; `true`, если что-то отличалось.
  - `dailySnapshot(dataDir: string, snapshotsDir: string, now: Date): Promise<string | null>` — `null`, если за этот день (по локальной дате) снимок уже есть.
  - `export interface DataSnapshots { daily(now: Date): Promise<string | null>; take(label: string, now: Date): Promise<string | null>; }` и `dataSnapshotsFor(mode: InstallMode, dataDir: string, snapshotsDir: string): DataSnapshots` — в клоне через `snapshotData`/`commitData`, в программе через копии.

- [ ] **Step 1: Write the failing tests**

```ts
test('снимок копирует данные без .git, блокировок и полуписаных файлов', async t => {
  const { data, snaps } = await dataWith(t, { 'todos.json': '[]', 'notes/a.md': 'x', '.git/HEAD': 'r', [`x${TMP_MARKER}1`]: '' });
  const dir = await takeSnapshot(data, snaps, new Date('2026-12-20T10:00:00'));
  assert.deepEqual(await listFiles(dir), ['notes/a.md', 'todos.json']);
});
test('хранится не больше 14 снимков, уходят старейшие', async t => { /* 16 снимков с шагом в день → 14, первые два удалены */ });
test('восстановление возвращает данные и не трогает .git', async t => { /* правка и новый файл после снимка → restore → как в снимке, .git на месте, вернул true; повтор → false */ });
test('ежедневный — один за локальный день', async t => { /* два вызова в один день → второй null; на следующий день — новый */ });
test('путь с пробелом и кириллицей', async t => { /* data в «Мои данные/Worklog» → снимок и восстановление работают */ });
test('в программе data commit делает снимок-копию, а не git', async t => { /* CLI с WORKLOG_INSTALL_MODE=program: `data commit` печатает путь снимка, git не вызывается (PATH без git) */ });
```

`doctor` в программе: данные читаются → `ok` с числом снимков и датой последнего; снимков нет — `warn` «снимков данных ещё нет» (без `worklog data init`).

- [ ] **Step 2: Run** `node --test server/data-snapshot.test.ts cli/commands.test.ts server/doctor.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; копирование — `fs.cp` с `filter`; имя папки снимка без двоеточий (Windows). `data init` в программе создаёт папку данных и отвечает «Снимки данных — копии в <папка>».
- [ ] **Step 4: Run** те же тесты — Expected: PASS; клонный путь (`server/data-git.test.ts`) не изменился.
- [ ] **Step 5: Commit** `git commit -m "Режим программы: снимки данных копиями"`

### Task 3: Манифест выпуска, версии и подпись

**Files:**
- Create: `shared/release-key.ts`, `server/release-sign.ts`, `server/release-sign.test.ts`, `scripts/release-key.ts`
- Modify: `shared/model.ts`, `shared/model.test.ts`

**Interfaces:**
- Produces (`shared/model.ts`):
  - `RELEASE_SHELLS = ['mac-arm64', 'mac-x64', 'win-x64'] as const; type ReleaseShell`
  - `interface ReleaseFile { url: string; sha256: string }`
  - `interface ReleaseManifest { version: string; shellMin: string; content: ReleaseFile; shells: Partial<Record<ReleaseShell, ReleaseFile>>; page: string }`
  - `parseReleaseManifest(raw: unknown): ReleaseManifest | null` — версии по `VERSION_PATTERN = /^\d{4}\.\d{2}\.\d{2}(\.\d+)?$/`, `url` и `page` — `https:` или `http://127.0.0.1` (локальная проверка), `sha256` — 64 hex.
  - `compareVersions(a: string, b: string): number` — почисленно по частям, отсутствующая `.N` = 0.
  - `UPDATE_CHECKS = ['none', 'available', 'local-changes', 'new-shell'] as const`
  - `releaseCheckOf(latest: ReleaseManifest, content: string, shell: string | null): UpdateCheck` — не новее → `none`; новее и `shell === null` или `compareVersions(shell, latest.shellMin) >= 0` → `available`; иначе `new-shell`.
- Produces (`shared/release-key.ts`, без импортов): `export const RELEASE_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----…'`.
- Produces (`server/release-sign.ts`): `signRelease(text: string, privateKeyPem: string): string` (base64), `verifyRelease(text: string, signature: string, publicKeyPem: string): boolean` (никогда не бросает).
- `scripts/release-key.ts`: создаёт пару Ed25519 в памяти; закрытый ключ передаёт через stdin в `gh secret set WORKLOG_RELEASE_KEY` (в репозитории `origin`) и в связку ключей мака (`security add-generic-password -U -s worklog-release-key -a worklog -w` — пароль через stdin, не аргументом); переписывает `shared/release-key.ts` открытым ключом. Закрытый ключ не печатается, не пишется на диск и не попадает в аргументы процессов. Отказывается работать, если в связке уже есть `worklog-release-key` (без `--replace`): новый ключ ломает обновления у всех. Перед записью проверяет `gh auth status`. Для тестов — внедряемые `setSecret`, `saveBackup`, `writePublic`.

- [ ] **Step 1: Write the failing tests**

```ts
test('версии сравниваются почисленно', () => {
  assert.ok(compareVersions('2026.12.9', '2026.12.10') < 0);
  assert.ok(compareVersions('2026.12.10', '2026.12.10.1') < 0);
  assert.equal(compareVersions('2026.12.10.0', '2026.12.10'), 0);
});
test('манифест: чужая схема, плохая версия или сумма — null', () => {
  assert.equal(parseReleaseManifest({ ...good, version: '12.20' }), null);
  assert.equal(parseReleaseManifest({ ...good, content: { url: 'http://example.com/a', sha256: hex64 } }), null);
  assert.equal(parseReleaseManifest({ ...good, content: { url: good.content.url, sha256: 'abc' } }), null);
  assert.deepEqual(parseReleaseManifest(good), good);
});
test('новая оболочка нужна, только если она старше shellMin', () => {
  const latest = { ...good, version: '2026.12.20', shellMin: '2026.12.18' };
  assert.equal(releaseCheckOf(latest, '2026.12.20', '2026.12.18'), 'none');
  assert.equal(releaseCheckOf(latest, '2026.12.15', '2026.12.18'), 'available');
  assert.equal(releaseCheckOf(latest, '2026.12.15', '2026.12.01'), 'new-shell');
  assert.equal(releaseCheckOf(latest, '2026.12.15', null), 'available');
});
test('подпись: своя проходит, чужой ключ и правка текста — нет', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const sig = signRelease('{"a":1}', pem);
  assert.equal(verifyRelease('{"a":1}', sig, pub), true);
  assert.equal(verifyRelease('{"a":2}', sig, pub), false);
  assert.equal(verifyRelease('{"a":1}', 'мусор', pub), false);
});
```

- [ ] **Step 2: Run** `node --test shared/model.test.ts server/release-sign.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; `crypto.sign(null, …)` / `crypto.verify(null, …)`.
- [ ] **Step 4: Создать ключ.** Тест `scripts/release-key.test.ts`: закрытый ключ уходит в `setSecret` и `saveBackup`, в stdout и stderr его нет, открытый в `writePublic` совпадает с парой; при существующей копии без `--replace` — отказ без вызовов. Затем один раз выполнить `node scripts/release-key.ts` на машине сопровождающего (вывод — только «секрет сохранён»); закоммитить переписанный `shared/release-key.ts`. Напомнить пользователю перенести копию из «Связки ключей» в менеджер паролей.
- [ ] **Step 5: Run** тесты — PASS. **Commit** `git commit -m "Выпуски: манифест, версии и подпись"`

### Task 4: Проверка новой версии в режиме программы

**Files:**
- Create: `server/release-check.ts`, `server/release-check.test.ts`
- Modify: `server/main.ts:49,156` (выбор источника), `server/config.ts` (`RELEASES_URL`, `SHELL_VERSION`, `CONTENT_VERSION`), `server/update-routes.ts` (`UpdateStatus.page`), `shared/model.ts` (`UpdateStatus`)

**Interfaces:**
- Consumes: `parseReleaseManifest`, `releaseCheckOf`, `verifyRelease`, `RELEASE_PUBLIC_KEY` (Task 3).
- Produces:
  - `type FetchText = (url: string, timeoutMs: number) => Promise<string>`; `httpText: FetchText` — `fetch` с `AbortSignal.timeout`, не-2xx — ошибка.
  - `fetchLatest(fetchText: FetchText, releasesUrl: string, publicKey: string): Promise<ReleaseManifest>` — `${releasesUrl}/latest/download/latest.json` и `.sig`; подпись или разбор не прошли — ошибка «выпуск не подписан Worklog».
  - `createReleaseChecker(opts: { latest: () => Promise<ReleaseManifest>; content: string; shell: string | null; intervalMs: number; onChange: () => void; busy?: () => Promise<boolean> }): UpdateChecker & { manifest(): ReleaseManifest | null }` — тот же контракт, что `createUpdateChecker` (ошибка → `unreachable` для ручной проверки, `none` для состояния).
  - `UpdateStatus` получает `page: string | null` — страница выпуска для `new-shell`; в программе `version` — `CONTENT_VERSION`.
  - `releaseKeyOf(releasesUrl: string, override: string | undefined): string` — `override` (`WORKLOG_RELEASE_PUBLIC_KEY`) принимается только при `releasesUrl` на `http://127.0.0.1`, иначе всегда `RELEASE_PUBLIC_KEY`; `RELEASES_URL` вне `https:` и `127.0.0.1` — ошибка настройки.
  - `RELEASES_URL` — `WORKLOG_RELEASES_URL` или адрес Releases публичного репозитория (тот, что в строке установки README); `CONTENT_VERSION` — поле `version` из `package.json` содержимого; `SHELL_VERSION` — `WORKLOG_SHELL_VERSION` или `null`.

- [ ] **Step 1: Write the failing tests** — подделка `FetchText`:

```ts
test('подписанный манифест читается', async () => {
  assert.deepEqual(await fetchLatest(served({ 'https://example.com/r/latest/download/latest.json': text, '…/latest.json.sig': sig }), 'https://example.com/r', pub), manifest);
});
test('чужая подпись — ошибка, состояние «ничего нового», ручная — unreachable', async () => { … });
test('сеть упала по таймауту — unreachable, сервер жив', async () => { /* FetchText бросает AbortError */ });
test('свой ключ принимается только для 127.0.0.1', () => {
  assert.equal(releaseKeyOf('https://github.com/o/r/releases', 'K'), RELEASE_PUBLIC_KEY);
  assert.equal(releaseKeyOf('http://127.0.0.1:4500', 'K'), 'K');
});
test('статус new-shell несёт страницу выпуска', async () => { … });
test('в клоне источник — git, как раньше', async () => { /* main выбирает updateFacts по INSTALL_MODE: проверяется через существующий тест маршрутов с WORKLOG_INSTALL_MODE=clone */ });
```

- [ ] **Step 2: Run** `node --test server/release-check.test.ts server/update-routes.test.ts` — FAIL.
- [ ] **Step 3: Implement**; таймаут загрузки манифеста 30 с; `UPDATE_CHECK_ON` по-прежнему выключает всё.
- [ ] **Step 4: Run** — PASS. Обновить в `README.md` «Что уходит с машины», пункт GitHub: в программе — `latest.json` и подпись, при обновлении — архив содержимого; о человеке ничего не уходит.
- [ ] **Step 5: Commit** `git commit -m "Режим программы: проверка новой версии на GitHub Releases"`

### Task 5: Обновление содержимого с откатом

**Files:**
- Create: `server/update-program.ts`, `server/update-program.test.ts`, `server/content-dir.ts`
- Modify: `server/update-main.ts` (ветка по режиму), `server/server-process.ts` (`startServer` получает корень версии)

**Interfaces:**
- Consumes: Tasks 1–4; `UpdateRun`, `UPDATE_HEALTH_MS`.
- Produces:
  - `server/content-dir.ts`: `readCurrent(paths): Promise<string | null>`; `writeCurrent(paths, version: string): Promise<void>` (временный файл + `rename`); `versionDir(paths, version): string` = `app/<version>`; `pruneVersions(paths, keep: string[]): Promise<void>`.
  - `interface ProgramUpdateDeps { paths: ReturnType<typeof programPaths>; dataDir: string; profilePath: string; shell: string | null; latest(): Promise<ReleaseManifest>; download(url: string, file: string): Promise<void>; sha256(file: string): Promise<string>; extract(archive: string, dir: string): Promise<void>; cli(version: string, args: string[]): Promise<{ code: number; output: string }>; stopServer(): Promise<void>; startServer(version: string): Promise<void>; healthy(timeoutMs: number): Promise<boolean>; writeRun(run: UpdateRun): Promise<void>; now(): Date; log(message: string): void }`
  - `runProgramUpdate(deps: ProgramUpdateDeps, startedAt: string): Promise<UpdateRun>`
  - Тексты ошибок (строчные, для «Не удалось обновить Worklog: …»): `не удалось скачать новую версию`, `выпуск не подписан Worklog`, `архив новой версии повреждён`, `нужна новая программа Worklog — скачайте её со страницы выпуска`, `нужен новый профиль компании`, `не удалось остановить прежний сервер`, `нет снимка данных`, `новая версия не запустилась`.

Шаги `runProgramUpdate`: манифест → `shellMin` → загрузка в `downloads/` → SHA-256 → распаковка в `app/<v>.next` → проверка `server/main.ts`, `cli/worklog.ts`, `web/dist/web/browser/index.html` → `rename` в `app/<v>` → `profile check` новой версией (код 3 → `profile update`, неудача → ошибка про профиль) → остановить сервер → снимок → `writeCurrent(v)` → запуск новой → здоровье → `pruneVersions([v, прежняя])`, удалить загрузку. Сбой после остановки → `writeCurrent(прежняя)`, `restoreSnapshot`, запуск прежней, `dataRestored` по результату восстановления. Любой сбой до переключения — `app/<v>.next` и загрузка удалены, сервер не останавливался.

`update-main.ts` в программе: `extract` — `tar -xzf <архив> -C <папка>` (на Windows — `%SystemRoot%\System32\tar.exe`); `download` — `fetch` в файл потоком, таймаут 10 мин; `cli(version, args)` — текущий Node с `app/<version>/cli/worklog.ts`; `startServer(version)` — Node с `app/<version>/server/main.ts`, окружение сервера плюс `WORKLOG_SHELL_VERSION`.

- [ ] **Step 1: Write the failing tests** (поддельные deps, настоящая файловая система во временной папке с пробелом и кириллицей):

```ts
test('обновление: распаковано, переключено, старое сверх двух удалено', async t => { /* app/2026.12.01, app/2026.12.10 (current) → 2026.12.20: current=2026.12.20, остались 12.10 и 12.20, phase done */ });
test('сумма не сошлась — ничего не тронуто', async t => { /* phase failed, error 'архив новой версии повреждён', current прежний, нет .next и загрузки, stopServer не вызван */ });
test('в архиве нет index.html — не переключаемся', async t => { … });
test('оболочка старше shellMin — нужна новая программа', async t => { … });
test('профиль устарел и не обновился — нужен новый профиль компании, сервер не останавливался', async t => { … });
test('новая версия не поднялась — прежняя версия и данные из снимка', async t => { /* healthy=false, новая записала todos.json → current прежний, данные как в снимке, dataRestored true, startServer('2026.12.10') вызван последним */ });
test('переключение current атомарно', async t => { /* writeCurrent при существующем current → содержимое заменено, промежуточного файла не осталось */ });
```

- [ ] **Step 2: Run** `node --test server/update-program.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `server/update-run.test.ts` (клон) — PASS без изменений.
- [ ] **Step 5: Commit** `git commit -m "Режим программы: обновление содержимого с откатом"`

### Task 6: Кнопка «нужна новая программа» в окне

**Files:**
- Modify: `web/src/app/update/update-button.ts`, `update-button.html`, `update-button.scss`, `update-button.spec.ts`, `update-store.ts`, `update-store.spec.ts`

**Interfaces:**
- Consumes: `UpdateCheck` с `new-shell`, `UpdateStatus.page` (Tasks 3, 4).

- [ ] **Step 1: Write the failing test** `update-button.spec.ts`: при `check: 'new-shell'`, `page: 'https://example.com/r/tag/v2026.12.20'` — ссылка `<a target="_blank" rel="noopener">` с текстом «Скачать новый Worklog» и `title` «Для этой версии нужна новая программа Worklog — скачайте и установите её поверх»; кнопки «Обновить Worklog» нет. При `page: null` — ничего.
- [ ] **Step 2: Run** `npm run test:web -- update-button` — FAIL.
- [ ] **Step 3: Implement**; стиль — как у `ub__btn`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Окно: ссылка на новую программу, когда обновление по кнопке невозможно"`

### Task 7: Сборка содержимого и выпуск на CI

**Files:**
- Create: `scripts/build-content.ts`, `scripts/build-content.test.ts`, `scripts/release-manifest.ts`, `scripts/release-manifest.test.ts`, `.github/workflows/release.yml`
- Modify: `package.json` (`"version"`, `"worklogShellMin"`, скрипты `content`, `release:manifest`), `CLAUDE.md` (раздел «Выпуски»)

**Interfaces:**
- Consumes: `signRelease`, `parseReleaseManifest`, `VERSION_PATTERN` (Task 3).
- Produces:
  - `CONTENT_PATHS = ['server', 'shared', 'cli', 'skills', 'INSTALL.md', 'README.md', 'package.json', 'web/dist/web/browser'] as const`
  - `buildContent(opts: { rootDir: string; version: string; outDir: string }): Promise<string>` — `outDir/worklog-content-<version>.tar.gz`; без `*.test.ts`, `data/`, `logs/`, `node_modules`; в архивном `package.json` — `version` = `<version>`.
  - `releaseManifest(opts: { version: string; shellMin: string; base: string; files: Record<string, string> }): ReleaseManifest` — `files`: имя файла → путь, суммы считаются; `base` — `https://github.com/<repo>/releases/download/v<version>`; `page` — `https://github.com/<repo>/releases/tag/v<version>`.
  - `release.yml`: на тег `v*` — ubuntu: `npm ci`, `npm ci --prefix web`, `npm test`, `npm run typecheck`, `npm run build`, `npm run content -- <версия из тега>`, `release:manifest` с `WORKLOG_RELEASE_KEY` из секретов → `latest.json`, `latest.json.sig`; создание выпуска и загрузка файлов `gh release create`. Тег, не подходящий под `VERSION_PATTERN`, — сбой задания. Оболочки добавят части 2 и 3 (их файлы попадут в `shells`).

- [ ] **Step 1: Write the failing tests** — `buildContent` на временной копии: в архиве (`tar -tzf`) есть `server/main.ts`, `web/dist/web/browser/index.html`, нет `server/store.test.ts`, нет `data/`; `package.json` внутри с версией. `releaseManifest`: суммы совпадают с `sha256sum`, результат проходит `parseReleaseManifest`; версия `v12` — ошибка.
- [ ] **Step 2: Run** `node --test scripts/build-content.test.ts scripts/release-manifest.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; `scripts/check-leaks.sh` на новых файлах — «Запретных слов нет».
- [ ] **Step 5: Commit** `git commit -m "Выпуски: сборка содержимого и манифеста на CI"`

### Task 8: Проверка пачки целиком на локальном «выпуске»

**Files:** нет новых, кроме правок по найденному.

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — всё зелёное.
- [ ] **Step 2:** Во временной папке собрать две версии содержимого (`npm run content -- 2026.12.20` и `… 2026.12.21`), локальный манифест с тестовым ключом (сгенерированным в той же временной папке; открытый ключ — через `WORKLOG_RELEASE_PUBLIC_KEY`, Task 4 `releaseKeyOf`), раздать их `node:http` на свободном порту.
- [ ] **Step 3:** Развернуть `2026.12.20` в `WORKLOG_HOME=$(mktemp -d)/Мой Worklog/app/…`, `app/current`, запустить сервер с `WORKLOG_PORT=4398`, `WORKLOG_INSTALL_MODE=program`, `WORKLOG_RELEASES_URL=http://127.0.0.1:<порт>`; `POST /api/update/check` → `available`; `POST /api/update` → через `GET /api/update` `phase: done`, `version` новая, `app/` — две версии, есть снимок.
- [ ] **Step 4:** Испортить архив следующей версии → обновление `failed` с «архив новой версии повреждён», версия прежняя.
- [ ] **Step 5:** Остановить только свой сервер (по pid). Записать итог пачки в конец этого плана («Итог пачки 1»: что сделано, что отложено).

## Итог пачки 1

Сделано (`cda4e66..4735687`): режим программы (`server/install-mode.ts`: клон или установленная программа, своя папка `app/`, `data/`, `snapshots/`, `logs/`, `downloads/`), снимки данных копиями с безопасным восстановлением, подписанные выпуски (манифест `latest.json` и подпись Ed25519, сравнение версий, открытый ключ в `shared/`), проверка новой версии на GitHub Releases при старте и раз в 6 часов, обновление содержимого с откатом (`server/update-program.ts`: загрузка, сумма, распаковка в `app/<версия>.next`, снимок данных, переключение `app/current`, перезапуск сервера, откат), кнопка «Скачать новый Worklog» для выпуска, которому нужна новая программа, сборка содержимого (`npm run content`) и манифеста (`npm run release:manifest`) и `release.yml` на CI. Полный набор зелёный: `npm test` 1115, `test:web` 676, typecheck, build.

Проверка на локальном «выпуске» (временная папка `…/Мой Worklog` с пробелом и кириллицей, порт 4398, выпуски на отдельном порту по `http://127.0.0.1`, тестовый ключ внутри временной папки): сервер из `app/2026.12.20` увидел подписанный выпуск `2026.12.21` (`available`); `POST /api/update` завершился `phase: done`, сервер перезапущен из `app/2026.12.21`, `version` новая, в `app/` две версии, есть два снимка данных, `downloads/` пуст. Следующий выпуск с испорченным архивом: обновление `failed` с «архив новой версии повреждён» (сумма не сошлась), `app/current` и версия прежние, `app/<версия>.next` не создан, сервер не перезапускался.

Не проверено глазами: вид кнопки обновления в окне (`inline-flex` на общем `.ub__btn`) — пачка 2 при сборке окна программы.

Отложено в пачки 2–4 (мелочи ревью):
- Пачка 2: `server/app-bundle.ts` запускает `scripts/build-launcher.sh`, которого нет в архиве программы — закрыть по `INSTALL_MODE`; имена файлов оболочек в `release-manifest.ts` сопоставляются нестрого (`name.includes`) — ограничить в пачках 2–3; actions закреплены по основному тегу, не по хэшу.
- Снимки: чистка по имени ломается, если часы пошли назад; два суточных снимка одновременно могут задвоиться; `Env.snapshotsDir` необязателен в режиме программы; `data commit --message` в режиме программы игнорируется; сравнение не видит пустые папки; восстановление принимает пустую папку с именем снимка (данные стираются, копия остаётся до успеха); отсутствующий путь даёт тот же текст «не снимок данных»; сбой переименования при откате затирает исходную ошибку.
- Ключ и CI: `gh` печатает свою строку в stderr (ключа в ней нет); `import.meta.main` требует Node ≥24.2, а `engines` — `>=24` (CI закрепляет ≥24.2); копия ключа в связке ключей — base64 от PEM; повторный запуск после сорвавшегося черновика выпуска требует ручного удаления черновика; исключение `data/`/`logs/` корня в `keep` не проверяется содержательно; двойная пустая строка в `shared/model.test.ts` перед `HEX64`.
- Проверка и текст: тест таймаута зависает только до заголовков; порядок импорта `CONTENT_VERSION`; комментарий про `logs/` в `update-run.ts`.
- Обновление: сбой `writeCurrent(previous)` оставляет `current` на новой версии (описано в коде); неожиданное исключение после `writeCurrent` запускает новую версию без проверки; сбой CLI показывает сырое сообщение; тот же пробел при невыключающемся сервере у обновления клона; нехватка места при распаковке сообщается как «архив повреждён»; в случае «новая версия не останавливается» восстанавливается старый файл профиля, пока новый сервер ещё работает.
- Окно: тернарник в `state` кнопки обновления.

## После итогового ревью

Исправлено (`5457ab3`, `3ff4c24`, `51ce2b5`): выпуск в две задачи — `build` на macOS без секретов и `sign-publish` без пакетов npm с ключом из окружения `release`, actions по хэшу, пробный запуск `workflow_dispatch` без публикации, черновик → загрузка → `--latest`; оболочки по точным именам; обновление программы без git; сверка версии архива с манифестом и проверка версии ответившего сервера; повтор подписи при смене выпуска; «не хватает места на диске»; копия профиля удаляется после отката; `snapshotsDir` обязателен в режиме программы; только что сделанный снимок не удаляется. Полный набор: `npm test` 1133, `test:web` 676, typecheck, build.

До первого тега (сопровождающий): завести окружение `release` в настройках репозитория, перенести в него секрет `WORKLOG_RELEASE_KEY`, удалить секрет уровня репозитория; один раз запустить пробный выпуск.

Контракты для оболочек (пачка 2): всегда писать `app/current`; всегда передавать `WORKLOG_SHELL_VERSION`; перезапускать работающий сервер устаревшей версии; не запускать сервер, пока `update.json` в `running`; если версия из `app/current` не стартует — запускать другую (покрывает и сбой `writeCurrent(previous)`). Первым делом закрыть `server/app-bundle.ts` по `INSTALL_MODE`. Встроенный Node ≥24.2.

Пачка 3 (Windows): `windowsHide: true` у отсоединённых запусков (`server-process.ts`, `main.ts`); повторы `rename` при EPERM/EBUSY (восстановление снимка, переименование версии); прокси для `fetch`; сбой переименования при откате затирает исходную ошибку.

Новые мелочи: `profile update` в режиме программы всё ещё делает `git clone` (вопрос второй части — профиль без git); архив содержимого собирается bsdtar на macOS — задать `COPYFILE_DISABLE=1`, чтобы не попадали `._*`; артефакт в задаче подписи лучше скачивать в `runner.temp`.
