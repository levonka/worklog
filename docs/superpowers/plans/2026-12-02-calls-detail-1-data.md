# Подробные созвоны, пачка 1: данные, сервер, CLI — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** у созвона появляются название, «меня не было» и «прочитано», несколько направлений, гости, блоки конспекта (касается меня, темы с таймкодами, обещания, не решили, на следующий раз), запись и кадры; расшифровка сохраняется с таймкодами; агент пишет и правит всё это через CLI и ищет по созвонам.

**Architecture:** новые поля — в типе `Call` и в файле `data/calls/<id>.md` (метаданные между `---`), так что запись, атомарность и ⌘Z идут через существующий `Store.mutate`. Строковые формы тем и обещаний («[мм:сс] Заголовок — текст», «@Имя: что») разбирают чистые функции модели — их же возьмёт окно в пачке 2. Кадры — бинарные файлы в `data/calls/<id>/`, вне механизма текстовых изменений: созвон хранит только их имена; папки удалённых созвонов чистит сервер при старте.

**Tech Stack:** Node (erasable TS), `node:test`, общий `shared/model.ts`, ffmpeg и whisper.cpp через существующий `TranscribeRunner`.

**Spec:** `docs/superpowers/specs/2026-12-02-calls-detail-design.md`

**Пачки:** 1 — этот план; 2 — окно: страница «Созвоны», карточка лентой с вкладками, «Прочитано», галочки обещаний, кадры, таймкод → расшифровка, правка блоков, обещания в истории коллеги и во всплывающей карточке, API; 3 — скилл `worklog-calls`, демо, «Что нового», спека `docs/specs/worklog.md`. Планы 2 и 3 пишутся перед своей пачкой.

## Global Constraints

