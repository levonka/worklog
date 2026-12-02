# Подробные созвоны, пачка 2: окно — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** страница «Созвоны» и карточка созвона лентой блоков с вкладками «Конспект · Расшифровка · Кадры»: прочитано, галочки обещаний, таймкод → расшифровка, кадры, запись, серия, правка блоков; обещания у коллеги.

**Architecture:** сервер получает API для новых полей (PATCH целиком, прочитано, обещание, открыть запись) и отдачу кадров отдельным путём, как фавиконы. Окно: вкладка `calls` (как `colleagues`), `CallNav` (как `ColleagueNav`), `wl-calls-view` (список + карточка), `wl-call-card` — одна карточка; `wl-call-item` в ленте направления и истории коллеги остаётся свёрнутой строкой и раскрывается в `wl-call-card`. Чистые функции (заголовок, серия, строки расшифровки, обещания коллеги) — в модели.

**Tech Stack:** Node (erasable TS), `node:test`; Angular 22 (zoneless, standalone, signals, Vitest).

**Spec:** `docs/superpowers/specs/2026-12-02-calls-detail-design.md`; данные и CLI — `docs/superpowers/plans/2026-12-02-calls-detail-1-data.md` («Итог пачки 1»).

**Пачка 3 (не здесь):** скилл `worklog-calls`, демо-данные, «Что нового», спека `docs/specs/worklog.md`, мелочи из «Итога пачки 1», фильтр повторов в `call frames`.

## Global Constraints

