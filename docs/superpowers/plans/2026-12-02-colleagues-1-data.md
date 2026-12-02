# Коллеги, пачка 1: данные, сервер, CLI, скиллы — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** коллеги, упоминания, созвоны и договорённости в данных Worklog, с API для окна и CLI для агента; агент заводит коллег, пишет договорённости и разбирает видеозапись созвона.

**Architecture:** новые сущности — поля `WorklogState` (`colleagues`, `agreements` — JSON-файлы, `calls` — `.md` по одному на созвон, как заметки), так что запись, атомарность и ⌘Z работают через существующий `Store.mutate`. Упоминание — метка `@[Имя](id)` внутри обычных строк; чистые функции модели превращают её в `@Имя` для CLI, в имя для внешних текстов и обратно. История коллеги считается функцией модели из данных.

**Tech Stack:** Node (erasable TS), `node:test`, общий `shared/model.ts`.

**Spec:** `docs/superpowers/specs/2026-12-02-colleagues-design.md`

**Пачки:** 1 — этот план; 2 — окно: страница «Коллеги» (список, карточка, история, архив, день рождения, «＋ Договорённость»), плашки упоминаний и карточка при наведении; 3 — выбор по `@` в полях, созвоны и договорённости в ленте направления и правка созвона, метка созвона у дела, демо, «Что нового», спека `docs/specs/worklog.md`. Планы 2 и 3 пишутся перед своей пачкой.

## Global Constraints