- Ничего о компании и людях в коде, тестах, доках, коммитах: только выдуманные имена (Олег Смирнов, Марина Соколова, Вера Козлова, Игорь Лебедев), `example.com`.
- Тесты не пишут в `data/`: временные папки; спавн CLI/сервера — с `WORKLOG_PROFILE`/`WORKLOG_ENV_FILE` на тестовые пути. ffmpeg и whisper в тестах не запускаются — только подставной `TranscribeRunner`.
- Erasable TS, `.ts` в импортах, `import type`, без `as` (кроме `as const`), объединения — из `as const` массивов.
- Тесты пишутся вместе с кодом задачи; весь набор (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — один раз в конце пачки.
- Коммиты — одна короткая строка по-русски, без трейлеров; хуки утечек не обходить.
- Минимум комментариев; тексты для людей — по-русски.
- Числа из спеки: кадр — JPEG шириной не больше 1600 px и не больше 300 КБ; не больше 8 кадров на созвон; `call frames` — не больше 30 кандидатов.
- Окно в этой пачке только продолжает собираться и работать как раньше (одно место — `directionId` → `directionIds`); новых экранов нет.

## Review Focus

- Старый файл созвона с `direction: "<id>"` и без новых полей читается: `directionIds: ['<id>']`, `attended: true`, пустые списки; после любой правки пишется в новом виде. Тест — задача 2.
- Замена списка обещаний (`call edit --promise …`) не теряет отметки «выполнено» у тех же обещаний (тот же человек и текст). Тест — задача 1 (`mergePromises`) и задача 6.
- Удаление созвона с кадрами и ⌘Z: кадры на месте, пока сервер работает; после перезапуска папка удалённого созвона исчезает, папка живого — нет. Тест — задача 3.
- Таймкод больше часа и без часов («1:24:45», «06:46», «[00:41:59]»), неверный («7:99») — разбирается в секунды или даёт ошибку CLI с примером формата. Тест — задача 1.
- Строка whisper на тишине в середине расшифровки («Субтитры создавал …») выбрасывается, обычная строка со словом «субтитры» — нет. Тест — задача 5.

---

### Task 1: Модель — поля созвона и чистые функции

**Files:**
- Modify: `shared/model.ts` (тип `Call` и новые типы рядом с ним; функции — новым блоком `// calls` … `// end of calls` после блока коллег; `colleagueHistory` — `withDirection(call.directionIds[0])`)
- Modify: `web/src/app/direction/event-feed.ts:59` (`call.directionIds.includes(id)`), `web/src/app/todos/todo-row.ts:283` (первое существующее из `call.directionIds`)
- Create: `shared/calls.test.ts`

**Interfaces — Produces:**
```ts
export interface CallTopic { title: string; /** seconds from the start */ at?: number; text: string }
export interface CallPromise { id: string; colleagueId?: string; guest?: string; text: string; doneAt?: string }
export interface CallFrame { /** file name inside data/calls/<call id>/ */ file: string; at?: number; caption: string }
export interface Call {
  id: string; title?: string; startedAt: string; durationMin?: number;
  participantIds: string[]; guests: string[]; directionIds: string[];
  attended: boolean; readAt?: string;
  summary: string; forMe: string[]; topics: CallTopic[]; promises: CallPromise[];
  outcomes: string[]; open: string[]; next: string[];
  recording?: string; frames: CallFrame[];
  transcript: string; transcriptChars?: number; createdAt: string; updatedAt: string;
}
export const MAX_CALL_FRAMES = 8;
export function parseTimecode(raw: string): number | null          // 'мм:сс' | 'ч:мм:сс' | 'чч:мм:сс'; секунды/минуты < 60
export function formatTimecode(seconds: number): string            // < часа 'мм:сс', иначе 'ч:мм:сс'
export function parseTopicLine(line: string): CallTopic | null     // '[мм:сс] Заголовок — текст'; таймкод и « — текст» необязательны
export function formatTopicLine(topic: CallTopic): string
/** line after withMentions: '@[Имя](id): что' → colleague, 'Имя: что' → guest */
export function parsePromiseLine(line: string): Omit<CallPromise, 'id' | 'doneAt'> | null
export function formatPromiseLine(promise: CallPromise): string    // обратная форма с меткой упоминания
/** keeps id and doneAt of a promise with the same person and text */
export function mergePromises(old: readonly CallPromise[], next: readonly Omit<CallPromise, 'id' | 'doneAt'>[], newId: () => string): CallPromise[]
export function isCallUnread(call: Pick<Call, 'attended' | 'readAt'>): boolean
export function callSeriesKey(title: string | undefined): string | null   // trim + toLocaleLowerCase('ru'); пустое → null
export function callMatches(call: Call, query: string, colleagues: readonly Colleague[]): boolean
```

- [ ] **Step 1: Тесты** в `shared/calls.test.ts`, `describe('созвоны')`:
  - `parseTimecode`: `'06:46'`→406, `'1:24:45'`→5085, `'00:41:59'`→2519, `'[00:41:59]'`→`null` (скобки снимает `parseTopicLine`), `'7:99'`/`'abc'`/`''`→`null`; `formatTimecode(406)`→`'06:46'`, `formatTimecode(5085)`→`'1:24:45'`.
  - `parseTopicLine('[06:46] Инициализация — четыре этапа старта')` → `{ title: 'Инициализация', at: 406, text: 'четыре этапа старта' }`; `'Кэш картинок'` → `{ title: 'Кэш картинок', text: '' }`; `'[7:99] X'` и `'   '` → `null`; `formatTopicLine` даёт исходную строку обратно для обоих случаев.
  - `parsePromiseLine(\`${mentionToken(OLEG)}: схема старта\`)` → `{ colleagueId: OLEG.id, text: 'схема старта' }`; `'Пётр из подрядчика: прислать макет'` → `{ guest: 'Пётр из подрядчика', text: 'прислать макет' }`; без двоеточия или с пустым текстом → `null`.
  - `mergePromises`: старое `{ id: 'p1', colleagueId: 'a1', text: 'схема', doneAt: AT }` и новое `[{ colleagueId: 'a1', text: 'схема' }, { guest: 'Пётр', text: 'макет' }]` → первое с `id: 'p1'` и `doneAt: AT`, второе с новым id и без `doneAt`; обещание, которого нет в новом списке, пропадает.
  - `isCallUnread`: `{ attended: true }`→false, `{ attended: false }`→true, `{ attended: false, readAt: AT }`→false.
  - `callSeriesKey('  Платформа Web ')` === `callSeriesKey('платформа web')`; `undefined` и `'  '` → `null`.
  - `callMatches` (без учёта регистра): находит по названию, имени участника-коллеги, гостю, `summary`, `forMe`, заголовку и тексту темы, тексту обещания, `outcomes`, `open`, `next`, подписи кадра и расшифровке; пустой запрос → true; не находит чужое слово.

- [ ] **Step 2: Реализация** типов и функций в `shared/model.ts`; правка `colleagueHistory` и двух мест в `web/`.

- [ ] **Step 3: Коммит**

```bash
git add shared/model.ts shared/calls.test.ts web/src/app/direction/event-feed.ts web/src/app/todos/todo-row.ts
git commit -m "Созвоны: поля конспекта в модели"
```

### Task 2: Файл созвона — новые поля и старый формат

**Files:**
- Modify: `server/call-file.ts`
- Test: `server/call-file.test.ts`

**Interfaces:**
- Consumes: `Call`, `CallTopic`, `CallPromise`, `CallFrame` (задача 1).
- Produces: `serializeCall(call: Call): string`, `parseCall(id: string, text: string): Call | null` — сигнатуры прежние.

Ключи метаданных: `title`, `startedAt`, `durationMin`, `participants`, `guests`, `directions`, `attended` (пишется только `false`), `readAt`, `summary`, `forMe`, `topics`, `promises`, `outcomes`, `open`, `next`, `recording`, `frames`, `createdAt`, `updatedAt`. Пустые списки и отсутствующие необязательные поля не пишутся. Чтение старого ключа `direction` (строка) → `directionIds: [direction]`; если есть оба — `directions`.

- [ ] **Step 1: Тесты:**
  - созвон со всеми полями (название, гость, два направления, `attended: false`, `readAt`, тема с `at` и без, обещание коллеги с `doneAt` и обещание гостя, кадр) → `parseCall(id, serializeCall(c))` равен исходному;
  - минимальный созвон → в тексте файла нет ключей `guests`, `directions`, `attended`, `forMe`, `topics`, `promises`, `open`, `next`, `frames`;
  - старый текст файла с `"direction": "d1"` и без новых ключей → `directionIds: ['d1']`, `attended: true`, `guests`/`forMe`/`topics`/`promises`/`open`/`next`/`frames` пустые;
  - битые новые поля (тема без `title`, обещание без `text`, кадр без `file`, `attended: "нет"`) → `null`.

- [ ] **Step 2: Реализация** в `server/call-file.ts` (проверки — через `server/guards.ts`).

- [ ] **Step 3: Коммит** — `git commit -m "Созвоны: новые поля в файле созвона"`

### Task 3: Store — запись, правка, прочитано, обещания, кадры, дела

**Files:**
- Modify: `server/store.ts` (`CallInput`, `CallPatch`, `addCall`, `updateCall`, новые методы рядом; `deleteDirection`; `NewTodoInput.note`, `TodoPatch.callId`), `server/app.ts` (вызов чистки при старте рядом с `applyRepeats`), `server/api.ts:230` (PATCH созвона — как раньше, только `summary` и `outcomes`; новые поля API — пачка 2)
- Create: `server/store-calls.test.ts`

**Interfaces — Produces:**
```ts
export interface CallInput {
  startedAt: string; durationMin?: number; title?: string;
  participantIds: string[]; guests?: string[]; directionIds?: string[]; attended?: boolean;
  summary?: string; forMe?: string[]; topics?: CallTopic[]; promises?: Omit<CallPromise, 'id' | 'doneAt'>[];
  outcomes?: string[]; open?: string[]; next?: string[]; recording?: string; transcript?: string;
}
export interface CallPatch {   // undefined — не трогать; null — убрать; списки заменяются целиком
  title?: string | null; startedAt?: string; durationMin?: number | null;
  participantIds?: string[]; guests?: string[]; directionIds?: string[]; attended?: boolean;
  summary?: string; forMe?: string[]; topics?: CallTopic[]; promises?: Omit<CallPromise, 'id' | 'doneAt'>[];
  outcomes?: string[]; open?: string[]; next?: string[]; recording?: string | null; frames?: CallFrame[]; transcript?: string;
}
class Store {
  addCall(input: CallInput): Promise<Call>;
  updateCall(id: string, patch: CallPatch): Promise<Call>;
  setCallRead(id: string, read: boolean): Promise<Call>;
  setCallPromiseDone(callId: string, promiseId: string, done: boolean): Promise<Call>;
  callFramesDir(callId: string): string;        // <dataDir>/calls/<callId>
  pruneCallFolders(): Promise<void>;            // удаляет папки calls/<id>/, у которых нет созвона
}
// NewTodoInput: + note?: string;  TodoPatch: + callId?: string | null
```

Правила: участников-коллег или гостей — хотя бы один (`Участники: никого нет`); гости — trim, пустые выкинуты, повторы убраны; направления проверяются и без повторов; `promises` в `updateCall` проходят через `mergePromises`; `frames` — не больше `MAX_CALL_FRAMES` (`Кадров больше 8`), каждый файл должен лежать в `callFramesDir(id)` (`Нет файла кадра: <file>`); `setCallRead` на созвоне с `attended: true` — ошибка `Созвон, где я был, всегда прочитан`; `attended: true` в `updateCall` убирает `readAt`; `deleteDirection` вычёркивает id из `directionIds`; `deleteCall` папку кадров не трогает.

- [ ] **Step 1: Тесты** в `server/store-calls.test.ts` (временная папка, выдуманные коллеги):
  - `addCall` только с гостем → проходит; без коллег и гостей → `Участники: никого нет`; с двумя направлениями → `directionIds` в порядке ввода; несуществующее направление → ошибка;
  - `updateCall` с новым списком обещаний сохраняет `doneAt` у того же обещания; `title: null` убирает название; `attended: true` убирает `readAt`;
  - `setCallRead(id, true)` ставит `readAt`, `false` — снимает; на созвоне с `attended: true` — ошибка;
  - `setCallPromiseDone` ставит и снимает `doneAt`; чужой id обещания → `Обещание не найдено`;
  - `frames` с файлом, которого нет в папке → ошибка; девять кадров → `Кадров больше 8`;
  - удаление направления, указанного вторым в `directionIds`, оставляет первое;
  - `deleteCall` не трогает `calls/<id>/frame.jpg`; после этого `pruneCallFolders()` удаляет папку; папка живого созвона остаётся;
  - `addTodo({ …, note: 'контекст' })` → `note`; `updateTodo(id, { callId })` с несуществующим созвоном → `Созвон не найден`, `{ callId: null }` снимает.

- [ ] **Step 2: Реализация** в `server/store.ts`; `pruneCallFolders()` — в `server/app.ts` один раз при старте, ошибку — в `console.error('Папки созвонов:', error)`.

- [ ] **Step 3: Коммит** — `git commit -m "Созвоны: запись и правка новых полей"`

### Task 4: Кадры — кандидаты из видео и импорт файла

**Files:**
- Create: `server/call-frames.ts`, `server/call-frames.test.ts`

**Interfaces:**
- Consumes: `TranscribeRunner`, `TranscribeConfig` (`ffmpegBin`, `tmpDir`) из `server/transcribe.ts`.
- Produces:
```ts
export const MAX_FRAME_CANDIDATES = 30;
export const MAX_FRAME_BYTES = 300 * 1024;
export function parseScenePrint(text: string): number[]   // pts_time из вывода фильтра metadata=print, по порядку
export function findFrameCandidates(video: string, config: Pick<TranscribeConfig, 'ffmpegBin' | 'tmpDir'>, run: TranscribeRunner): Promise<{ dir: string; frames: { file: string; at: number }[] }>
export function importFrame(source: string, destDir: string, config: Pick<TranscribeConfig, 'ffmpegBin'>, run: TranscribeRunner): Promise<string>  // имя файла в destDir
```

`findFrameCandidates`: проверить, что видео есть (`Нет файла: …`); `mkdtemp(tmpDir, 'worklog-frames-')`; один запуск ffmpeg:

```
-i <video> -vf "select='gt(scene,0.25)',metadata=mode=print:file=<dir>/scenes.txt,scale='min(1600,iw)':-2" -fps_mode vfr -frames:v 30 -q:v 4 <dir>/frame-%02d.jpg -y
```

затем `frames[i] = { file: <dir>/frame-NN.jpg, at: Math.round(scenes[i]) }` для существующих файлов. `importFrame`: `ffmpeg -i <source> -vf "scale='min(1600,iw)':-2" -q:v 4 <destDir>/<newId>.jpg -y`, `mkdir -p destDir`; файл больше `MAX_FRAME_BYTES` — удалить и ошибка `Кадр больше 300 КБ после сжатия: <source>`; нет исходника — `Нет файла: …`.

- [ ] **Step 1: Тесты** с подставным runner'ом (он пишет `scenes.txt` и пару `frame-NN.jpg`):
  - `parseScenePrint` на образце вывода (`frame:0    pts:123   pts_time:24.5` / `lavfi.scene_score=0.41` построчно) → `[24.5, 35.08]`;
  - `findFrameCandidates` передаёт ffmpeg ровно аргументы выше и возвращает `[{ file: …/frame-01.jpg, at: 25 }, { file: …/frame-02.jpg, at: 35 }]`; нет видео → `Нет файла`;
  - `importFrame` возвращает имя `*.jpg` в `destDir`; runner пишет файл 400 КБ → ошибка `Кадр больше 300 КБ`, файла в `destDir` нет.

- [ ] **Step 2: Реализация** в `server/call-frames.ts`.

- [ ] **Step 3: Коммит** — `git commit -m "Созвоны: кадры из видео"`

### Task 5: Расшифровка с таймкодами

**Files:**
- Modify: `server/transcribe.ts`, `server/transcribe.test.ts`

**Interfaces — Produces:** `export function srtToTranscript(srt: string): string` — строки `[чч:мм:сс] текст` (часы всегда двумя цифрами); `transcribe()` — прежняя сигнатура, `transcriptPath` по-прежнему `<…>/transcript.txt`.

whisper запускается с `-osrt` вместо `-otxt`; после него `transcript.srt` переводится `srtToTranscript` в `transcript.txt`. Выбрасываются реплики, которые целиком (без учёта регистра, после trim) начинаются с одного из: `Субтитры создавал`, `Субтитры делал`, `Редактор субтитров`, `Продолжение следует`, `Спасибо за просмотр`.

- [ ] **Step 1: Тесты:**
  - `srtToTranscript` на образце из трёх реплик (`00:00:01,200 --> 00:00:04,000`, многострочный текст реплики склеивается пробелом) → `'[00:00:01] …\n[00:41:59] …'`; реплика `Субтитры создавал Кто-то` выброшена, реплика `обсудили субтитры к видео` осталась;
  - существующий тест аргументов: `-osrt` вместо `-otxt`; runner пишет `<out>.srt` → `transcriptPath` читается с таймкодами.

- [ ] **Step 2: Реализация.**

- [ ] **Step 3: Коммит** — `git commit -m "Расшифровка: таймкоды и без фраз на тишине"`

### Task 6: CLI — созвоны и мелочи дел

**Files:**
- Modify: `cli/commands.ts` (`USAGES`, обработчики `call add|edit|show|list|frames`, `todo add`, `todo edit`), `README.md` (список команд)
- Create: `cli/calls.test.ts`

**Interfaces:**
- Consumes: всё из задач 1, 3, 4; `withMentions`, `resolveColleague`, `resolveDirection`, `parseStartedAt` из `cli/commands.ts`.
- Produces (строки `USAGES`):
```
call add [--with REF]... [--guest NAME]... --at "YYYY-MM-DD HH:MM" [--duration MIN] [--title T] [--absent] [--dir REF]... [--summary T] [--for-me T]... [--topic "[мм:сс] Заголовок — текст"]... [--promise "@Имя: что"]... [--outcome T]... [--open T]... [--next T]... [--recording FILE] [--frame "FILE[@мм:сс] подпись"]... [--transcript FILE]
call edit <id> [те же флаги, кроме --transcript] [--attended] [--no-title] [--no-dir] [--no-guest] [--no-for-me] [--no-topic] [--no-promise] [--no-outcome] [--no-open] [--no-next] [--no-recording] [--no-frame] [--read | --unread] [--promise-done N]... [--promise-undo N]...
call show <id> [--transcript] [--json]
call list [--search Q] [--unread] [--promises] [--json]
call frames <video> [--json]
todo add … [--note TEXT]
todo edit <id> … [--call ID | --no-call]
```

Правила CLI: `--with` и `--guest` вместе дают участников, нужен хотя бы один; списочный флаг в `call edit` заменяет список целиком, `--no-<поле>` очищает, оба сразу — ошибка как у `todo edit`; `--topic`/`--promise` разбираются `parseTopicLine`/`parsePromiseLine` (после `withMentions`), неразборчивая строка — ошибка с примером формата; `--recording` — абсолютный путь (относительный дополняется от текущей папки), существование не проверяется; `--frame "FILE@мм:сс подпись"` — путь до первого пробела, `@таймкод` необязателен, кадры импортируются `importFrame` в `store.callFramesDir(id)` после создания созвона и записываются `updateCall({ frames })`; в `call edit` `--frame` добавляет к имеющимся (лимит 8), `--no-frame` очищает список; `--promise-done N` — номер из `call show` (с 1); `--absent` ставит `attended: false`, `--attended` — `true`.

`call show` (текст): шапка `Созвон <id>`, строка `название · дата · длительность · участники (гости с пометкой «гость») · направления · меня не было / не прочитано`, затем разделы только непустые, в формах, которые принимают флаги: `О чём говорили:`, `Касается меня:`, `Темы:` (строки `formatTopicLine`), `Обещали:` (`  1. ☐ @Имя: что` / `☑`), `Договорились:`, `Не решили:`, `На следующий раз:`, `Запись: <путь>`, `Кадры:` (`  [мм:сс] файл — подпись`), расшифровка как сейчас.

`call list`: новые сверху, строка `id · дд.мм чч:мм · название или участники · N мин[ · не прочитано][ · ждём: N]`; `--search` — `callMatches`; `--unread` — `isCallUnread`; `--promises` — есть невыполненные обещания; пусто → `Созвонов нет`.

`call frames`: без настроенного ffmpeg — ошибка запуска runner'а как есть; вывод — папка и строки `мм:сс  <путь>`.

- [ ] **Step 1: Тесты** в `cli/calls.test.ts` (по образцу `cli/colleagues.test.ts`):
  - `call add` с `--guest`, без `--with` → id; без обоих → ошибка про участников;
  - полный `call add` (название, `--absent`, два `--dir`, `--for-me`, две `--topic`, `--promise` коллеги и гостя, `--open`, `--next`, `--recording`, `--frame` с подставным runner'ом) → `call show --json` содержит все поля, кадр лежит в `calls/<id>/`;
  - `--topic '[7:99] X'` → ошибка с примером `[мм:сс] Заголовок — текст`;
  - `call show` текстом: разделы в порядке выше, обещания пронумерованы, пустых разделов нет;
  - `call edit --promise-done 1` → `☑`; затем `call edit --promise "<та же строка>" --promise "Пётр: макет"` → первое всё ещё `☑`;
  - `call edit --read` на созвоне с `--absent` → `call list --unread` пуст; `call edit --title X --no-title` → ошибка;
  - `call list --search` находит по слову из расшифровки и из темы; `--promises` показывает только созвон с невыполненным обещанием;
  - `todo add "x" --note "контекст"` → `note`; `todo edit <id> --call <callId>` → `callId`, `--no-call` снимает.

- [ ] **Step 2: Реализация** в `cli/commands.ts`; раздел команд в `README.md`.

- [ ] **Step 3: Коммит** — `git commit -m "CLI: подробные созвоны, поиск, кадры"`

### Task 7: Проверка пачки и итог

**Files:**
- Modify: этот план — раздел «Итог пачки 1» в конце

- [ ] **Step 1:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — все зелёные; падения чинить в задаче, к которой они относятся, отдельным коммитом.
- [ ] **Step 2:** ручная проверка на временных данных: `WORKLOG_DATA_DIR=$(mktemp -d) WORKLOG_PROFILE=/nonexistent WORKLOG_ENV_FILE=/nonexistent bin/worklog …` — добавить двух коллег, созвон с гостем, темами и обещанием, `call show`, `call edit --promise-done 1`, `call list --search`.
- [ ] **Step 3:** живые данные пользователя: `~/.local/bin/worklog data commit --message "перед подробными созвонами"`, затем перезапуск сервера на 4317 по `CLAUDE.md` («Applying a change to the running app»), если он слушает; `~/.local/bin/worklog state` и `call list` отвечают.
- [ ] **Step 4:** «Итог пачки 1» в этом плане: что сделано, отступления от плана, отложенное в пачки 2–3; коммит `git commit -m "Подробные созвоны: итог пачки 1"`.

## Итог пачки 1

Сделано (`47dfd35..3516f01`): поля конспекта в модели и в файле созвона (старый `direction` читается как `directionIds`), запись и правка всех полей в `Store`, прочитано и обещания, кадры в `data/calls/<id>/` с чисткой папок удалённых созвонов при старте, `call frames`, расшифровка с таймкодами без фраз на тишине, CLI `call add|edit|show|list|frames`, `todo add --note`, `todo edit --call`. Полный набор зелёный: `npm test` 786, `test:web` 537, typecheck, build.

Отступления от плана:
- `formatPromiseLine(promise, colleagues)` — второй параметр нужен, чтобы собрать метку упоминания.
- `checkedParticipants` больше не требует непустой список (созвон с одними гостями); «никого нет» у договорённостей осталось.
- Тема делится и по « - » / « – », не только по « — »: агент и пользователь пишут дефисом.

Правки по ревью: удаление коллеги, который обещал, запрещено (в архив), упоминания в новых блоках при удалении становятся текстом; `call edit` проверяет всё до первой записи (`--read` на созвоне, где я был, без `--absent`; `--promise-done` вместе с `--promise`); `call add` проверяет файлы кадров до записи созвона, а при сбое импорта пишет id созвона в ошибке; «Субтитры сделал» выбрасывается; имя кадра — только `<id>.jpg`.

Отложено (мелочи ревью): путь `--frame` берётся до первого пробела («Снимок экрана …» не проходит); `--recording ""` записывает текущую папку; ветка замены кадров при `--no-frame --frame` мёртвая (это конфликт флагов); поиск не находит по автору обещания, если он не участник; `setCallRead`/`setCallPromiseDone` не меняют `updatedAt`; `updateCall` с кадрами на несуществующем созвоне отвечает про кадр, а не про созвон.

На заметку пачкам 2–3: файлы старого формата переписываются при правке своего созвона, а не при старте; поиск смен сцены не берёт первый кадр видео; `-fps_mode` требует ffmpeg 5.1+; временную папку `call frames` никто не чистит; API окна для новых полей (PATCH, прочитано, обещания, кадры) — пачка 2. На живом созвоне `call frames` выдал 30 кандидатов к 58-й минуте: смена картинки даёт пачки кадров через секунду, и лимит съедают повторы — стоит выкидывать кандидатов ближе 20 секунд к предыдущему.
