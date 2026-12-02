# Коллеги, пачка 2: окно — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** в окне — страница «Коллеги» (список и карточка с историей), плашки упоминаний с карточкой при наведении везде, где окно показывает тексты, и правка текстов с упоминаниями без поломки ссылок.

**Architecture:** данные и API уже есть (пачка 1, `docs/superpowers/plans/2026-12-02-colleagues-1-data.md`, «Итог пачки 1»). Окно разбирает метки `@[Имя](id)` функцией модели `mentionSegments`; плашка — компонент `wl-mention`; строки — `wl-mention-text`, многострочные — `wl-rich-text` с новым видом части. В полях ввода метки показываются как `@Полное Имя` и разбираются обратно `parseMentions` при сохранении. Страница — новая постоянная вкладка `colleagues`.

**Tech Stack:** Angular 22 (zoneless, standalone, signals, OnPush), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-02-colleagues-design.md`

**Пачка 3 (не здесь):** выбор по `@` всплывающим списком, созвоны и договорённости в ленте направления, раскрытие и правка созвона, метка созвона у дела, демо, «Что нового», спека `docs/specs/worklog.md`.

## Global Constraints

- CLAUDE.md клона: standalone, OnPush, `inject()` выше зависимых полей, сигналы, префикс `wl`; BEM `wl-<name>` + сокращение (`colleagues-view` → `cv__…`), модификаторы `_mod`, плоский SCSS, цвета и размеры из `--wl-*`; вид — нативный macOS, светлая и тёмная темы.
- Всплывающие карточки — свои компоненты (`position: fixed` по координатам, стиль `.bd__popover`), не Popover API и не `<dialog>`; закрытие по Esc и уходу указателя.
- Ничего о компании и людях: в тестах — Олег Смирнов, Марина Соколова, Вера Козлова, Игорь Лебедев, `example.com`.
- Тексты интерфейса по-русски; без `as` (кроме `as const`).
- Тесты пишутся с задачей; весь набор (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — один раз в задаче 7.

## Review Focus

- Текст без меток и с несколькими метками подряд, метка в начале и в конце строки: сегменты без пустых кусков. Тест — задача 1.
- Метка коллеги, которого уже нет (удалён): плашка с именем из метки, без карточки, клик ничего не ломает. Тест — задача 3.
- Правка текста дела с упоминанием без изменений (Enter сразу): запрос не уходит. Тест — задача 5.
- Склонённое имя в поле («@Олегу»): сохранение не уходит, ошибка в полосе ошибок, поле остаётся с текстом. Тест — задача 5.
- Архивный коллега с днём рождения сегодня: без 🎂 и подсветки. Тест — задача 6.

---

### Task 1: Модель и ядро окна

**Files:**
- Modify: `shared/model.ts` (блок colleagues), `shared/colleagues.test.ts`
- Modify: `web/src/app/core/api.ts`, `web/src/app/core/worklog-store.ts`, `web/src/app/core/worklog-store.spec.ts`
- Create: `web/src/app/core/colleague-nav.ts`

**Interfaces — Produces:**
```ts
// shared/model.ts
export type MentionSegment = { kind: 'text'; text: string } | { kind: 'mention'; id: string; name: string; known: boolean };
export function mentionSegments(text: string, colleagues: readonly Pick<Colleague, 'id' | 'name'>[]): MentionSegment[]
// api.ts
createColleague(body: NewColleague): Observable<Colleague>; patchColleague(id, body: ColleagueChange): Observable<Colleague>
addAgreement(body: NewAgreement): Observable<Agreement>; deleteAgreement(id): Observable<void>
// WorklogStore
readonly colleagues: Signal<Colleague[]>                 // sortColleagues(state.colleagues, clock.today())
readonly birthdaysToday: Signal<Colleague[]>             // действующие с birthdayMark(…, today) !== null
colleagueById(id: string): Colleague | undefined
typed(text: string): string                              // renderMentions(text, colleagues, 'at') — для полей ввода
plain(text: string): string                              // renderMentions(text, colleagues, 'plain') — для title, заголовка окна, уведомлений
withMentions(raw: string): string | null                 // parseMentions; ошибка → actionError, null
createColleague(name: string): Promise<string>           // id нового
updateColleague(id: string, change: ColleagueChange): Promise<void>
addAgreement(body: NewAgreement): Promise<void>; deleteAgreement(id: string): Promise<void>
// colleague-nav.ts
@Injectable({ providedIn: 'root' }) export class ColleagueNav { readonly selected: Signal<string | null>; open(id: string): void /* select + tabs.openTab('colleagues') */; select(id: string | null): void }
```

- [ ] Тесты: `mentionSegments('с @[Олег Смирнов](a2) и @[Ушедший](zz9).', …)` → `text 'с '`, `mention a2 'Олег Смирнов' known`, `text ' и '`, `mention zz9 'Ушедший' known:false`, `text '.'`; строка без меток → один `text`; пустая строка → `[]`; метка в начале и в конце — без пустых `text`. `WorklogStore.withMentions('@Олегу')` → `null` и `actionError()` с «Олег Смирнов»; `typed`/`plain` по состоянию с коллегой.
- [ ] Реализация; `actionFailure` ставится методом `reportProblem(message)` (новый, приватный сеттер уже есть).
- [ ] Commit `Коллеги в окне: ядро и сегменты упоминаний`

### Task 2: Вкладка и пункт сайдбара

**Files:** `web/src/app/core/tabs-layout.ts` (`FIXED_TABS` + `'colleagues'`), `core/tabs-store.ts` (`view`: «Коллеги», иконка `👥︎`), `pane/pane.ts|html` (`@case ('colleagues') { <wl-colleagues-view> … }`), `sidebar/sidebar.ts|html|scss` (`NAV_TABS` после `knowledge`; у «Коллеги» вместо числа — `🎂`, когда `birthdaysToday().length > 0`, `title` — «Сегодня день рождения: <имена>»); спеки `tabs-layout`, `sidebar`.

- [ ] Тест сайдбара: с коллегой, у которого ДР сегодня, у пункта «Коллеги» есть 🎂 и title с именем; у архивного — нет.
- [ ] Commit `Коллеги в окне: вкладка и пункт сайдбара`

### Task 3: Плашка упоминания и карточка при наведении

**Files:** Create `web/src/app/colleagues/mention.ts|html|scss` (`wl-mention`), `colleagues/mention-text.ts` (`wl-mention-text`), `colleagues/mention.spec.ts`; Modify `rich-text/rich-text.ts|scss|spec` (часть `mention`).

**Interfaces:**
```ts
@Component({ selector: 'wl-mention' }) class Mention { readonly colleagueId = input.required<string>(); readonly name = input.required<string>(); }
@Component({ selector: 'wl-mention-text' }) class MentionText { readonly text = input.required<string>(); }  // однострочный текст: сегменты → span и wl-mention
// rich-text: TextPart.kind + 'mention' (value = name, id); textParts получает colleagues вторым аргументом
```
- Плашка: имя текущее (`colleagueById(id)?.name ?? name`), фон `--wl-accent` 12%, скругление 4px, без переноса внутри; 🎂 после имени при ДР сегодня (не архивный); у архивного — бледнее, title «в архиве». Неизвестный id — плашка серая, без карточки и клика.
- Наведение 350 мс → карточка (`position: fixed`, место — `tooltipPlace` из `tooltip.ts`): имя (+🎂), «должность · команда», зоны метками, «в архиве», строка «Сегодня день рождения» (или «День рождения в субботу/воскресенье»), последнее из истории («созвон · 1 дек · формат статуса»), кнопка «Открыть карточку». Уход указателя с плашки и карточки дольше 200 мс, Esc, прокрутка — закрывают.
- Клик по плашке или «Открыть карточку» → `ColleagueNav.open(id)`.

- [ ] Тесты: плашка показывает текущее имя после переименования; клик открывает вкладку `colleagues` и выбирает id; неизвестный id — без кнопки; `wl-mention-text` рендерит текст и плашку; `textParts` с меткой внутри строки с кодом и адресом.
- [ ] Commit `Коллеги в окне: плашка упоминания и карточка при наведении`

### Task 4: Упоминания везде, где окно показывает тексты

**Files (Modify):** `todos/todo-row.html` (текст дела и «от …» — `wl-mention-text`), `board/direction-card.html` («жду: …»), `direction/event-feed.html`, `history/history-view.html` (записи ленты), `focus/focus-pill.html` (дело, «от»), `knowledge/note-card` (уже `wl-rich-text`); строки-атрибуты и тексты вне шаблона — через `store.plain`: `background/background-pill.ts` (title), `agent/agent-sheet.ts` (subject, перечень дел), `focus/focus-store.ts` (заголовок окна), `focus/focus-signal.ts` (уведомление), `todos/todo-row.html` `aria-label`, `board/direction-card.ts` «от …» в счётчике дел (`todoStats.requesters` — через `plain`).

- [ ] Тест: строка дела с меткой в тексте и в «от» показывает две плашки и не показывает `@[`; карточка направления «жду: <плашка>».
- [ ] Проверка: `grep -rn "@\[" web/dist` после сборки не находит сырых меток в выводе (ручная проверка на демо-данных с меткой — задача 7).
- [ ] Commit `Коллеги в окне: плашки в делах, карточках, ленте и истории`

### Task 5: Правка текстов с упоминаниями

**Files (Modify):** `todos/todo-row.ts|html` (правка текста, заметки, «от кого» — поле показывает `store.typed(...)`, сохранение — `store.withMentions`, сравнение с исходным — по разобранному тексту), `direction/direction-view.ts|html` («жду: кого»), `direction/event-feed.ts` (новое событие), `todos/todo-list.ts` (новое дело: текст и «от кого» перед отправкой через `withMentions`), `knowledge/note-editor.ts|html` (тело заметки).

- [ ] Тесты (`todo-row`): поле правки показывает `@Олег Смирнов`; Enter без изменений — `updateTodo` не вызван; изменённый текст с `@Марина Соколова` уходит меткой; `@Олегу` — `updateTodo` не вызван, `actionError` задан. `todo-list`: «позвонить от @Олег Смирнов» → `requestedBy` меткой (распознавание «от …» в `parseTodoInput` уже отдаёт строку после «от»).
- [ ] Commit `Коллеги в окне: правка текстов с упоминаниями`

### Task 6: Страница «Коллеги»

**Files:** Create `web/src/app/colleagues/colleagues-view.ts|html|scss|spec.ts` (`wl-colleagues-view`, `cv__`), `colleagues/colleague-card.ts|html|scss` (`wl-colleague-card`, `cc__`).

- Шапка как у «Знаний»: «Коллеги · N», поиск (⌘F) по `colleagueMatches`, «＋ Коллега» (строка ввода имени над списком, Enter создаёт и выбирает), проекция панели.
- Слева список (260 px): кружок с инициалами (цвет по id из тех же 8 тонов, что `JIRA_TONES`), имя, должность, зоны метками; ДР сегодня — строка подсвечена (`--wl-warn` 14%), 🎂 и «сегодня»/«в субботу»/«в воскресенье»; архивные — внизу, бледные, «в архиве». Выбранный — `--wl-accent` 12%. Пустой список — подсказка «Заведите коллегу — „＋ Коллега“ или фразой агенту: „запиши в worklog: Олег Смирнов — бэкенд, платежи“».
- Справа карточка выбранного (`ColleagueNav.selected`, по умолчанию первый): имя (правка двойным кликом), поля «Должность», «Команда», «Зоны» (через запятую), «Контакт», «День рождения» (ДД.ММ или ДД.ММ.ГГГГ → `MM-DD`/`YYYY-MM-DD`), «Заметка» (несколько строк) — правка на месте, сохранение по Enter/уходу, Esc — отмена; «В архив» / «Вернуть из архива».
- История: фильтры «все · созвоны · договорённости · задачи · знания» (`historyEntriesFor`), записи — значок вида (📞 🤝 ● ○/✓ ⏳ 📖), дата, текст через `wl-mention-text`, направление; запись с направлением открывает его вкладку; договорённость — ✕ удаляет (⌘Z вернёт). Строка «＋ Договорённость»: текст, Enter — `addAgreement` с этим коллегой и сегодняшней датой; `@` в тексте разбирается `withMentions`.

- [ ] Тесты: поиск «бэк» оставляет одного; ДР сегодня — первым и с 🎂; архивный с ДР сегодня — внизу без 🎂; правка должности вызывает `updateColleague(id, { position })`; «В архив» — `{ archived: true }`; фильтр «договорённости» оставляет только их; «＋ Договорённость» вызывает `addAgreement` с `participantIds: [id]`.
- [ ] Commit `Коллеги в окне: страница со списком и карточкой`

### Task 7: Проверка пачки

- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — зелёные.
- [ ] Ручная проверка на `npm run demo` с коллегами, заведёнными через CLI в его временной папке: страница, плашки, карточка при наведении, правка с `@`, тёмная тема — снимки через chrome-devtools.
- [ ] Ревью всей пачки свежим агентом; правки — `Коллеги в окне: правки по ревью пачки 2`; «Итог пачки 2» в этом плане.
- [ ] `npm run build`, попросить ⌘R в окне Worklog.

## Итог пачки 2

Сделано: `f68968a`..`ac7866c`, проверки — `npm test` 716/716, typecheck, `test:web` 489/489, сборка; ручная проверка на демо (светлая и тёмная темы); ревью всей пачки, правки — `ac7866c`.

Решения по ходу:
- Задачи 1-6 — одним коммитом кода и одним с тестами: естественный размер.
- Страница «Коллеги» грузится `@defer` при первом открытии: иначе бандл превышал бюджет 650 kB; при сбое загрузки — подсказка «⌘R».
- В истории коллеги тексты простыми именами (без плашек), как их даёт `colleagueHistory`.
- `parseTodoInput` понимает «от @Имя Фамилия».
- Карточка при наведении переносится в `body`: предок с `backdrop-filter` (облачко помидора) ставил её мимо окна; слушатели Esc и прокрутки — только пока карточка открыта.
- В таблетке помидора дело — простым текстом (плашка в кнопке перехватывала клик); название запуска агента — простыми именами (облачко «на фоне», вкладка терминала).
- Склонённое имя в «от кого» оставляет меню открытым с текстом.

Отложенные мелочи ревью:
- Ошибка разбора в редакторе заметки видна дважды (полоса ошибок и сам редактор).
- Метка сразу после буквы, `.`, `-`, `/` или другой метки (`@[A](a)@[B](b)`) после правки поля становится текстом — важно для выбора по `@` в пачке 3.
- Клик по плашке при активном поиске на странице «Коллеги» показывает первую найденную строку вместо этого коллеги (сбросить поиск в `ColleagueNav.open`).
- Счётчик «от …» на карточке доски дублирует имя, если у одного человека метки со старым и новым именем.
- Поиск по истории и знаниям идёт по сырым меткам: новое имя после переименования не находится.
- Поле правки дела остаётся открытым после неудачного сохранения по уходу фокуса.
