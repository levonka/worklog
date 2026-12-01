# Дела «на фоне» — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ручная отметка «идёт на фоне» у дела и счётчик фоновых дел и запусков агента в строке вкладок.

**Architecture:** поле `Todo.backgroundSince` ставит и снимает сервер по `TodoPatch.background`; отметка снимается при `done`. Окно показывает её в строке дела, на карточке направления и в новой пилюле `wl-background-pill` рядом с `wl-focus-pill`.

**Tech Stack:** Node `node:test` (server, CLI), Angular 22 + Vitest (web).

**Spec:** `docs/superpowers/specs/2026-12-01-background-todos-design.md`

## Global Constraints

- Без `as`-кастов, erasable TS, `.ts`-расширения в импортах сервера.
- BEM: хост `wl-background-pill`, элементы `bp__*`; токены `--wl-*`; облачко в стиле `.fp__pop`.
- Тексты по-русски: «Идёт на фоне», «Снять „на фоне“», `⟳ N на фоне`, `⟳ на фоне`.
- Время — как у агента: «с 14:20» / «с 4 нояб 09:05» (вместо «25 мин» из дизайна — так единообразно с `✦`).
- Тест первым.

## Review Focus

- Готовое дело с отметкой: отметка снимается (иначе висит в счётчике) — тест в задаче 1.
- Повторная постановка не сдвигает время начала — тест в задаче 1.
- Дело из правила повтора: отметка не уходит в правило — тест в задаче 1.
- Старые данные без поля читаются; не-строка отклоняется валидатором — тест в задаче 1.
- Пилюля скрыта при N = 0 и считает запуски агента — тест в задаче 3.

---

### Task 1: модель, сервер, CLI

**Files:**
- Modify: `shared/model.ts` (Todo, новая `backgroundTodos`), `server/store.ts` (TodoPatch, updateTodo, isTodo), `server/api.ts` (PATCH todos), `cli/commands.ts` (todo edit, todoLine), README, `skills/worklog-update/SKILL.md`
- Test: `server/domain.test.ts`, `server/store.test.ts`, `cli/cli.test.ts`, `shared/model.test.ts` (или где лежат тесты модели)

**Interfaces:**
- Produces: `Todo.backgroundSince?: string` (ISO); `TodoPatch.background?: boolean`; `backgroundTodos(todos: readonly Todo[]): Todo[]` — открытые с отметкой, по `backgroundSince` по возрастанию.

- [ ] Тест domain: `updateTodo(id, { background: true })` ставит `backgroundSince`; повтор не меняет значение; `{ background: false }` убирает поле; `{ done: true }` убирает поле; у дела из правила повтора у правила поля нет.
- [ ] Тест store: `read` принимает дело с `backgroundSince` и отклоняет числовое.
- [ ] Тест модели: `backgroundTodos` пропускает готовые и без отметки, сортирует по началу.
- [ ] Тест CLI: `todo edit <id> --background` → в `todo list` строка содержит `⟳ на фоне`; `--no-background` снимает; оба флага сразу — код 1.
- [ ] Прогнать — падают. Реализовать. `npm test` — зелёный.
- [ ] README и скилл: строка про `--background` / `--no-background` («запустил ревьюер по делу — отметь на фоне»).
- [ ] Commit.

### Task 2: окно — строка дела и карточка направления

**Files:**
- Modify: `web/src/app/core/api.ts` (TodoPatch.background), `web/src/app/core/worklog-store.ts` (`backgroundTodos` computed), `web/src/app/agent/run-since.ts` (`sinceLabel(startedAt: string, today: Date): string`, `runSince` через неё), `web/src/app/todos/todo-row.{ts,html,scss}`, `web/src/app/board/direction-card.{ts,html,scss}`
- Test: `web/src/app/todos/todo-list.spec.ts`, `web/src/app/board/direction-card.spec.ts`

**Interfaces:**
- Produces: `WorklogStore.backgroundTodos: Signal<Todo[]>`, `sinceLabel`.

- [ ] Тест строки: у дела с отметкой метка `⟳ с 10:00`; пункт меню «Идёт на фоне» шлёт PATCH `{ background: true }`; у отмеченного — «Снять „на фоне“» шлёт `{ background: false }`; у готового дела пункта нет.
- [ ] Тест карточки: открытое отмеченное дело направления → `⟳ на фоне`; готовое — нет.
- [ ] Реализовать (метка `tr__bg`, в меню рядом с пунктами агента; `dc__bg`). `npm run test:web` — зелёный.
- [ ] Commit.

### Task 3: пилюля «на фоне» в строке вкладок

**Files:**
- Create: `web/src/app/background/background-pill.{ts,html,scss,spec.ts}`
- Modify: `web/src/app/tab-bar/tab-bar.{ts,html}` (`<wl-background-pill />` перед `<wl-focus-pill />`), `CLAUDE.md` (Layout)

**Interfaces:**
- Consumes: `WorklogStore.backgroundTodos`, `WorklogStore.activeRuns`, `updateTodo`, `finishAgent`, `sinceLabel`.

- [ ] Тест: без фоновых и запусков — пусто; дело + запуск → кнопка `⟳ 2 на фоне`; клик — облачко со строками «текст · с 10:00» (запуск с `✦` и `run.title`); ✕ у дела → PATCH `{ background: false }` и облачко закрыто; ✕ у запуска → POST `/api/agent/runs/<id>/finish`; Esc и клик по подложке закрывают.
- [ ] Реализовать. `npm run test:web` — зелёный.
- [ ] Commit.

### Task 4: документация, «Что нового», проверки

**Files:**
- Modify: `docs/specs/worklog.md` (Дела, Строка вкладок/доска, модель Todo), `scripts/demo-data.ts` (одно дело на фоне), `shared/whats-new.ts` (релиз `2026-12-01`), Create: `web/public/whats-new/2026-12-01/background.png`

- [ ] Demo: дело с `backgroundSince`; `npm run demo`, снимок пилюли с облачком 2x, 1080 px шириной, ≤580 px высотой, ≤300 KB.
- [ ] Пункт «Что нового»: «Дела на фоне», icon `⟳`, tint `teal`.
- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — всё зелёное.
- [ ] Commit; перезапуск сервера на 4317, если он слушает.
