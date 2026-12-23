# Палитра ⌘K Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** по ⌘K найти что угодно в Worklog или сделать частое действие.

**Architecture:** правила совпадения и порядка - чистые функции (`shared/model.ts` для слов и созвонов, `web/src/app/palette/palette-search.ts` для списка). `PaletteStore` держит открытие, недавние и сообщение на кнопке; компонент `wl-palette` - ввод, выделение, запуск. Переход к строке на экране - `core/reveal.ts`.

**Tech Stack:** Angular 22 (signals, OnPush), Vitest, node:test.

**Spec:** `docs/superpowers/specs/2026-12-23-command-palette-design.md`

## Global Constraints

- Коммиты в `main`, короткая строка по-русски, без пуша. Ничего о компании. Комментарии по-английски, новые тесты по-русски.
- Подсказки `wlTooltip`; никаких `<dialog>` и Popover API. Полный прогон тестов - один раз в конце.
- Тексты дословно: «Найти или сделать…», «Дело добавлено», «Не удалось поискать в расшифровках», «ещё N», «Новое дело «…»», «Новое направление «…»».
- Поиск на экранах не меняется; `shellMin` не поднимать.

## Review Focus

- Быстрый Enter до ответа сервера по расшифровкам: дело не создаётся, если созвон нашёлся (задача 5).
- Поздний ответ на прежний запрос не попадает в новый (задача 5).
- Колесо под неподвижной мышью не меняет выделение (задача 5: выделяет `pointermove`, не `mouseenter`).
- Дело с упоминанием коллеги, сделанное давно: «История» его находит (задача 3).
- Удалённое направление в недавних не показывается (задача 4).

### Task 1: слова и поиск по созвонам

**Files:** `shared/model.ts`, `shared/model.test.ts`, `server/api.ts`, `server/api.test.ts`, `web/src/app/core/{api,worklog-store}.ts`

**Produces:** `foldText(text): string` (нижний регистр, ё→е, длина та же); `queryWords(query): string[]`; `textSnippet(plain, at, length): string` (по 40 знаков вокруг, «…»); `callSearchTexts(call, colleagues): string[]` (поля созвона без расшифровки, упоминания именами); `callWordsSnippet(call, query, colleagues): string | null` - все слова есть в полях или расшифровке, и хотя бы одного нет в полях; кусок вокруг первого такого слова. `GET /api/call-search?q=…&words=1` -> `{id, snippet}[]`; без `words` ответ прежний. `WorklogStore.searchCallWords(query)`.

- [ ] Тесты: слово в названии + слово в расшифровке -> кусок с ним; все слова в полях -> null; одного слова нет нигде -> null; «елки» находит «ёлки»; ответ API с `words=1` и без. RED -> код -> GREEN -> коммит.

### Task 2: порядок списка

**Files:** `web/src/app/palette/palette-search.ts`, `.spec.ts`

**Produces:**
- `PALETTE_GROUPS = ['sections','directions','todos','notes','colleagues','calls','links','history','actions']`, `GROUP_TITLES`
- `PaletteItem { key; group; title; texts: string[]; finished: boolean; at: string; owner?: string }` (`owner` - направление события)
- `Found { item; rank: 0|1|2|3; snippet: string | null }`
- `findItems(items, query, callHits: ReadonlyMap<string, string>): { top: Found | null; groups: { group; rows: Found[] }[] }`

- [ ] Тесты по разделу «Как ищет» спеки: четыре ступени; слова в любом порядке и разных полях; свежее выше; готовое в конце и первым только без открытых совпадений по названию; первая строка не повторяется; только в тексте -> `top: null`; действие проигрывает направлению при равенстве, но выигрывает у текста; событие - одно на направление и только если направление не нашлось; созвон из `callHits` с его куском. RED -> код -> GREEN -> коммит.

### Task 3: показать строку на экране

**Files:** `web/src/app/core/reveal.ts`, `todos/todo-list.ts`, `todos/todo-row.ts`, `knowledge/{knowledge-view,note-card}.ts`, `history/{history-view,history-feed}.ts`, `styles.scss`, спеки

**Produces:** `Reveal { target: Signal<{kind:'todo'|'note'|'history'; value: string} | null>; show(kind, value); done() }`; `revealOnScreen(kind, prepare: (value) => boolean | void)` для конструктора экрана; строки помечены `data-reveal`, найденная на 1,6 с получает `wl-found`.

- [ ] Тесты: дело из «Позже» и из свёрнутого «Сделано сегодня» раскрывает группу и подсвечивается; список внутри направления не реагирует; «Знания» сбрасывают свой поиск; «История» получает запрос и находит текст с упоминанием. RED -> код -> GREEN -> коммит.

### Task 4: открыть и закрыть

**Files:** `palette/palette-store.ts`, `core/platform.ts`, `core/hotkeys.ts`, `top-bar/*`, `update/update-check.ts`, `app.{ts,html}`, спеки

**Produces:** `PaletteStore { open: Signal<boolean>; note: Signal<string|null>; recent: Signal<Direction[]>; toggle(); close(restoreFocus = true); say(text) }`; `hotkeyOf(event, windows = false)` с `{kind:'palette'}`; `UpdateCheck { note; run() }` из `TopBar`.

- [ ] Тесты: ⌘K из поля и с `key: 'л'`; Ctrl+K только на Windows; при экскурсии, «Что нового», поручении не открывается; при открытой палитре ⌘W не закрывает вкладку, ⌘Z в поле не перехватывается; недавние - без показанных и удалённых, до 5, переживают перезапуск; кнопка в полосе и «Дело добавлено» на 2 с. RED -> код -> GREEN -> коммит вместе с задачей 5.

### Task 5: палитра

**Files:** `palette/palette.{ts,html,scss,spec.ts}`, `palette/palette-items.ts`, `todos/new-todo.ts` (общий разбор дела из `TodoList`), `core/worklog-store.ts` (`createDirection(): Promise<string>`)

- [ ] Тесты: каждая строка таблицы «куда ведёт»; ↑↓ по кругу; Esc; «ещё N» раскрывает; действия из таблицы; новое дело с датой; новое направление открывается с задачами; ошибка оставляет палитру и текст; ожидание расшифровок (четыре исхода) и устаревший ответ; выделение держится при обновлении данных. RED -> код -> GREEN -> коммит.

### Task 6: документы и проверка вживую

- [ ] `docs/specs/worklog.md`, `README.md`, `CLAUDE.md`, шаг «tabs» экскурсии, «Что нового» с картинкой из демо.
- [ ] Вживую в демо: светлая и тёмная темы, узкое окно, клавиши. `npm test`, `typecheck`, `test:web`, `build`. Коммит.
- [ ] Независимое ревью, один проход исправлений, `npm run launcher` не нужен (оболочка не менялась).
