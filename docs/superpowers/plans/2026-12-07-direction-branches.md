# Все ветки направления — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** карточка направления показывает основную и дочерние ветки с копированием, «Перейти» (checkout в папке проекта) и MR каждой ветки; MR всех веток сами попадают в ссылки.

**Architecture:** чистые функции веток в `shared/model.ts`; сервер — `server/branches.ts` (опрос origin по префиксам вместо прежнего `linkMergeRequests`, состояние в памяти, текущая ветка, переход) поверх разбора `ls-remote` в `server/merge-requests.ts`; окно — `BranchesStore` и расширенный `wl-branch-line`.

**Tech Stack:** Node 24 (`node:test`), git CLI, Angular 22 (signals, Vitest).

**Spec:** `docs/superpowers/specs/2026-12-07-direction-branches-design.md`

## Global Constraints

- Правила `CLAUDE.md` клона: ничего о компании в коде/тестах (`TEST_PROFILE`, `example.com`), без `as`, `.ts`-импорты, erasable syntax, OnPush, `inject()` сверху, BEM `bl__…`, токены `--wl-*`, тексты интерфейса по-русски, минимум комментариев, тест сначала.
- git — через `execFile` с `quietGitEnv()` и `LC_ALL=C` (разбор английского вывода); таймауты: `ls-remote` и `switch` 30 с, `fetch` 60 с.
- Переход — только по запросу окна, только на ветку из известного серверу списка.
- Дочерняя ветка: `name` начинается с `base`, следующий символ не буква/цифра, в хвосте нет ключа тикета (`ticketKeysIn`).
- MR основной ветки — заголовок `MR !N`; дочерней — `MR !N <хвост>` (`MR !12 _widget`).
- Тексты отказов: `Есть правки в: a, b`; `Ветка открыта в <папка>`; `Не удалось получить ветку из origin: <первая строка git>`; `Переход уже идёт`; `Ветка не из направлений: <имя>`; прочее — первая строка git без `fatal: `/`error: `.

## Review Focus

- Одна голова у основной и дочерней ветки → MR только основной (тест в задаче 1).
- `feature/APP-1` рядом с `feature/APP-12` и `feature/APP-1_WEB-2` → не дочерние (задача 1).
- Ветки нет локально, есть в origin → fetch, затем переход и отслеживание origin (задача 2, временный репозиторий).
- Мешающие неотслеживаемые файлы (не только изменённые) → «Есть правки в: …» (задача 2).
- Сервер только что запущен, опроса ещё не было → карточка показывает основную ветку без кнопки, переход отказывает (задачи 2, 4).

---

### Task 1: модель и разбор ls-remote

**Files:**
- Modify: `shared/model.ts` (рядом с `directionBranch`), `server/merge-requests.ts`
- Test: `shared/model.test.ts` (или файл, где тестируется `directionBranch`), `server/merge-requests.test.ts`

**Interfaces:**
- Produces (model): `isChildBranch(base: string, name: string): boolean`; `branchTail(base: string, name: string): string` (`''` для основной); `mergeRequestTitle(id: number, base: string, branch: string): string`; `interface DirectionBranch { name: string; mr: number | null }`; `interface BranchesState { enabled: boolean; current: string | null; directions: Record<string, DirectionBranch[]> }`.
- Produces (merge-requests): `scanOutput(output: string, bases: readonly string[]): Map<string, DirectionBranch[]>` — по каждой основной: основная первой (всегда, `mr` по правилу), затем найденные в origin дочерние по алфавиту; `scanBranches(codeRoot, bases, lsRemote): Promise<Map<string, DirectionBranch[]>>` — шаблоны `refs/heads/<base>*` на каждую основную + `refs/merge-requests/*/head`; пустой `bases` — без вызова git. `matchMergeRequests`, `findMergeRequests`, `linkMergeRequests` удаляются.

