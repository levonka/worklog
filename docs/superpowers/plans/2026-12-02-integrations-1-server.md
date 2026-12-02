# Интеграции, пачка 1: сервер, CLI, doctor, установка — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** всё, что нужно странице «Интеграции» и агенту: состояние интеграций, их настройки с применением без ручного перезапуска, секреты и сертификат Jira, запуск агента на установку, `doctor` без `fail` у неподключённого, CLI `worklog integration`, короткая установка и раздел «Integrations» в INSTALL.md.

**Architecture:** состояние интеграций считает `server/integrations.ts` из тех же проверок, что `doctor` (они экспортируются из `server/doctor.ts`). Настройки пишутся в `~/.config/worklog/env` через `setEnvValue`, после чего отдельный процесс `server/restart-main.ts` (detached, как `update-main.ts`) перезапускает сервер; окно переподключается само. Секреты идут в связку ключей через stdin `security -i`, сертификат — файлом в `~/.config/worklog/`. Установка программ — поручение агенту с новым шаблоном `integration` через существующий `POST /api/agent/runs`.

**Tech Stack:** Node (erasable TS), `node:test`, `shared/model.ts`, macOS `security`.

**Spec:** `docs/superpowers/specs/2026-12-02-integrations-design.md`

**Пачки:** 1 — этот план; 2 — окно: страница «Интеграции» в сайдбаре (строки, шаги Jira с выбором файла и полями, выбор терминала и редактора, кнопки агента и «агент подключает…», ожидание перезапуска), шаг «Подключи Jira» в «Первых шагах», демо, «Что нового», картинка. План 2 пишется перед своей пачкой.

## Global Constraints