- Ничего о компании и людях в коде, тестах, доках, коммитах: только выдуманные имена (Олег Смирнов, Марина Соколова, Вера Козлова, Игорь Лебедев), `example.com`.
- Тесты не пишут в `data/`: `WORKLOG_DATA_DIR=$(mktemp -d)`; спавн CLI/сервера — с `WORKLOG_PROFILE`/`WORKLOG_ENV_FILE` на тестовые пути.
- Erasable TS, `.ts` в импортах, `import type`, без `as` (кроме `as const`), объединения — из `as const` массивов.
- Тесты пишутся вместе с кодом задачи; весь набор (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — один раз в конце пачки (правило пачек отменяет «watch it fail» после каждой задачи).
- Коммиты — одна короткая строка по-русски, без трейлеров; хуки утечек не обходить.
- Минимум комментариев; тексты для людей — по-русски.
- Формат данных: старые данные читаются без миграции (нет файлов — пустые списки; строки без метки — как раньше).

## Review Focus

- Текст с `@` не про коллегу (адрес `a@b.com`, `@here`, `@` в конце строки): адрес и одиночный `@` проходят как текст; `@слово` в начале слова без такого коллеги — ошибка CLI с подсказкой. Тест — задача 2.
- Два коллеги с именами, где одно — начало другого («Олег» и «Олег Смирнов»): `@Олег Смирнов` берёт самое длинное совпадение. Тест — задача 2.
- Переименование коллеги: старые метки показываются новым именем. Тест — задача 2.
- Удаление направления, у которого есть созвоны и договорённости: ссылка на направление снимается, записи остаются. Тест — задача 4.
- Созвон с пустой расшифровкой и расшифровкой, содержащей `---`: файл читается обратно тем же созвоном. Тест — задача 3.

---

### Task 1: Модель — коллеги, созвоны, договорённости, день рождения, поиск

**Files:**
- Modify: `shared/model.ts` (типы рядом с `Note`, `WorklogState`, `EMPTY_STATE`; функции — новым блоком `// colleagues` … `// end of colleagues`)
- Test: `shared/model.test.ts`

**Interfaces — Produces:**
```ts
export interface Colleague { id: string; name: string; position?: string; team?: string; areas: string[]; contact?: string;
  /** MM-DD or YYYY-MM-DD */ birthday?: string; note?: string; archivedAt?: string; createdAt: string; updatedAt: string }
export interface Call { id: string; startedAt: string; durationMin?: number; participantIds: string[]; directionId?: string;
  summary: string; outcomes: string[]; transcript: string; createdAt: string; updatedAt: string }
export interface Agreement { id: string; /** YYYY-MM-DD */ date: string; text: string; participantIds: string[]; directionId?: string; url?: string; createdAt: string }
// Todo: + callId?: string
// WorklogState: + colleagues: Colleague[]; calls: Call[]; agreements: Agreement[]  (EMPTY_STATE — frozen [])
export function parseBirthday(raw: string): string | null            // 'MM-DD' | 'YYYY-MM-DD' | null; проверяет число и месяц, 02-29 допустим
export function birthdayMark(birthday: string | undefined, today: Date): 'today' | 'sat' | 'sun' | null
export function colleagueMatches(colleague: Colleague, query: string): boolean
export function sortColleagues(colleagues: readonly Colleague[], today: Date): Colleague[]
```

- [ ] **Step 1: Тесты** в `shared/model.test.ts`, `describe('коллеги')`:
  - `parseBirthday`: `'03-14'`→`'03-14'`, `'1990-03-14'`→`'1990-03-14'`, `'02-29'`→`'02-29'`, `'13-01'`/`'02-30'`/`'14.03'`→`null`.
  - `birthdayMark` (локальные даты через `new Date(y, m, d)`): ДР в этот день → `'today'`; ДР в субботу 2026-12-05, сегодня пятница 2026-12-04 → `'sat'`; в воскресенье 2026-12-06, пятница 2026-12-04 → `'sun'`; в субботу, а сегодня суббота → `'today'`; `'02-29'` в 2027-02-28 (вс) — в пятницу 2027-02-26 → `'sun'`, в 2028-02-29 → `'today'`; `undefined` → `null`.
  - `colleagueMatches`: подстрока без учёта регистра в name, position, team, areas, contact, note; пустой запрос → `true`.
  - `sortColleagues`: сначала действующие с `birthdayMark !== null`, потом действующие по имени (`localeCompare('ru')`), архивные в конце по имени.
- [ ] **Step 2: Реализация.** `birthdayMark`: месяц-день ДР в году `today` (02-29 в невисокосный → 02-28); `'today'` при совпадении; если `today` — пятница и ДР — следующие суббота/воскресенье → `'sat'`/`'sun'`. Архивность в `birthdayMark` не учитывается — это делает вызывающий (`sortColleagues` и окно проверяют `archivedAt`).
- [ ] **Step 3: Commit** `git commit -m "Коллеги: модель, день рождения и поиск"`

### Task 2: Модель — упоминания

**Files:**
- Modify: `shared/model.ts` (блок colleagues)
- Test: `shared/model.test.ts`

**Interfaces — Produces:**
```ts
/** stored: @[Олег Смирнов](mw3mg6dz9eo1); the name is the one at writing time, shown only when the id is gone */
export const MENTION_PATTERN: RegExp  // /@\[([^\]\n]+)\]\(([a-z0-9]+)\)/g
export function mentionToken(colleague: Pick<Colleague, 'id' | 'name'>): string
export function mentionIds(text: string): string[]
export type MentionStyle = 'plain' | 'at'
/** tokens → the current name ('plain': «Олег Смирнов»; 'at': «@Олег Смирнов») */
export function renderMentions(text: string, colleagues: readonly Colleague[], style: MentionStyle): string
export type MentionParse = { text: string } | { error: string }
/** `@Полное Имя` or `@<id>` at a word start → tokens; longest name wins, case-insensitive; existing tokens stay */
export function parseMentions(text: string, colleagues: readonly Colleague[]): MentionParse
/** every token of `id` → its plain current name */
export function unlinkMentions(text: string, colleague: Pick<Colleague, 'id' | 'name'>): string
```

- [ ] **Step 1: Тесты** (`describe('упоминания')`, коллеги «Олег» id `a1`, «Олег Смирнов» id `a2`, «Марина Соколова» id `a3`):
  - `parseMentions('спросил @Олег Смирнов про 409', …)` → `{ text: 'спросил @[Олег Смирнов](a2) про 409' }`; `'@олег смирнов'` → метка с именем из данных; `'@Олег, привет'` → `@[Олег](a1), привет`; `'@a3 ок'` → метка Марины.
  - адрес `'почта oleg@example.com'` и `'итог: @'` и `'email@[x]'` — без изменений.
  - `'@Волков подтвердил'` → `{ error }`, текст ошибки содержит `@Волков` и «worklog colleague add».
  - уже сохранённая метка проходит без изменений (идемпотентность: `parseMentions(renderMentions(t,'at'))` даёт `t`).
  - `renderMentions` после переименования `a2` в «Олег Смирнов-Волков»: `'plain'` → новое имя; метка с неизвестным id → имя из метки.
  - `mentionIds` → `['a2','a3']` без повторов; `unlinkMentions` → имя обычным текстом.
- [ ] **Step 2: Реализация.** `@` считается началом упоминания, только если перед ним начало строки или не буква/цифра/`.`/`_`/`-`; после него буква. Кандидаты — коллеги, чьё имя (без учёта регистра) совпадает с текстом после `@` и за которым идёт не буква/цифра; берётся самое длинное; иначе `@<id>` по точному id; иначе ошибка `Нет коллеги «@<слово>». Заведите его: worklog colleague add "<имя>" — или уберите @`.
- [ ] **Step 3: Commit** `git commit -m "Коллеги: упоминания в тексте"`

### Task 3: Модель — история коллеги; файл созвона

**Files:**
- Modify: `shared/model.ts` (блок colleagues)
- Create: `server/call-file.ts` (по образцу `server/note-file.ts`)
- Test: `shared/model.test.ts`, `server/call-file.test.ts`

**Interfaces — Produces:**
```ts
export const HISTORY_KINDS = ['call', 'agreement', 'event', 'todo', 'direction', 'note'] as const
export type HistoryKind = (typeof HISTORY_KINDS)[number]
export const HISTORY_FILTERS = ['all', 'calls', 'agreements', 'tasks', 'notes'] as const   // «все · созвоны · договорённости · задачи · знания»
export type HistoryFilter = (typeof HISTORY_FILTERS)[number]
export interface ColleagueHistoryEntry { kind: HistoryKind; at: string; id: string; directionId?: string; text: string; done?: boolean }
export function colleagueHistory(state: WorklogState, colleagueId: string): ColleagueHistoryEntry[]   // новое сверху
export function historyEntriesFor(entries: readonly ColleagueHistoryEntry[], filter: HistoryFilter): ColleagueHistoryEntry[]
// server/call-file.ts
export function serializeCall(call: Call): string
export function parseCall(id: string, text: string): Call | null
```

- [ ] **Step 1: Тесты `colleagueHistory`:** состояние с коллегой `c1`: созвон с `c1` в `participantIds` (`at` = `startedAt`, `text` = `summary`); договорённость с `c1` (`at` = `date`); событие направления `d1` с меткой `c1` (`kind 'event'`, `directionId 'd1'`, `at` события); дело с меткой в `text` и дело с меткой в `requestedBy` (`kind 'todo'`, `done`, `at` = `createdAt`); направление с меткой в `waitingFor` (`kind 'direction'`, `at` = `updatedAt`, `text` = title); заметка с меткой в `body` (`kind 'note'`, `at` = `updatedAt`, `text` = title). Порядок — по `at` убыванием; пример онбординга (`example`) не входит. `text` событий и дел — `renderMentions(…, 'plain')`. `historyEntriesFor('tasks')` → только `event`, `todo`, `direction`; `'calls'` → `call`; `'notes'` → `note`.
- [ ] **Step 2: Тесты `call-file`:** круг `parseCall(id, serializeCall(call))` равен `call` для созвона с пустой расшифровкой, без `durationMin`/`directionId`, и с расшифровкой, где есть строки `---` и пустые строки в начале и конце внутри текста (обрезаются только переводы строк по краям, как у заметок); чужой текст → `null`.
- [ ] **Step 3: Реализация.** Метаданные `call-file`: `startedAt`, `durationMin` (если есть), `participants`, `direction` (если есть), `summary`, `outcomes`, `createdAt`, `updatedAt` — по строке `key: <JSON>`, тело — расшифровка. Общий разбор `---`-шапки вынести из `note-file.ts` в функцию `parseFrontMatter(text): { meta: Record<string, unknown>; body: string } | null` в `note-file.ts` и использовать в обоих.
- [ ] **Step 4: Commit** `git commit -m "Коллеги: история и файл созвона"`

### Task 4: Store — чтение, запись, операции

**Files:**
- Modify: `server/store.ts`
- Test: `server/store.test.ts` (или файл, где тестируются заметки — найти по `createNote`)

**Interfaces — Consumes:** типы и функции задач 1–3. **Produces:**
```ts
export interface ColleagueInput { name: string; position?: string; team?: string; areas?: string[]; contact?: string; birthday?: string; note?: string }
export interface ColleaguePatch { name?: string; position?: string | null; team?: string | null; areas?: string[]; contact?: string | null; birthday?: string | null; note?: string | null; archived?: boolean }
export interface AgreementInput { text: string; participantIds: string[]; date?: string; directionId?: string; url?: string }
export interface CallInput { startedAt: string; durationMin?: number; participantIds: string[]; directionId?: string; summary?: string; outcomes?: string[]; transcript?: string }
export interface CallPatch { summary?: string; outcomes?: string[] }
// Store:
createColleague(input: ColleagueInput): Promise<Colleague>
updateColleague(id: string, patch: ColleaguePatch): Promise<Colleague>
deleteColleague(id: string): Promise<void>
addAgreement(input: AgreementInput): Promise<Agreement>
deleteAgreement(id: string): Promise<void>
addCall(input: CallInput): Promise<Call>
updateCall(id: string, patch: CallPatch): Promise<Call>
deleteCall(id: string): Promise<void>
// NewTodoInput: + callId?: string
```

- [ ] **Step 1: Тесты** (временная папка):
  - `createColleague`: пустое имя → `ValidationError`; имя, совпадающее с другим без учёта регистра → `ValidationError` «Коллега с таким именем уже есть»; `birthday` через `parseBirthday`, неверный → `ValidationError`; `areas` обрезаются, пустые выкидываются; файл `colleagues.json` появляется.
  - `updateColleague`: `archived: true` ставит `archivedAt`, `false` снимает; `null` у необязательного поля удаляет его; `updatedAt` меняется только при изменении.
  - `deleteColleague`: участник созвона или договорённости → `ConflictError` с «отправьте в архив»; иначе метки во всех текстах (todo `text`/`requestedBy`/`note`, repeat `text`/`requestedBy`, direction `waitingFor` и `events[].text`, note `body`, call `summary`/`outcomes`, agreement `text`) становятся именем.
  - `addAgreement`: неизвестный id участника → `ValidationError`; пустой список участников → `ValidationError`; `date` по умолчанию — сегодня (`localDate`); `directionId` проверяется.
  - `addCall` пишет `calls/<id>.md`, читается обратно; `updateCall` меняет `summary`/`outcomes` и `updatedAt`; `deleteCall` убирает файл и снимает `callId` у дел.
  - `addTodo({ …, callId })` с неизвестным созвоном → `ValidationError`.
  - `deleteDirection` снимает `directionId` у созвонов и договорённостей, записи остаются.
  - старая папка данных без новых файлов читается: `colleagues`, `calls`, `agreements` — `[]`.
- [ ] **Step 2: Реализация.** Файлы: `colleagues.json` и `agreements.json` (пишутся только когда список не пуст — как `repeats.json`), `calls/<id>.md` (`readRecords(…, '.md', parseCall)`; `writeFiles` уже пишет `.md` текстом). Гарды `isColleague`, `isAgreement` рядом с прочими; `isTodo` принимает `callId`.
- [ ] **Step 3: Commit** `git commit -m "Коллеги: хранение и операции в Store"`

### Task 5: API для окна

**Files:**
- Modify: `server/api.ts`
- Test: `server/api.test.ts`

**Interfaces — Produces** (все — внутри `routes`, то есть в ⌘Z):
- `POST /api/colleagues` `{ name, position?, team?, areas?, contact?, birthday?, note? }` → 201 `Colleague`
- `PATCH /api/colleagues/:id` `{ name?, position?|null, team?|null, areas?, contact?|null, birthday?|null, note?|null, archived? }` → 200
- `POST /api/agreements` `{ text, participantIds, date?, directionId?, url? }` → 201; `DELETE /api/agreements/:id` → 204
- `PATCH /api/calls/:id` `{ summary?, outcomes? }` → 200; `DELETE /api/calls/:id` → 204
- `POST /api/todos` принимает `callId?`

- [ ] **Step 1: Тесты:** создание коллеги и его видимость в `GET /api/state`; `PATCH … { archived: true }` и `POST /api/undo` возвращает без архива; `ValidationError` → 400; `DELETE /api/calls/:id` неизвестного → 404.
- [ ] **Step 2: Реализация** — по образцу маршрутов заметок, хелперы `readObject`/`optionalString`/`nullableString`.
- [ ] **Step 3: Commit** `git commit -m "Коллеги: API"`

### Task 6: CLI — коллеги, договорённости, созвоны, упоминания в текстах

**Files:**
- Create: `server/resolve-colleague.ts` (`resolveColleague(colleagues, ref): Colleague` — id, имя без учёта регистра с `@` или без, иначе единственная подстрока имени; несколько → ошибка со списком `id имя`)
- Modify: `cli/commands.ts`, `README.md` (список команд)
- Test: `cli/cli.test.ts`

**Interfaces — Produces** (`USAGES`):
```
colleague add <name> [--position T] [--team T] [--area A]... [--contact T] [--birthday MM-DD|YYYY-MM-DD] [--note T]
colleague edit <ref> [--name T] [--position T|--no-position] [--team T|--no-team] [--area A]... [--no-areas] [--contact T|--no-contact] [--birthday D|--no-birthday] [--note T|--no-note] [--archive|--unarchive]
colleague show <ref> [--json]
colleague list [--search Q] [--json]
colleague rm <ref>
agreement add <text> --with REF... [--date YYYY-MM-DD] [--dir REF] [--link URL]
agreement rm <id>
call add --with REF... --at "YYYY-MM-DD HH:MM" [--duration MIN] [--dir REF] [--summary T] [--outcome T]... [--transcript FILE]
call show <id> [--transcript] [--json]
call rm <id>
call transcribe <video> [--json]          (задача 7)
todo add … [--call ID]
```

- [ ] **Step 1: Тесты:**
  - `colleague add "Олег Смирнов" --position "Бэкенд-разработчик" --area "бэк: платежи" --birthday 03-14` печатает id; `colleague list --search бэк` — строка `id  Олег Смирнов · Бэкенд-разработчик · бэк: платежи`; архивный — с ` · в архиве`; с ДР сегодня — с ` · 🎂 сегодня` (`🎂 в субботу`/`в воскресенье` по `birthdayMark`).
  - `colleague show` печатает поля и последние 10 записей истории `дата · вид · текст`; `--json` — `{ colleague, history }`.
  - `event <ref> "Обсудил с @Олег Смирнов формат"` сохраняет метку; `dir show --json` и `state` показывают `@Олег Смирнов`; `event <ref> "@Волков ок"` → код 1 и подсказка `colleague add`.
  - `todo add "проверить" --from "@Олег Смирнов"` хранит метку в `requestedBy`; `--from Олега` — строку как раньше; `--call <id>` ставит `callId`.
  - `dir status <ref> wait --waiting "@Марина Соколова"` — метка; `--waiting девопсы` — строка.
  - `note add/edit --body` с `@Имя` — метка; `note show` — `@Имя`.
  - `call add --with "Олег Смирнов" --with "Марина Соколова" --at "2026-12-01 15:00" --outcome "бэк отдаёт status" --transcript <file>` печатает id; `call show <id>` без `--transcript` расшифровку не печатает, с ним — печатает.
  - `agreement add "409 показываем как «повторите позже»" --with "Олег Смирнов"` печатает id; `agreement rm` удаляет.
  - `colleague rm` участника созвона → код 1 и «в архив».
- [ ] **Step 2: Реализация.** Все входящие тексты (`event`, `todo add` text/`--from`, `todo edit --note`, `dir add/status --waiting`, `repeat add` text/`--from`, `note add/edit --body`, `agreement add`, `call add --summary/--outcome`) проходят `parseMentions(text, state.colleagues)`; для `--from`/`--waiting` — только если значение начинается с `@`. Весь вывод CLI (текст и `--json`) — через `renderMentions(…, 'at')`: для `--json` — сериализовать и прогнать строку JSON через `renderMentions` нельзя (экранирование) — пройти по объектам и заменить строковые поля функцией `renderDeep(value, colleagues)`. `--at` — локальное время → ISO. `--transcript FILE` читает файл (UTF-8). В `stateLine`/`todoLine` подставлять отрендеренные строки.
- [ ] **Step 3: Commit** `git commit -m "Коллеги: CLI и упоминания в текстах"`

### Task 7: Расшифровка созвона и внешние тексты

**Files:**
- Create: `server/transcribe.ts`, `server/transcribe.test.ts`
- Modify: `server/env-file.ts` (`SETTINGS` + `WORKLOG_WHISPER_BIN`, `WORKLOG_WHISPER_MODEL`, `WORKLOG_WHISPER_LANG`, `WORKLOG_FFMPEG_BIN`), `cli/commands.ts` (`call transcribe`), `shared/model.ts` (`periodDigest`, `agentPrompt`)
- Test: `shared/model.test.ts`

**Interfaces — Produces:**
```ts
export interface TranscribeConfig { whisperBin: string | undefined; model: string | undefined; lang: string; ffmpegBin: string; tmpDir: string }
export type TranscribeRunner = (bin: string, args: string[]) => Promise<void>
export async function transcribe(video: string, config: TranscribeConfig, run: TranscribeRunner): Promise<{ transcriptPath: string; durationMin: number | null }>
```
- `call transcribe <video>`: нет `WORKLOG_WHISPER_BIN` или `WORKLOG_WHISPER_MODEL` → код 1 и текст «Расшифровка не настроена: задайте WORKLOG_WHISPER_BIN и WORKLOG_WHISPER_MODEL (worklog config set …)». Иначе печатает путь к `.txt` и длительность.

- [ ] **Step 1: Тесты `transcribe`** с записывающим `run`: вызовы `ffmpeg -i <video> -vn -ac 1 -ar 16000 -c:a pcm_s16le <tmp>/audio.wav -y` и `whisper -m <model> -l <lang> -f <tmp>/audio.wav -otxt -of <tmp>/transcript -np`; `lang` по умолчанию `auto`; нет файла видео → ошибка «Нет файла: …»; ошибка `run` пробрасывается с текстом. Длительность — из `ffprobe`? Нет: из размера `audio.wav` (`(bytes - 44) / 32000 / 60`, округлить) — без лишней программы.
- [ ] **Step 2: Тесты внешних текстов:** `periodDigest` даёт тексты событий, дел и `waiting` с именами без `@` и без меток; `templateText` содержит «Олег Смирнов»; `agentPrompt` для направления с событием-меткой содержит имя без `@[`.
- [ ] **Step 3: Реализация.** `periodDigest` копирует события/дела с `renderMentions(…, 'plain')`; `agentPrompt` прогоняет итоговую строку через `renderMentions(…, 'plain')`. Настройки читаются в `cli` через `server/config.ts` (как прочие), `ffmpeg` по умолчанию `ffmpeg`, временная папка — `mkdtemp(os.tmpdir()/worklog-call-)`.
- [ ] **Step 4: Commit** `git commit -m "Коллеги: расшифровка созвона и имена во внешних текстах"`

### Task 8: Скиллы и документация

**Files:**
- Modify: `skills/worklog-update/SKILL.md` (description + раздел «Коллеги и упоминания» + строки таблицы), `README.md` (CLI, настройки whisper — в разделе настроек, «необязательно»), `CLAUDE.md` (Layout: `server/call-file.ts`, `server/transcribe.ts`, `server/resolve-colleague.ts`; файлы `data/colleagues.json`, `data/agreements.json`, `data/calls/`)
- Create: `skills/worklog-calls/SKILL.md` (разбор созвона)
- Modify: `scripts/install-skills.sh` и его тест, если список скиллов там перечислен явно

- [ ] **Step 1: `worklog-update`:**
  - description: + «a colleague («Олег Смирнов — бэкенд, платежи»), who does what («кто у нас по бэку?»), an agreement with a colleague».
  - Перед записью любого текста с людьми — `colleague list --json` один раз за разговор; имя из фразы в любом падеже («Олега», «с Мариной») превращать в `@Полное Имя` по списку; двое подходят — спросить; нет в списке — предложить завести (`colleague add`) и только потом писать.
  - `--from`: `"@Полное Имя"` для коллеги, иначе строка как раньше (заменить «name in genitive»).
  - Таблица: коллега (`colleague add/edit`), «ушёл из компании» (`colleague edit --archive`), «кто у нас по X / что решали с Y» (`colleague list --search X`, `colleague show Y` — ответ одной-двумя строками), договорённость (`agreement add … --with … [--link]`).
  - Event texts: упоминание `@Полное Имя` вместо склонённого имени («Обсудил с @Олег Смирнов формат статуса»).
- [ ] **Step 2: `worklog-calls`** (description: «Use when the user gives a call recording or asks to record a call/meeting — «разбери созвон ~/Movies/….mov», «запиши созвон с Олегом»»): шаги из спеки «Разбор созвона» — `call transcribe` (долго: запускать в фоне, если позволяет агент), при «не настроено» — сказать и попросить текст; черновик (дата и длительность, участники по `colleague list`, направление по `state`, «о чём говорили», «договорились», кандидаты в дела «от @…») → правки и подтверждение → `call add … --transcript <путь>` и `todo add … --from "@…" --call <id>` для принятых. Ничего не писать до подтверждения; от первого лица, без слов про ИИ.
- [ ] **Step 3: Commit** `git commit -m "Коллеги: скиллы и документация"`

### Task 9: Проверка пачки

- [ ] `npm test` — PASS
- [ ] `npm run typecheck` — без ошибок
- [ ] `npm run test:web` — PASS (фронт не менялся, но модель общая)
- [ ] `npm run build` — собирается
- [ ] Ручная проверка на временных данных: `WORKLOG_DATA_DIR=$(mktemp -d) WORKLOG_ENV_FILE=/nonexistent WORKLOG_PROFILE=/nonexistent bin/worklog colleague add …`, `event`, `colleague show`.
- [ ] Перезапуск живого сервера (модель и сервер менялись) — по CLAUDE.md, если что-то слушает 4317; `npm run skills`, чтобы новый скилл стал виден.
- [ ] Исправления — отдельным коммитом `Коллеги: правки после проверки пачки 1`.

## Итог пачки 1

Сделано: `764c531`..`e02bf88`, проверки — `npm test` 713/713, typecheck, `test:web` 474/474, сборка; ревью всей пачки, правки — `e02bf88`.

Решения по ходу:
- Новые поля `WorklogState` обязательные; тесты модели, Store и CLI — в отдельных файлах `*colleagues*.test.ts`.
- Вывод CLI рендерит упоминания одной заменой по готовому stdout (и `--json`): в имени запрещены `[ ] " \` и перевод строки.
- `--from`/`--waiting` всегда проходят `parseMentions`: без `@` строка не меняется.
- `periodDigest` отдаёт копии направлений с простыми именами; `holdDaily` пишет пункты выжимки в направления из состояния по id.
- `@слово`, непохожее ни на одного коллегу (по началу имени с учётом окончаний), остаётся текстом (`@angular/core`, `@Input`); склонённое или неполное имя коллеги — ошибка со списком кандидатов.
- `GET /api/state` отдаёт созвоны без расшифровки (`transcript: ''`, `transcriptChars`), расшифровка — `GET /api/calls/:id`.
- `colleague rm` — только по id или полному имени; звук после расшифровки удаляется.
- Окно пока показывает метки `@[Имя](id)` как есть: пачку 1 не пушить без пачки 2.

Отложенные мелочи ревью:
- Управляющие символы в имени коллеги могут сломать `--json` вывод CLI (добавить `\p{Cc}` в `NAME_FORBIDDEN`).
- `parseBirthday` принимает `2025-02-29` с невисокосным годом.