- [ ] Тесты модели: `isChildBranch('feature/APP-1', …)` — true для `feature/APP-1_aliases`, `feature/APP-1-fix`, `feature/APP-1/x`; false для `feature/APP-1`, `feature/APP-12`, `feature/APP-1_WEB-2`. `branchTail('feature/APP-1', 'feature/APP-1_x') === '_x'`. `mergeRequestTitle(12, b, b) === 'MR !12'`, `mergeRequestTitle(12, b, b + '_x') === 'MR !12 _x'`.
- [ ] Тесты `scanOutput`: вывод с основной, `_aliases`, `_imports` (разные головы), `APP-12`-соседом и тремя MR-ссылками → `[{base, mr: newest}, {_aliases, mr}, {_imports, mr: null}]`; основная и дочерняя с одной головой → MR у основной, у дочерней `null`; две дочерние с одной головой без основной в origin → обе `null`, основная в списке с `null`. `scanBranches` спрашивает `['refs/heads/<base>*', 'refs/merge-requests/*/head']`.
- [ ] Запустить `node --test shared server/merge-requests.test.ts` — FAIL.
- [ ] Реализовать; MR — самый новый номер на голове (как прежний `matchMergeRequests`).
- [ ] Тесты — PASS (тесты `linkMergeRequests` переезжают в задачу 2).

### Task 2: `server/branches.ts` — опрос, текущая ветка, переход

**Files:**
- Create: `server/branches.ts`, `server/branches.test.ts`
- Modify: `server/store.ts` (`applyMergeRequests`), `server/store.test.ts`, `server/worktree.ts` (экспорт `checkedOutAt`), удалить остатки `linkMergeRequests` из `server/merge-requests.test.ts`

**Interfaces:**
- Consumes: задача 1.
- Produces: `Store.applyMergeRequests(found: ReadonlyMap<string, readonly DirectionBranch[]>): Promise<number>` — ключ — id направления, добавляет ссылку на каждую ветку с `mr !== null` с заголовком `mergeRequestTitle`, без дублей по номеру, без события, пропускает done/пример; `createBranches(opts: { store: Store; codeRoot: string; lsRemote?: LsRemote; onChange: () => void }): Branches`, где `interface Branches { scan(): Promise<void>; state(): Promise<BranchesState>; checkout(branch: string): Promise<BranchesState> }`; `currentBranch(codeRoot: string): Promise<string | null>`.
- `scan()`: открытые свои направления → их основные (`directionBranch`) → `scanBranches`; состояние в памяти по id направления; при изменении — `onChange()`; `store.applyMergeRequests` только если в профиле есть `gitlab.mergeRequestsUrl`; сбой git — состояние прежнее, без исключения; параллельный вызов ждёт текущий.
- `state()`: `{ enabled: true, current: await currentBranch(codeRoot), directions }` (detached → `null`).
- `checkout(branch)`: имя не из состояния → `ValidationError('Ветка не из направлений: …')`; уже идёт → `HttpError(409, 'Переход уже идёт')`; нет `refs/heads/<branch>` → `git fetch origin refs/heads/<b>:refs/remotes/origin/<b>`; `git switch <b>`; отказы — `HttpError(409, текст из Global Constraints)`; успех → `onChange()` и новое `state()`.

- [ ] Тесты store: MR основной и дочерней → две ссылки `MR !3015`, `MR !3016 _x` по порядку, повтор — 0; без адреса MR — 0; пропуск done.
- [ ] Тесты branches на временном репозитории (bare origin + клон, как `worktree.test.ts`; MR-ссылки через `git update-ref refs/merge-requests/N/head` в bare): scan находит дочерние и зовёт `onChange` один раз (второй scan без изменений — не зовёт); сбой `lsRemote` — состояние прежнее; переход на ветку только из origin — после него `current` она и у неё upstream `origin/<b>`; изменённый файл, мешающий переходу → `Есть правки в: f.txt`; неотслеживаемый мешающий → то же; ветка в другом worktree → `Ветка открыта в <папка>`; неизвестная ветка → отказ без вызова git; до первого scan — отказ.
- [ ] FAIL → реализовать → PASS.