- Ничего о компании и людях: в тестах выдуманные имена (Олег Смирнов, Марина Соколова, Пётр), `example.com`.
- Тесты сервера — временные папки и порт 0; `open` записи в тестах — подставной.
- Angular: standalone, OnPush, `inject()` выше полей, которые им пользуются, сигналы, префикс `wl`; классический BEM с уникальными аббревиатурами (`cc__` занят карточкой коллеги): `call-card` → `ccd__`, `calls-view` → `csv__`, `frame-viewer` → `fv__`, плоские селекторы, цвета и размеры только из `--wl-*`; вид нативный macOS, светлая и тёмная тема.
- Свои всплывающие окна в стиле `.bd__popover` и `.mn__card`, не `<dialog>` и не Popover API.
- Без `as` (кроме `as const`); тексты интерфейса по-русски.
- Тесты пишутся с кодом задачи; весь набор (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — один раз в конце пачки.
- Изменения из окна — через API, они попадают в ⌘Z сами (`history.track` в `createApiRoutes`).
- Порядок блоков конспекта (решение пользователя): о чём говорили → что касается меня → обещали → темы → договорились → не решили → на следующий раз. Пустые блоки не показываются.

## Review Focus

- Созвон без названия и только с гостями: заголовок в списке и карточке — гости через запятую, а не пусто. Тест — задача 1 (`callTitle`) и задача 6.
- Таймкод темы позже последней строки расшифровки и расшифровка без таймкодов: клик открывает вкладку и прокручивает к последней строке / к началу, без ошибки. Тест — задача 1 (`transcriptLineAt`) и задача 4.
- Кадр, файла которого нет (папку почистили руками), и чужое имя в запросе (`..`, `/`): 404, карточка показывает подпись без картинки. Тест — задача 2.
- Запись переехала: «▶ Запись» показывает «Файл записи не найден: <путь>», окно не падает. Тест — задача 2 и задача 4.
- Правка обещаний в окне с упоминанием коллеги, которого переименовали: строка показывается новым именем, после сохранения галочка «выполнено» на месте. Тест — задача 5.

---

### Task 1: Модель — заголовок, серия, строки расшифровки, обещания коллеги

**Files:**
- Modify: `shared/model.ts` (блок `// calls`; `HISTORY_KINDS`, `HISTORY_FILTERS`, `HISTORY_FILTER_KINDS`, `colleagueHistory` в блоке коллег)
- Modify: `web/src/app/colleagues/history-labels.ts` (иконка и подпись нового вида и фильтра)
- Test: `shared/calls.test.ts`, `shared/colleagues.test.ts`

**Interfaces — Produces:**
```ts
export function callTitle(call: Pick<Call, 'title' | 'participantIds' | 'guests'>, colleagues: readonly Pick<Colleague, 'id' | 'name'>[]): string
  // название, иначе участники и гости через ', ', иначе 'Созвон'
export function callSeries(calls: readonly Call[], call: Call): { prev: Call | null; next: Call | null; size: number }
  // тот же callSeriesKey, по startedAt; без названия — { null, null, 1 }
export interface TranscriptLine { at?: number; text: string }
export function transcriptLines(transcript: string): TranscriptLine[]      // '[чч:мм:сс] текст' → at; иначе строка без at; пустые строки выкинуты
export function transcriptLineAt(lines: readonly TranscriptLine[], seconds: number): number
  // индекс последней строки с at <= seconds; нет таких — 0; пустой список — -1
export interface ColleaguePromise { callId: string; promise: CallPromise; at: string /* startedAt созвона */ }
export function promisesOf(calls: readonly Call[], colleagueId: string): ColleaguePromise[]   // старые сверху
// HISTORY_KINDS += 'promise'; HISTORY_FILTERS += 'promises' (после 'calls'); HISTORY_FILTER_KINDS.promises = ['promise']
// colleagueHistory: каждое обещание коллеги — { kind: 'promise', at: startedAt, id: promise.id, directionId: первое из directionIds, text: plain(promise.text), done: doneAt !== undefined }
```

- [ ] **Step 1: Тесты** (`shared/calls.test.ts`, `shared/colleagues.test.ts`):
  - `callTitle`: с названием → название; без названия с коллегой и гостем → `'Олег Смирнов, Пётр'`; без никого → `'Созвон'`.
  - `callSeries`: три созвона «Планёрка» (разные регистр и пробелы) и один «Другое» — у среднего `prev`/`next` — соседи по времени, `size: 3`; у созвона без названия `{ prev: null, next: null, size: 1 }`.
  - `transcriptLines('[00:00:01] а\n\nбез времени\n[01:02:03] б')` → `[{ at: 1, text: 'а' }, { text: 'без времени' }, { at: 3723, text: 'б' }]`.
  - `transcriptLineAt`: 3000 → индекс строки `[00:41:59]` из трёх строк `[0, 2519, 3723]`; 99999 → последняя; строки без `at` → 0; `[]` → -1.
  - `promisesOf`: обещания коллеги из двух созвонов, старый созвон первым, обещание гостя и другого коллеги не входят.
  - `colleagueHistory`: обещание коллеги — запись `promise` с `done`; `historyEntriesFor(…, 'promises')` даёт только их.
- [ ] **Step 2: Реализация**; `HISTORY_ICONS.promise = '🤞'`, `HISTORY_FILTER_LABELS.promises = 'обещания'`.
- [ ] **Step 3: Коммит** — `git commit -m "Созвоны: заголовок, серия, строки расшифровки, обещания коллеги"`

### Task 2: Сервер — API созвона, кадры, запись

**Files:**
- Modify: `server/api.ts` (PATCH созвона, новые маршруты, `ApiOptions.recordings`), `server/app.ts` (путь кадра как у фавиконов; `AppOptions.recordings` → `createApiRoutes`), `server/main.ts` (`recordings.open` через `OPEN_BIN`)
- Create: `server/call-frame-http.ts`
- Test: `server/api.test.ts`

**Interfaces — Produces:**
```
PATCH /api/calls/:id   { title?: string|null, attended?: boolean, summary?, forMe?, topics?: CallTopic[], promises?: { colleagueId?, guest?, text }[], outcomes?, open?, next? } → Call
POST  /api/calls/:id/read              { read: boolean } → Call
POST  /api/calls/:id/promises/:pid     { done: boolean } → Call
POST  /api/calls/:id/recording         → 204 | 404 «Файл записи не найден: <путь>» | 404 «У созвона нет записи» | 503 «Открытие записи не настроено»
GET   /api/call-frame?call=<id>&file=<name>.jpg → image/jpeg (cache-control как у фавиконов) | 404
```
```ts
// server/call-frame-http.ts
export async function serveCallFrame(req: IncomingMessage, res: ServerResponse, query: URLSearchParams, store: Store): Promise<void>
// ApiOptions / AppOptions: recordings?: { open(file: string): Promise<void> }
```
`serveCallFrame`: та же проверка `sec-fetch-site`, что у `serveFavicon`; `call` — `^[a-z0-9]+$`, `file` — `^[a-z0-9]+\.jpg$` и есть в `frames` этого созвона, иначе 404 JSON `{ error }`; файл читается из `store.callFramesDir(call)`. Запись: путь из созвона, `access` → 404 с путём, иначе `recordings.open(path)`. PATCH проверяет типы (`optionalString`, `optionalStringArray`, массивы тем и обещаний — свой разбор с 400 на неверную форму); `title: null` снимает.

- [ ] **Step 1: Тесты** в `server/api.test.ts` (созвон заводится через `Store` в `dataDir` приложения, коллега — тоже):
  - PATCH с `title`, `forMe`, `topics`, `promises`, `attended: false` → поля в ответе и в `GET /api/calls/:id`; `title: null` снимает; `topics: [{ text: 'x' }]` → 400.
  - `POST …/read {read:true}` на созвоне без меня → `readAt`; на созвоне, где был, → 400; затем `POST /api/undo` возвращает `readAt` к прежнему.
  - `POST …/promises/:pid {done:true}` → `doneAt`; чужой pid → 404.
  - запись: подставной `recordings.open` записывает путь; существующий файл → 204 и путь записан; несуществующий → 404 с путём; без `recordings` → 503.
  - кадр: файл в `calls/<id>/` и в `frames` → 200, `content-type: image/jpeg`, те же байты; `file=..`, `file=x.png`, файл не из `frames`, удалённый с диска → 404.
- [ ] **Step 2: Реализация.**
- [ ] **Step 3: Коммит** — `git commit -m "API созвонов: блоки, прочитано, обещания, кадры, запись"`

### Task 3: Окно — данные, навигация, вкладка «Созвоны»

**Files:**
- Modify: `web/src/app/core/api.ts`, `web/src/app/core/worklog-store.ts`, `web/src/app/core/tabs-layout.ts` (`FIXED_TABS += 'calls'`), `web/src/app/core/tabs-store.ts` (`view('calls')`), `web/src/app/sidebar/sidebar.ts` (`NAV_TABS` — `'calls'` после `'colleagues'`, счётчик — непрочитанные), `web/src/app/pane/pane.html` (вкладка `calls` → `wl-calls-view` с той же проекцией, что у `wl-colleagues-view`), `web/src/app/todos/todo-row.ts` (`openCall` → `CallNav.open(call.id)`)
- Create: `web/src/app/core/call-nav.ts`
- Test: `web/src/app/core/worklog-store.spec.ts`, `web/src/app/sidebar/sidebar.spec.ts`, `web/src/app/todos/todo-list.spec.ts`

**Interfaces — Produces:**
```ts
// WorklogStore
export interface CallChange { title?: string | null; attended?: boolean; summary?: string; forMe?: string[]; topics?: CallTopic[];
  promises?: { colleagueId?: string; guest?: string; text: string }[]; outcomes?: string[]; open?: string[]; next?: string[] }
updateCall(id: string, change: CallChange): Promise<void>
setCallRead(id: string, read: boolean): Promise<void>
setCallPromiseDone(callId: string, promiseId: string, done: boolean): Promise<void>
openRecording(id: string): Promise<void>                // ошибка API — исключением с текстом сервера
readonly unreadCalls: Signal<number>
frameUrl(callId: string, file: string): string           // '/api/call-frame?call=…&file=…'
// CallNav (как ColleagueNav)
readonly selected: Signal<string | null>; select(id: string | null): void; open(id: string): void   // open → openTab('calls')
// TabsStore.view('calls') → { title: 'Созвоны', icon: '📞︎', status: null }
```
- [ ] **Step 1: Тесты:** `WorklogStore.updateCall` шлёт PATCH с телом как есть; `setCallRead`/`setCallPromiseDone` — POST на свои пути; `unreadCalls` считает `isCallUnread`; сайдбар показывает «Созвоны» после «Коллег» со счётчиком 1 при одном непрочитанном и без счётчика при нуле; метка созвона у дела открывает вкладку `calls` с выбранным созвоном (в `todo-list.spec.ts` поправить ожидание старого перехода в направление/коллегу).
- [ ] **Step 2: Реализация** (пока `wl-calls-view` нет — в `pane.html` вкладка подключается в задаче 6; в этой задаче — только `TabsStore`, сайдбар, навигация и стор).
- [ ] **Step 3: Коммит** — `git commit -m "Окно: вкладка и данные созвонов"`

### Task 4: Карточка созвона — просмотр

**Files:**
- Create: `web/src/app/calls/call-card.ts|html|scss|spec.ts` (`wl-call-card`, BEM `ccd__`), `web/src/app/calls/frame-viewer.ts|html|scss` (`wl-frame-viewer`, BEM `fv__`)

**Interfaces:**
- Consumes: задачи 1 и 3; `wl-mention`, `wl-mention-text`.
- Produces: `wl-call-card` с `call = input.required<Call>()`; выход `edit` не нужен — правка внутри (задача 5).

Вид (решения пользователя и спеки):
- Шапка: `callTitle`; строка «пт 27 ноября, 11:10 · 1 ч 54 мин»; если `callSeries(...).size > 1` — «↻ серия» и ссылки «← прошлый» / «следующий →» (`CallNav.open`); метка «меня не было»; участники — `wl-mention`, гости — серые плашки с именем; направления — кнопки-ссылки, открывают вкладку направления.
- Кнопки: «✓ Прочитано» (только у `isCallUnread`), «▶ Запись» (если `recording`; ошибка — строкой под кнопками), «✎ Править», «Удалить созвон».
- Вкладки «Конспект · Расшифровка · Кадры · N»: вкладка без содержимого не показывается (расшифровка — по `transcriptChars`), если нет ни расшифровки, ни кадров — вкладок нет.
- Конспект — блоки в порядке Global Constraints, пустые скрыты; «Что касается меня» подсвечен (фон из `--wl-*` для мягкой подсветки); обещание — плашка человека, текст, флажок (`setCallPromiseDone`), выполненное зачёркнуто; тема — таймкод-кнопка (`formatTimecode`), заголовок, текст.
- Клик по таймкоду: вкладка «Расшифровка», загрузка расшифровки при необходимости, прокрутка к `transcriptLineAt` и подсветка строки; строки расшифровки — таймкод слева.
- Кадры: сетка миниатюр (`frameUrl`), под каждой таймкод и подпись; если картинка не загрузилась — только подпись; клик — `wl-frame-viewer` поверх окна (крупно, подпись, Esc и клик по фону закрывают).

- [ ] **Step 1: Тесты** (`call-card.spec.ts`, данные выдуманные): пустые блоки не рендерятся и порядок заголовков блоков — как в Global Constraints; «Прочитано» есть только у непрочитанного и вызывает `setCallRead(id, true)`; флажок обещания вызывает `setCallPromiseDone`; созвон без расшифровки и кадров — без вкладок; клик по `[06:46]` открывает «Расшифровку» и подсвечивает строку `[00:06:40]` из строк `[00:00:01]`, `[00:06:40]`, `[00:07:10]`; таймкод в созвоне с расшифровкой без таймкодов открывает вкладку без ошибки; «▶ Запись» с ответом 404 показывает текст сервера; серия: у созвона с соседом есть «← прошлый», клик вызывает `CallNav.open(prev.id)`; кадр: клик открывает `wl-frame-viewer`, Esc закрывает.
- [ ] **Step 2: Реализация.**
- [ ] **Step 3: Коммит** — `git commit -m "Окно: карточка созвона"`

### Task 5: Карточка созвона — правка

**Files:**
- Modify: `web/src/app/calls/call-card.ts|html|scss|spec.ts`

«✎ Править» превращает конспект в форму: название (input), «меня не было» (флажок), «О чём говорили» и каждый список — textarea по строке на пункт с `wlMentionPicker`; темы — по строке `formatTopicLine`; обещания — по строке `@Имя: что` (`store.typed(formatPromiseLine(p, colleagues))`), разбор — `store.withMentions(line)` → `parsePromiseLine`. Неразборчивая строка темы или обещания — сообщение под полем с примером формата («[мм:сс] Заголовок — текст», «@Имя: что»), сохранение не уходит. ⌘↩ и «Сохранить» — один `updateCall` только с изменёнными полями; Esc и «Отмена» — без запроса. Участники, направления, запись и кадры в окне не правятся.

- [ ] **Step 1: Тесты:** правка названия и одной темы шлёт PATCH только с `title` и `topics`; обещание коллеги показывается в поле как `@Олег Смирнов: схема` и после сохранения без изменений запроса нет; переименованный коллега показывается новым именем; строка темы `[7:99] X` — сообщение с примером, запроса нет; Esc — режим просмотра, запроса нет; снятие «меня не было» шлёт `attended: true`.
- [ ] **Step 2: Реализация.**
- [ ] **Step 3: Коммит** — `git commit -m "Окно: правка созвона"`

### Task 6: Страница «Созвоны»

**Files:**
- Create: `web/src/app/calls/calls-view.ts|html|scss|spec.ts` (`wl-calls-view`, BEM `csv__`)
- Modify: `web/src/app/pane/pane.html` (+ импорт в `pane.ts`)

Раскладка как у `wl-colleagues-view`: шапка «Созвоны», счётчик, сегменты «Все · Не прочитано · Ждём обещанного», поиск (`callMatches`, ⌘F фокусирует), `<ng-content />` в конце шапки; слева список, справа `wl-call-card` выбранного (`CallNav.selected`, иначе первый в списке). Список: группа «Не прочитано» сверху (синяя точка у строки), дальше группы по месяцам («Ноябрь 2026»), новое сверху; строка — `callTitle`, дата и длительность, «меня не было». Найденное только в расшифровке — под строкой фрагмент ±40 знаков вокруг совпадения. Пусто: «Созвонов пока нет. Отдайте запись агенту: «разбери созвон ~/Movies/….mov»», при поиске — «Ничего не нашёл».

- [ ] **Step 1: Тесты:** порядок групп (непрочитанный наверху, затем месяцы, новое сверху); фильтр «Не прочитано» и «Ждём обещанного»; поиск по слову из темы и по слову только из расшифровки (с фрагментом); заголовок созвона без названия — участники; выбор строки показывает её карточку; вкладка `calls` в `pane` рендерит `wl-calls-view`.
- [ ] **Step 2: Реализация.**
- [ ] **Step 3: Коммит** — `git commit -m "Окно: страница «Созвоны»"`

### Task 7: Созвон в ленте и у коллеги

**Files:**
- Modify: `web/src/app/colleagues/call-item.ts|html|scss|spec.ts` (свёрнутая строка: 📞, `callTitle`, дата, «не прочитано»; раскрытая — `wl-call-card`; старая правка уходит в карточку), `web/src/app/colleagues/colleague-card.html|ts` (запись `promise`: 🤞, день, текст, флажок «выполнено» и название созвона, клик — `CallNav.open`), `web/src/app/colleagues/mention.ts|html` (строка «обещал: <самое старое невыполненное>» и «ещё N» из `promisesOf`)
- Test: `call-item.spec.ts`, `colleagues-view.spec.ts`, `mention.spec.ts`, `web/src/app/direction/*.spec.ts` (созвон с двумя направлениями виден в ленте обоих)

- [ ] **Step 1: Тесты:** свёрнутая строка показывает название и «не прочитано», раскрытие рендерит `wl-call-card`; в истории коллеги фильтр «обещания» показывает обещание, флажок вызывает `setCallPromiseDone`; всплывающая карточка коллеги с двумя невыполненными обещаниями показывает самое старое и «ещё 1», без обещаний — строки нет; созвон с двумя направлениями — в ленте каждого.
- [ ] **Step 2: Реализация.**
- [ ] **Step 3: Коммит** — `git commit -m "Окно: созвон в ленте и у коллеги"`

### Task 8: Проверка пачки и итог

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — зелёные.
- [ ] **Step 2:** живая проверка на временных данных: сервер на порту 4399 (`WORKLOG_DATA_DIR=$(mktemp -d) WORKLOG_PORT=4399 WORKLOG_PROFILE=/nonexistent WORKLOG_ENV_FILE=/nonexistent WORKLOG_UPDATE_CHECK=off`), созвон с блоками, кадром и расшифровкой через CLI с тем же `WORKLOG_DATA_DIR`; снимок страницы «Созвоны» и карточки в светлой и тёмной теме (chrome-devtools), клик по таймкоду, флажок обещания, «Прочитано».
- [ ] **Step 3:** живое приложение: `worklog data commit`, перезапуск сервера на 4317 по `CLAUDE.md`, если он слушает; попросить пользователя нажать ⌘R.
- [ ] **Step 4:** «Итог пачки 2» в этом плане; коммит `git commit -m "Подробные созвоны: итог пачки 2"`.

## Итог пачки 2

Сделано (`29073cc..` итог пачки): API созвона (PATCH всех блоков, прочитано, обещание, открыть запись), отдача кадров `/api/call-frame` как у фавиконов, вкладка и пункт сайдбара «Созвоны» со счётчиком непрочитанных, `CallNav`, карточка `wl-call-card` (шапка, серия, «Прочитано», «▶ Запись», вкладки «Конспект · Расшифровка · Кадры», блоки по порядку, таймкод → строка расшифровки, просмотр кадра, правка), страница `wl-calls-view` (группы «Не прочитано» и месяцы, фильтры, поиск), свёрнутая строка созвона в ленте и истории раскрывается в карточку, обещания в истории коллеги и во всплывающей карточке. Полный набор: `npm test` 797, `test:web` 561, typecheck, build; живая проверка на временных данных в светлой и тёмной теме.

Отступления от плана:
- `GET /api/call-search` и `transcriptSnippet` в модели: окно получает созвоны без расшифровок, искать в них может только сервер.
- В истории коллеги видны и выполненные обещания (зачёркнутые, с флажком), как дела.
- Метка созвона у дела открывает созвон на странице «Созвоны», а не направление или коллегу.
- `transcriptLineAt` даёт -1, когда в расшифровке нет таймкодов: вкладка открывается без подсветки.

Правки по ревью: «выполнено» не теряется при правке обещаний с упоминанием переименованного коллеги (`mergePromises` сравнивает метки по id); таймкод темы без расшифровки — текст, а не кнопка; созвон, открытый снаружи или ушедший из фильтра, остаётся на экране; строка обещания — не `<label>`, клик по имени и тексту не ставит галочку.

Отложено (мелочи ревью): таймкод, нажатый во время загрузки расшифровки, не подсвечивает строку; вкладки над формой правки кликаются; свернуть строку посреди правки — набранное пропадает без вопроса; форма закрывается до ответа сервера, при 400 набранное теряется; поиск по расшифровкам — запрос на каждую клавишу без задержки, старые фрагменты до ответа, ошибка глотается, во фрагменте сырые `[чч:мм:сс]`; PATCH, `/read` и `/promises` отдают созвон с расшифровкой; в просмотре кадра пропавший файл — битая картинка, у оверлея нет `aria-label` и переноса фокуса; у вкладок нет `tabpanel`/`aria-controls`, `<h2>` внутри `listbox`, `aria-label` у точки без роли, флажок обещания в истории назван состоянием, а не текстом; длинное название созвона в истории коллеги не обрезается.