- Ничего о компании в коде, тестах, доках, коммитах: адрес Jira — из профиля, в тестах `TEST_PROFILE` и `example.com`.
- Секрет (токен, пароль сертификата) не попадает в ответ API, лог, вывод `doctor`/CLI, текст ошибки, `data/`, аргументы процесса.
- Тесты не трогают настоящую связку ключей, Jira, `~/.config/worklog`, порт 4317: подменяемые пробы и писатели, `WORKLOG_ENV_FILE`/`WORKLOG_PROFILE` на временные пути, `WORKLOG_DATA_DIR=$(mktemp -d)`, свой порт.
- Неподключённая или отключённая интеграция в `doctor` — `skip`, никогда не `fail`.
- Незаданный `WORKLOG_JIRA` — по-прежнему «включена» (старые установки); новая установка с Jira в профиле пишет `WORKLOG_JIRA=off`.
- Незаданный `WORKLOG_EDITOR` — теперь «нет редактора» (было `jetbrains`).
- Erasable TS, `.ts` в импортах, `import type`, без `as` (кроме `as const`), объединения — из `as const` массивов.
- Тесты пишутся вместе с кодом задачи; весь набор (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — один раз в конце пачки.
- Коммиты — одна короткая строка по-русски, без трейлеров; хуки утечек не обходить.
- Минимум комментариев; тексты для людей — по-русски.

## Review Focus

- Пароль сертификата с `"`, `\`, `$`, `'` и пробелом сохраняется в связку ключей ровно как введён; с переводом строки — отказ без записи. Тест — задача 3.
- `security` упал: текст ошибки в ответе и логе не содержит секрета. Тест — задачи 3 и 6.
- Настройка меняется, пока идёт сборка дейлика или обновление: отказ 409 без записи в `env` и без перезапуска. Тест — задача 6.
- Jira включают (`on`), когда шаги пройдены наполовину (токен есть, сертификата нет): отказ с перечнем недостающих шагов, `env` не меняется. Тест — задача 5.
- Расшифровка настроена наполовину (есть `WORKLOG_WHISPER_BIN`, нет модели): `doctor` — `fail` с подсказкой, страница — «Ошибка», а не «не подключена». Тест — задача 2.

---

### Task 1: Модель — интеграции и шаблон агента `integration`

**Files:**
- Modify: `shared/model.ts` (шаблоны агента рядом с `AGENT_TEMPLATES`, `AgentRun`/`AgentRequest`, `agentRunTitle`, `TEMPLATE_TASKS`, `agentPrompt`; новый блок `// integrations` … `// end of integrations`)
- Modify: `server/store.ts` (`startRun`)
- Modify: `server/api.ts` (`POST /api/agent/runs` — поле `integration`)
- Test: `shared/model.test.ts`, `server/store.test.ts`, `server/api.test.ts`

**Interfaces — Produces:**
```ts
export const INTEGRATION_TASKS = ['transcribe-connect', 'transcribe-fix', 'transcribe-remove', 'second-agent-connect', 'second-agent-fix', 'jira-repack', 'jira-fix'] as const;
export type IntegrationTask = (typeof INTEGRATION_TASKS)[number];
/** the phrase the agent gets; INSTALL.md «Integrations» answers each */
export const INTEGRATION_TASK_PHRASES: Record<IntegrationTask, string> = {
  'transcribe-connect': 'подключи расшифровку созвонов в worklog',
  'transcribe-fix': 'почини расшифровку созвонов в worklog',
  'transcribe-remove': 'удали расшифровку созвонов из worklog',
  'second-agent-connect': 'подключи второго агента в worklog',
  'second-agent-fix': 'почини второго агента в worklog',
  'jira-repack': 'перепакуй сертификат jira для worklog',
  'jira-fix': 'почини jira в worklog',
};
// AGENT_TEMPLATES += 'integration'; DIRECTIONLESS_TEMPLATES += 'integration'; AGENT_TEMPLATE_LABELS.integration = 'Интеграция'
// AgentRequest, AgentRun: + integration?: IntegrationTask  (есть ровно при template === 'integration')
export const INTEGRATION_STATES = ['on', 'none', 'off', 'error'] as const;
export type IntegrationState = (typeof INTEGRATION_STATES)[number];
export const JIRA_STEP_STATES = ['done', 'todo', 'skip', 'legacy'] as const;
export type JiraStepState = (typeof JIRA_STEP_STATES)[number];
export interface JiraSteps { cert: JiraStepState; password: JiraStepState; token: JiraStepState }
export interface IntegrationLine { state: IntegrationState; detail: string; fix?: string }
export interface IntegrationsView {
  /** null: no Jira in the profile */
  jira: (IntegrationLine & { steps: JiraSteps; tokenPageUrl: string }) | null;
  transcribe: IntegrationLine;
  /** null: the other agent is neither set nor found on the machine */
  secondAgent: (IntegrationLine & { agent: Agent }) | null;
  terminal: { value: Terminal; installed: Terminal[] };
  editor: { value: Editor | null; installed: Editor[] };
}
export function jiraStepsDone(steps: JiraSteps): boolean            // каждый шаг 'done' или 'skip'
export function jiraIntegrationState(on: boolean, steps: JiraSteps, check: 'ok' | 'fail' | null): IntegrationState
export function jiraTokenPageUrl(jiraUrl: string): string
```

- [ ] **Step 1: Тесты модели** (`describe('интеграции')`):
  - `jiraIntegrationState`: `on` + `'fail'` → `'error'`; `on` + `'ok'` → `'on'`; `off` + все шаги `done`/`skip` → `'off'`; `off` + токен `todo` → `'none'`; `off` + сертификат `legacy` → `'none'`.
  - `jiraTokenPageUrl('https://jira.example.com/')` → `'https://jira.example.com/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens'` (без двойного `/`).
  - `agentPrompt` для `{ template: 'integration', integration: 'transcribe-connect' }`: содержит `TEMPLATE_TASKS.integration` и `«подключи расшифровку созвонов в worklog»`, правило `agent done <runId>`, и не содержит правил о ветке и о записи результатов по скиллам worklog-update/worklog-notes.
  - `agentRunTitle(..., 'integration')` при `integration` → `'Интеграция · подключи расшифровку созвонов в worklog'` (сигнатура получает `integration?: IntegrationTask` третьим параметром).
- [ ] **Step 2: Тесты Store и API:** `startRun` с `template: 'integration'` без `integration` → `ValidationError`; с `integration` у другого шаблона → `ValidationError`; с направлением → `ValidationError` (текст отказа общий для безнаправленных: «Это поручение не привязано к направлению»); удачный run хранит `integration`. `POST /api/agent/runs` с неизвестным `integration` → 400.
- [ ] **Step 3: Реализация.** `TEMPLATE_TASKS.integration = 'Настрой интеграцию Worklog: найди клон (`readlink ~/.local/bin/worklog`), прочитай в его INSTALL.md разделы «Rules» и «Integrations» и сделай то, что там сказано для фразы ниже. Код рабочего проекта не трогай.'` В `agentPrompt` для `integration`: строка задания `Фраза: «<phrase>».`, из правил — только `agent done`. Парсинг в API — `oneOfValue(..., INTEGRATION_TASKS, 'неизвестная интеграция')`.
- [ ] **Step 4: Commit** `git commit -m "Интеграции: модель и поручение агенту на настройку"`

### Task 2: doctor — расшифровка, неподключённые интеграции, редактор по умолчанию

**Files:**
- Modify: `server/doctor.ts`, `server/config.ts`, `cli/setup.ts` (`doctorConfig`)
- Test: `server/doctor.test.ts`, `server/config.test.ts`

**Interfaces — Produces:**
```ts
// CHECK_IDS += 'transcribe' (после 'editor'); DoctorConfig += transcribe: TranscribeConfig
// экспортируются для server/integrations.ts:
export async function p12Check(jira: ProfileJira | undefined, files: JiraFiles, probes: DoctorProbes): Promise<Check>
export async function tokenCheck(...): Promise<Check>
export async function jiraCheck(...): Promise<Check>
export async function transcribeCheck(config: TranscribeConfig, probes: DoctorProbes): Promise<Check>
export async function binProblem(bin: string, name: string): Promise<string | null>
export const INTEGRATIONS_PAGE = 'страница «Интеграции» в окне Worklog'
```

- [ ] **Step 1: Тесты.**
  - `transcribeCheck`: оба (`whisperBin`, `model`) не заданы → `skip`, detail `расшифровка не подключена — ${INTEGRATIONS_PAGE}`; задан один → `fail` «настроена не до конца», `fix` — фраза `INTEGRATION_TASK_PHRASES['transcribe-fix']`; `whisperBin` не исполняемый → `fail`; модели нет файлом → `fail`; `ffmpegBin` голое имя и `probes.run(ffmpegBin, ['-version'])` с кодом ≠ 0 → `fail`; всё есть → `ok`, detail `whisper, модель <basename модели>`.
  - Jira в профиле и `jiraOn: false` → `p12`, `token`, `jira` — `skip` с detail `Jira не подключена — ${INTEGRATIONS_PAGE}`.
  - `editor: null` → `skip` с detail `редактор не выбран — ${INTEGRATIONS_PAGE}`.
  - `config.ts`: без `WORKLOG_EDITOR` `EDITOR === null`; `WORKLOG_EDITOR=vscode` → `{ name: 'vscode', bin: 'code' }` (тест спавном с `WORKLOG_ENV_FILE` на временный файл, как существующие в `config.test.ts`).
- [ ] **Step 2: Реализация.** `EDITOR`: команда только при явном имени редактора. `transcribeCheck` — после `editor` в `runDoctor`; `cli/setup.ts` передаёт `config.TRANSCRIBE`. Подсказки (`fix`) старых проверок Jira, ведущие в INSTALL.md, остаются; `fail` у включённой Jira — без изменений.
- [ ] **Step 3: Commit** `git commit -m "doctor: расшифровка и неподключённые интеграции без ошибок"`

### Task 3: Секреты и сертификат Jira

**Files:**
- Create: `server/integration-secrets.ts`
- Test: `server/integration-secrets.test.ts`

**Interfaces — Produces:**
```ts
export const SECRET_KINDS = ['cert-password', 'token'] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];
export type KeychainWrite = (service: string, secret: string) => Promise<void>;
/** one line for `security -i`: values in double quotes, `\` and `"` escaped */
export function securityAddCommand(service: string, account: string, secret: string): string
export function secretProblem(secret: string): string | null      // пусто, перевод строки, длиннее 4096 → текст причины без значения
export function keychainWriter(securityBin?: string): KeychainWrite // по умолчанию /usr/bin/security; account — os.userInfo().username
export const P12_MAX_BYTES = 64 * 1024;
export async function saveP12(p12Path: string, bytes: Buffer): Promise<void>
```

- [ ] **Step 1: Тесты.**
  - `securityAddCommand('worklog-jira-p12', 'user', 'p a"s\\s$x\'1')` → `'add-generic-password -U -s "worklog-jira-p12" -a "user" -w "p a\\"s\\\\s$x\'1"\n'` (проверено вручную на одноразовой связке ключей: `security -i` сохраняет ровно `p a"s\s$x'1`).
  - `secretProblem`: `''`, `'a\nb'`, строка 4097 символов → не `null`, и текст не содержит значения; `'abc'` → `null`.
  - `keychainWriter(<скрипт-записыватель>)`: команда приходит в stdin, а не в аргументы (скрипт пишет свои `argv` и stdin в файлы во временной папке); скрипт, печатающий stdin в stderr и выходящий с 1 → отказ, в тексте ошибки нет секрета.
  - `saveP12`: создаёт папку с правами 700 и файл 600; повторный вызов заменяет файл; пустой буфер и больше `P12_MAX_BYTES` → `ValidationError`, файл не тронут.
- [ ] **Step 2: Реализация.** `keychainWriter`: `spawn(bin, ['-i'])`, запись `securityAddCommand(...)` и `quit\n` в stdin; успех — код 0 и пустой stderr; ошибка — «Связка ключей не приняла значение (<service>)». `saveP12` — `writeTextAtomic`-подобная запись байтов во временный файл рядом с `chmod 600` и `rename`.
- [ ] **Step 3: Commit** `git commit -m "Интеграции: секреты Jira в связку ключей и сертификат"`

### Task 4: Перезапуск сервера отдельным процессом

**Files:**
- Create: `server/server-process.ts`, `server/restart-main.ts`
- Modify: `server/update-main.ts` (брать общее из `server-process.ts`), `server/main.ts`
- Test: `server/server-process.test.ts`

**Interfaces — Produces:**
```ts
// server/server-process.ts — вынесено из update-main.ts без изменения поведения
export function waitFor(condition: () => Promise<boolean>, timeoutMs: number): Promise<boolean>
export function portFree(port: number): Promise<boolean>
export async function stopServer(port: number, pid: number): Promise<void>
export async function startServer(rootDir: string, env: NodeJS.ProcessEnv): Promise<number>   // pid
export function healthy(port: number, timeoutMs: number): Promise<boolean>
/** pid of whoever listens on the port, via lsof; null when nobody */
export async function listenerPid(port: number): Promise<number | null>
/** node server/restart-main.ts [--pid N], detached, output into logs/server.log */
export function launchRestart(rootDir: string, pid?: number): void
```
`server/restart-main.ts`: pid из `--pid` или `listenerPid(PORT)`; если на порту не Worklog — выход без действий; иначе `stopServer` → `startServer` → `healthy(PORT, 30_000)`, итог одной строкой в лог.

- [ ] **Step 1: Тест** `listenerPid` на порту свободного тестового сервера (`node:http` на порту 0 → его pid `process.pid`) и `null` на свободном порту.
- [ ] **Step 2: Реализация**; `update-main.ts` вызывает общие функции, `update-run.test.ts` проходит без правок.
- [ ] **Step 3: Ручная проверка** (в конце пачки): `WORKLOG_DATA_DIR=$(mktemp -d) WORKLOG_PORT=4398 WORKLOG_UPDATE_CHECK=off WORKLOG_ENV_FILE=<temp> WORKLOG_PROFILE=<missing> node server/main.ts &`, затем `WORKLOG_PORT=4398 node server/restart-main.ts` → через несколько секунд на 4398 отвечает новый pid.
- [ ] **Step 4: Commit** `git commit -m "Перезапуск сервера отдельным процессом"`

### Task 5: Состояние и настройки интеграций

**Files:**
- Create: `server/integrations.ts`
- Test: `server/integrations.test.ts`

**Interfaces — Consumes:** проверки из задачи 2, `IntegrationsView` и `jiraIntegrationState` из задачи 1, `setEnvValue`/`settingProblem` из `server/env-file.ts`, `EDITOR_BINS`.

**Interfaces — Produces:**
```ts
export interface IntegrationsEnv {
  profile: Profile | null;
  envFile: string;
  jiraOn: boolean;
  jiraFiles: JiraFiles;
  transcribe: TranscribeConfig;
  agents: AgentSetup;
  terminal: Terminal;
  editor: EditorCommand | null;
  terminalApps: Record<Terminal, string>;
  probes: DoctorProbes & { findBin(name: string): Promise<string | null> };
}
export async function readIntegrations(env: IntegrationsEnv): Promise<IntegrationsView>
export const INTEGRATION_SETTINGS = ['terminal', 'editor', 'jira', 'second-agent'] as const;
export type IntegrationSetting = (typeof INTEGRATION_SETTINGS)[number];
/** validates, writes the env file; the caller restarts the server */
export async function applyIntegrationSetting(env: IntegrationsEnv, setting: IntegrationSetting, value: string): Promise<void>
/** `command -v` in a login zsh, then realpath; null when not found */
export const findBin: (name: string) => Promise<string | null>
```

- [ ] **Step 1: Тесты `readIntegrations`** (фейковые пробы, временный env-файл, `TEST_PROFILE`):
  - профиль без Jira → `jira: null`; с Jira, `jiraOn: false`, нет файла и секретов → `state 'none'`, шаги `cert/password/token = 'todo'`; `clientCert: false` → `cert`, `password` — `'skip'`; всё есть и `jiraOn: false` → `'off'`; `jiraOn: true` и `jiraCheck` `fail` → `'error'` с `detail`/`fix` проверки; `p12Check` с RC2 → `cert: 'legacy'`. Сетевой `jiraCheck` вызывается только при `jiraOn`.
  - расшифровка: `transcribeCheck` `skip` → `'none'`, `fail` → `'error'`, `ok` → `'on'`.
  - второй агент: основной `claude`, `codex` задан и запускается → `{ agent: 'codex', state: 'on' }`; не задан, `findBin('codex')` нашёл → `'none'`; не задан и не найден → `null`; задан, но не запускается → `'error'`.
  - `terminal.installed` — только приложения, что есть на диске; `editor.installed` — по `findBin(EDITOR_BINS[...])`.
- [ ] **Step 2: Тесты `applyIntegrationSetting`:**
  - `terminal 'iterm'` при установленном iTerm → `WORKLOG_TERMINAL=iterm`; не установленный → `ValidationError`, файл не меняется.
  - `editor 'vscode'` → `WORKLOG_EDITOR=vscode` и `WORKLOG_EDITOR_BIN=<найденный путь>`; `editor 'none'` → `WORKLOG_EDITOR=none`, `WORKLOG_EDITOR_BIN` убран.
  - `jira 'on'` при недопройденных шагах → `ValidationError` «Сначала: сертификат, токен» (перечень недостающих), файл не меняется; при пройденных → `WORKLOG_JIRA=on`; `jira 'off'` → `WORKLOG_JIRA=off`.
  - `second-agent 'off'` → убирает `WORKLOG_CODEX_BIN` (или `WORKLOG_CLAUDE_BIN`, если основной `codex`); `second-agent 'on'` → `ValidationError` «Подключает агент: <фраза second-agent-connect>».
- [ ] **Step 3: Реализация.** Шаги Jira: `cert` — `skip` без `clientCert`, `legacy` по RC2 из `p12Check`, `done` если файл есть; `password` — `skip` без `clientCert`, `done` если в связке ключей есть пароль, который открывает сертификат; `token` — по `tokenCheck`.
- [ ] **Step 4: Commit** `git commit -m "Интеграции: состояние и настройки"`

### Task 6: API интеграций

**Files:**
- Create: `server/integration-routes.ts`
- Modify: `server/api.ts` (подключить маршруты), `server/app.ts` (`AppOptions.integrations`), `server/main.ts` (собрать опции из `config.ts`, `restart: () => launchRestart(ROOT_DIR, process.pid)`)
- Test: `server/integration-routes.test.ts`

**Interfaces — Produces:**
```ts
export interface IntegrationRoutesOptions {
  env: IntegrationsEnv;
  writeSecret: KeychainWrite;
  restart: () => void;
}
export function createIntegrationRoutes(options: IntegrationRoutesOptions | undefined, busy: () => Promise<string | null>): Route[]
```
Маршруты (все вне истории ⌘Z; без опций — 503 «Интеграции недоступны»):
- `GET /api/integrations` → `200 IntegrationsView`.
- `PUT /api/integrations/(terminal|editor|jira|second-agent)` `{ value: string }` → `busy()` не `null` → 409 с его текстом; иначе `applyIntegrationSetting`, `restart()`, `202 { restarting: true }`.
- `PUT /api/integrations/jira/cert` `{ p12: <base64> }` → `saveP12(env.jiraFiles.p12Path, …)`, `200 IntegrationsView['jira']`.
- `PUT /api/integrations/jira/secret` `{ kind: SecretKind, value: string }` → `secretProblem` → 400; `writeSecret(kind === 'token' ? tokenService : keychainService, value)` → `200 IntegrationsView['jira']`.

Если `env.jiraOn`, маршруты `cert` и `secret` после записи тоже вызывают `restart()`: поллер берёт секреты только при старте.

`busy` в `api.ts`: «Идёт сборка дейлика из сессий — поменяйте после неё» при бегущей сборке, «Идёт обновление Worklog» при `updateRunning`.

- [ ] **Step 1: Тесты** (через `createApp` на временной папке и свободном порту, с фейковыми `writeSecret`, `restart`, пробами):
  - `PUT /api/integrations/editor {value:'none'}` → 202, `restart` вызван один раз, в env-файле `WORKLOG_EDITOR=none`.
  - при `busy` → 409, `restart` не вызван, файл не тронут.
  - `PUT /api/integrations/jira/secret {kind:'token', value:'s3cr3t-value'}` → фейк получил сервис `worklog-jira-token`; тело ответа не содержит `s3cr3t-value`; фейк, бросающий ошибку, → ответ 500 без значения в тексте.
  - `value` с переводом строки → 400 без значения в тексте.
  - `PUT /api/integrations/jira/cert` с не-base64 → 400.
  - `secret` при `jiraOn: true` → `restart` вызван; при `jiraOn: false` → нет.
- [ ] **Step 2: Реализация** по интерфейсам; маршруты Jira при профиле без Jira → 409 «В профиле нет Jira».
- [ ] **Step 3: Commit** `git commit -m "Интеграции: API для окна"`

### Task 7: CLI `worklog integration`

**Files:**
- Create: `cli/integration.ts`
- Modify: `cli/setup-commands.ts` (`SETUP_USAGES`, `isSetupCommand`), `cli/setup.ts` (маршрут), `README.md` (список команд)
- Test: `cli/integration.test.ts`

**Interfaces — Consumes:** `readIntegrations`, `applyIntegrationSetting`, `findBin` (задача 5), `launchRestart`, `portFree`/`worklogHealth` (задача 4, `doctor.ts`).

**Interfaces — Produces:**
- `worklog integration list [--json]` — `IntegrationsView` (JSON) или строки `<интеграция>: <состояние по-русски> — <detail>` и `→ <fix>` при ошибке.
- `worklog integration set <terminal|editor|jira|second-agent> <value>` — пишет настройку; если на порту отвечает Worklog — `launchRestart(ROOT_DIR)` и строка «Worklog перезапускается, окно переподключится само».

- [ ] **Step 1: Тесты** (спавн CLI с `WORKLOG_ENV_FILE`, `WORKLOG_PROFILE` на временные пути, `WORKLOG_PORT` на свободный порт): `integration set editor none` → код 0, в файле `WORKLOG_EDITOR=none`, вывода о перезапуске нет; `integration set jira on` с профилем с Jira и без секретов → код 1, текст «Сначала: …»; `integration list --json` → разбираемый JSON с ключами `jira`, `transcribe`, `secondAgent`, `terminal`, `editor`. Связка ключей в тестах — через `WORKLOG_JIRA_KEYCHAIN`/`WORKLOG_JIRA_TOKEN_KEYCHAIN` на несуществующие сервисы; `list` проверяет только ключи ответа (поиск редакторов и агентов зависит от машины).
- [ ] **Step 2: Реализация**; `integration` — setup-команда: `server/config.ts` грузится лениво, как в `doctor`.
- [ ] **Step 3: Commit** `git commit -m "CLI: worklog integration"`

### Task 8: Расшифровка — тексты для неподключённой

**Files:**
- Modify: `server/transcribe.ts` (`TRANSCRIBE_NOT_SET`), `skills/worklog-calls/SKILL.md` (шаг 2)
- Test: `server/transcribe.test.ts` (если проверяет текст)

- [ ] **Step 1:** `TRANSCRIBE_NOT_SET = 'Расшифровка не подключена: страница «Интеграции» в окне Worklog или фраза агенту «подключи расшифровку созвонов в worklog»'`.
- [ ] **Step 2:** `worklog-calls`, шаг 2: на этот ответ — одной строкой предложить подключить (страница или фраза; подключение ставит программы и качает модель, это выбор пользователя), а пока попросить текст или пересказ. Перечень `WORKLOG_WHISPER_*` из скилла убрать.
- [ ] **Step 3: Commit** `git commit -m "Расшифровка: подсказка про страницу интеграций"`

### Task 9: INSTALL.md, скилл worklog-setup, README, спека

**Files:**
- Modify: `INSTALL.md`, `skills/worklog-setup/SKILL.md`, `README.md`, `docs/specs/worklog.md`

- [ ] **Step 1: INSTALL.md «Install».** Шаг 4 — только `WORKLOG_NODE`, `WORKLOG_AGENT`, путь к своему агенту, `WORKLOG_GITLAB_USER`; второй агент, терминал и редактор не спрашивать. Редактор: если `command -v` находит ровно один из `webstorm`/`idea`, `code`, `cursor` — поставить его через `worklog integration set editor <имя>` без вопроса; ноль или больше одного — не трогать. Шаг 6 Jira: вместо настройки — `worklog config set WORKLOG_JIRA off`, если в профиле есть Jira. Таблица шагов: шаг 4 — `env`, `chrome`, `agents`; шаг 6 убрать. Шаг 10: Jira — `skip` «не подключена»; в конце сказать, что Jira, расшифровка, второй агент, терминал и редактор подключаются на странице «Интеграции» в окне (или фразой агенту), и перечислить фразы. Правило «продолжи установку»: про отложенную Jira — убрать вопрос.
- [ ] **Step 2: INSTALL.md, новый раздел «Integrations»** (между «Update the profile» и «Uninstall»): общие правила (согласие на каждую установку, `doctor` после, секреты агент не вводит — направляет на страницу «Интеграции»); по одному подразделу на каждую фразу `INTEGRATION_TASK_PHRASES` и на «подключи jira», «отключи/проверь <интеграцию>»:
  - **Расшифровка — подключить:** `brew install ffmpeg whisper-cpp` с согласия (brew не пишется под пользователем — сказать и остановиться); модель в `~/.local/share/whisper/` (по умолчанию `ggml-large-v3-turbo-q5_0.bin` с Hugging Face — около 550 МБ, предупредить о размере, предложить меньшую `ggml-small.bin` при нехватке места); `worklog config set WORKLOG_WHISPER_BIN|WORKLOG_WHISPER_MODEL|WORKLOG_FFMPEG_BIN` полными путями; `WORKLOG_WHISPER_LANG` — только если коллега хочет не автоопределение; проверка — строка `transcribe` в `doctor` и `worklog call transcribe` на 10-секундном куске, созданном `ffmpeg -f lavfi -i sine=d=10`.
  - **Расшифровка — починить / удалить:** по `fix` из `doctor`; удалить — снять настройки (`worklog config set <ИМЯ> ''`), модель, brew-пакеты — только с отдельного согласия.
  - **Второй агент — подключить / починить:** путь (`realpath`, не `fnm_multishells`), `npm run skills` в клоне, разрешения как в шаге 7; повторное подключение — те же шаги, уже сделанное пропустить.
  - **Jira — подключить:** направить на страницу «Интеграции» (файл, пароль, токен вводит коллега там); **перепаковать** — нынешний блок про RC2; **починить** — по `fix` из `doctor`, VPN, корневой сертификат.
  - **Терминал, редактор, Jira вкл/выкл, второй агент выкл:** `worklog integration set …` без вопросов.
- [ ] **Step 3: INSTALL.md «Uninstall»:** шаг 4 — плюс модель из `~/.local/share/whisper/`, если её ставил Worklog; в отчёте — brew-пакеты расшифровки среди того, что коллега может убрать сам.
- [ ] **Step 4: `skills/worklog-setup/SKILL.md`:** в описание — «подключи расшифровку / jira / второго агента в worklog», «отключи…», «удали расшифровку из worklog», «перепакуй сертификат jira»; в маршрутизацию — раздел «Integrations».
- [ ] **Step 5: README:** «Что появляется на машине» — модель расшифровки и brew-пакеты, только если подключали; «Что уходит с машины» — подключение расшифровки качает модель с Hugging Face и пакеты brew; скилл `worklog-calls` в списке скиллов (его нет в перечне «Их пять» — поправить число); абзац о странице «Интеграции». Спека `docs/specs/worklog.md`: настройки машины (умолчание редактора, `WORKLOG_JIRA` у новой установки), цель «Интеграции по требованию».
- [ ] **Step 6: Commit** `git commit -m "Установка без Jira, терминала и редактора; раздел интеграций"`

### Конец пачки

- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — все зелёные.
- [ ] Ручная проверка из задачи 4 и `worklog integration list` на настоящей машине (только чтение).
- [ ] Пачку 1 не пушить без пачки 2: INSTALL.md и README уже отправляют вводить секреты Jira на страницу «Интеграции», а самообновление по кнопке подтянуло бы пачку без страницы. «Итог пачки 1» — в конце этого файла.

## Итог пачки 1

Сделано: `03ab7da`..`75ffdd4` и правки ревью; проверки — `npm test` 754/754, typecheck, `test:web` 504/504, сборка; перезапуск вручную на временном порту, `integration list` на настоящей машине.

Решения по ходу:
- Проверка открытия сертификата вынесена из `p12Check` в `p12Opens`: шаги Jira берут её, а не разбирают текст проверки.
- Маршруты настроек — `PUT`; `ValidationError` в 400 переводит общий `errorAnswer`.
- Состояние интеграций читает `env` заново на каждый запрос (`integrationSettings()` в `config.ts`); остальной сервер берёт настройки при старте.
- `worklog integration set` при запущенном Worklog идёт через его API: тот же отказ, пока собирается дейлик или идёт обновление, и перезапуск в окружении сервера, а не агента. `worklog integration restart` — для настроек, поменянных через `config set` (второй агент, сертификат, корневой сертификат).
- Секрет или сертификат при включённой Jira: отказ, пока сервер занят; ответ собирается до перезапуска.
- JetBrains ищется по `webstorm`, затем `idea`.
- `security -i` завершается концом ввода: `quit` для него не команда и роняет запуск (проверено на одноразовой связке ключей).

Отложенные мелочи ревью:
- Мусор вместо `.p12` считается неверным паролем: шаг пароля будет просить пароль снова.
- `saveP12` ставит 700 на папку сертификата, даже если `WORKLOG_JIRA_P12` указывает вне `~/.config/worklog`.
- Без `WORKLOG_FFMPEG_BIN` сервер из ярлыка не видит ffmpeg из brew (голый PATH): страница покажет ошибку, `doctor` из оболочки — нет.
- `findBin` — `zsh -lc` без `.zshrc` и первая строка вывода; четыре оболочки на каждый `GET /api/integrations`.
- Редактор пишется двумя `setEnvValue` без общей блокировки.
- «отключена; сертификат и токен сохранены» — и для Jira без сертификата.
- Два быстрых перезапуска подряд оставляют в логе «порт занят».
- Проверка расшифровки в INSTALL.md оставляет `worklog-call-*` во временной папке; на синусе whisper может выдать пустой текст.
- Тест `integration list` читает связку ключей (несуществующие имена) и ищет программы на машине.