### Task 3: проводка сервера, API, README/спека

**Files:**
- Modify: `server/app.ts` (опция `branches?: { codeRoot: string; pollMs: number; lsRemote?: LsRemote }` вместо `mergeRequests`; таймер `scan`), `server/api.ts`, `server/main.ts` (опция при `CODE_ROOT` и `profile.branch`, без условия на адрес MR), `server/api.test.ts:908`, `README.md`, `docs/specs/worklog.md`, `CLAUDE.md`
- Test: `server/api.test.ts`

**Interfaces:**
- Produces: `GET /api/branches` → `BranchesState` (без опции — `{ enabled: false, current: null, directions: {} }`); `POST /api/branches/checkout` `{ branch }` → `BranchesState` (без опции — 503); `POST /api/jira/refresh` запускает `scan()` вместо прежнего MR.
- [ ] Тесты api: оба маршрута с подменённым `lsRemote` и временным репо; refresh зовёт scan.
- [ ] FAIL → реализовать → PASS; `npm test`, `npm run typecheck`.
- [ ] README: «Что уходит с машины» (GitLab: ветки по префиксу, fetch ветки перед переходом), абзац о папке проекта (переключает ветку по «Перейти»), описание направления; спека §«Направление» и GitLab; `CLAUDE.md` — строка о `server/branches.ts`.

### Task 4: окно — `BranchesStore` и строка веток

**Files:**
- Create: `web/src/app/core/branches-store.ts`, `web/src/app/direction/branch-line.spec.ts`
- Modify: `web/src/app/core/api.ts`, `web/src/app/core/live-updates.ts` (`reload` грузит ветки), `web/src/app/app.ts` (`window:focus` грузит ветки), `web/src/app/direction/branch-line.{ts,html,scss}`, `web/src/app/direction/direction-view.html`

**Interfaces:**
- Produces: `BranchesStore { state: Signal<BranchesState | null>; switching: Signal<string | null>; errors: Signal<Record<string, string>>; load(): Promise<void>; checkout(branch: string): Promise<void> }` — ошибка 409 кладётся в `errors[branch]` (текст из ответа), успешный переход и новый `load` очищают ошибки.
- `wl-branch-line` входы: `branch: string` (основная), `directionId: string`. Строки: основная + `state.directions[id]` без основной; основная — полным именем, дочерние — `└ <хвост>`; у строки: MR-ссылка `MR !N` (если `mr` и есть адрес MR в профиле: `mergeRequestUrl`), «сейчас здесь» для `current`, иначе кнопка «Перейти», если ветка есть в `state.directions[id]`; ⧉ копирует полное имя; под строкой — текст ошибки.
- [ ] Spec: рендер трёх строк с хвостами и «сейчас здесь»; без состояния — одна строка без «Перейти»; ошибка перехода видна у своей строки; ⧉ копирует полное имя дочерней.
- [ ] FAIL → реализовать → PASS; `npm run test:web`, `npm run build`.

### Task 5: демо, «Что нового», финальная проверка

**Files:**
- Modify: `scripts/demo-data.ts` (`seedDemoCode(dir)`: bare origin + клон на `dev`, ветки `feature/APP-101_WEB-102`, `_widget`, `_errors`, MR-ссылки 12 и 14), `scripts/demo.sh` (`WORKLOG_CODE_ROOT`), `shared/whats-new.ts` (релиз `2026-12-07-2`), `web/public/whats-new/2026-12-07-2/branches.png`
- [ ] Демо поднимается, карточка «Карта пунктов выдачи» показывает три ветки, MR и «сейчас здесь»; переход работает.
- [ ] Картинка: 1080 px, ≤580 px, ≤300 КБ; `scripts/whats-new.test.ts` PASS.
- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — все зелёные; коммит в `main`, без пуша.
