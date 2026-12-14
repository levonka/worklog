# Ветка направления — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ветка направления находится в origin по ключам задач, переименовывается руками и хранится в направлении; личный шаблон ветки и «Терминал и редактор» — на новой странице «Настройки».

**Architecture:** `Direction.branch` + чистые функции модели (`templateBranch`, `directionBranch(direction)`, `branchCandidates`, `withPersonalBranch`); опрос веток читает все `refs/heads/*` origin, однозначную находку пишет в направление, неоднозначные отдаёт в `BranchesState.candidates`. Личный шаблон — две настройки env-файла, накладываются на профиль при старте сервера и CLI; бот остаётся на исходном профиле. В окне — переименование и плашки в `wl-branch-line`, новая вкладка `settings`.

**Tech Stack:** Node 24 (`node:test`), Angular 22 (Vitest), git.

**Spec:** `docs/superpowers/specs/2026-12-14-direction-branch-design.md`

## Global Constraints

- Правила `CLAUDE.md` клона: ничего о компании и людях в коде, тестах, доках и коммитах (ключи `APP-`/`WEB-`/`CORE-` из `TEST_PROFILE`, `example.com`); без `as`; erasable TS; `.ts` в импортах; тест первым.
- Тесты не ходят в настоящий origin: фейковый `LsRemote`; всё, что запускает сервер или CLI, задаёт `WORKLOG_PROFILE`, `WORKLOG_ENV_FILE`, `WORKLOG_DATA_DIR=$(mktemp -d)` и порт не 4317.
- Ветка направления — только у направлений с задачами в проектах профиля и при `profile.branch`; пример направления веток не получает.
- Найденная или заданная ветка не меняется сама; запись находки — без события в ленте.
- Шаблон: `WORKLOG_BRANCH_TEMPLATE` кончается на `{keys}`, до него — префикс (может быть пустым); `WORKLOG_BRANCH_SEPARATOR` — разделитель. Пустое значение в env — «не задано».
- Бот (`server/bot-code.ts`, `branchPrefix`) — на исходном профиле.
- Тексты окна по-русски; классы BEM `wl-<name>`, токены `--wl-*`.
- Тесты гоняются по файлу задачи; все четыре команды (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — в конце пачки. Пачка 1 — задачи 1–5 (модель, сервер, CLI), пачка 2 — 6–9 (окно, «Что нового»), каждая в своей сессии.
- Коммит после каждой задачи: одна короткая строка по-русски, без трейлеров.

## Review Focus

1. Ветку по шаблону удалили после влития MR, остались её дети: направление не получает `…_aliases` (задача 2, тест «дети пропавшей ветки по шаблону»).
2. Две открытых задачи в разных направлениях и ветка с обоими ключами: ни одно направление её не получает (задача 2, тест «чужие ключи»).
3. Ветка набрана строчными (`app-1-by`): находится (задача 2, тест «регистр»).
4. Переименование в пустую строку из окна: сбрасывает ветку к поиску и шаблону, а не сохраняет пустую (задача 8, тест «пустое имя — сброс»).
5. После сохранения шаблона сервер перезапускается: открытая вкладка «Настройки» показывает новое значение после переподключения, а при отказе — прежнее (задача 7, тест «отказ оставляет прежнее»).

---

## Пачка 1 — модель, сервер, CLI

### Task 1: ветка направления в модели

**Files:**
- Modify: `shared/model.ts` (`Direction`, раздел веток у `directionBranch`/`suggestBranch`)
- Modify: все вызовы `directionBranch`/`suggestBranch`: `server/branches.ts`, `server/store.ts` (`applyMergeRequests`), `web/src/app/agent/agent-sheet.ts`, `web/src/app/direction/direction-links.ts`, `web/src/app/direction/direction-view.ts`
- Test: `shared/model.test.ts`

**Interfaces:**
- Produces:
  - `Direction.branch?: string` — комментарий: «set by hand or found in origin; without it the profile's template»
  - `templateBranch(tickets: readonly Ticket[], profile: Profile | null): string | null` — нынешний `directionBranch` под новым именем, поведение то же
  - `directionBranch(direction: Pick<Direction, 'tickets' | 'branch'>, profile: Profile | null): string | null` — `null`, когда `templateBranch` `null` (без задач в проектах профиля ветки нет даже с `branch`); иначе `direction.branch ?? templateBranch(...)`
  - `suggestBranch(branch: string | null, template: AgentTemplate, profile: Profile | null): string` — принимает уже вычисленную ветку направления

- [ ] **Step 1: тесты** — переименовать нынешний тест `directionBranch joins…` в `templateBranch …` (те же ассерты); добавить:

```ts
test('directionBranch: своя ветка важнее шаблона, без задач проектов профиля ветки нет', () => {
  const tickets = ['APP-7301', 'WEB-4410'].map(key => ticketFromKey(key, TEST_PROFILE));
  assert.equal(directionBranch({ tickets }, TEST_PROFILE), 'feature/APP-7301_WEB-4410');
  assert.equal(directionBranch({ tickets, branch: 'WEB-4410_APP-7301' }, TEST_PROFILE), 'WEB-4410_APP-7301');
  assert.equal(directionBranch({ tickets: [ticketFromKey('CRM-1190', TEST_PROFILE)], branch: 'x-1' }, TEST_PROFILE), null);
  assert.equal(directionBranch({ tickets, branch: 'x' }, null), null);
});
```

  `suggestBranch`-тесты перевести на новую сигнатуру: `suggestBranch('feature/APP-7301', 'execute', TEST_PROFILE) === 'feature/APP-7301'`, `suggestBranch(null, 'execute', …) === 'main'`/база профиля, `suggestBranch('feature/APP-7301', 'question', …)` — база.
- [ ] **Step 2:** `node --test shared/model.test.ts` — FAIL (нет `templateBranch`, другая сигнатура).
- [ ] **Step 3:** реализовать в модели; вызовы перевести: везде, где было `directionBranch(direction.tickets, p)`, — `directionBranch(direction, p)`; в `agent-sheet` `suggestBranch(direction === undefined ? null : directionBranch(direction, p), template, p)`. `applyMergeRequests` берёт `directionBranch(direction, …)` и для заголовка MR.
- [ ] **Step 4:** `node --test shared/model.test.ts server/store.test.ts server/branches.test.ts` и `npm run typecheck` — PASS.
- [ ] **Step 5:** коммит «Ветка направления: поле branch поверх шаблона».

### Task 2: кандидаты в ветки направления

**Files:**
- Modify: `shared/model.ts` (раздел веток)
- Test: `shared/model.test.ts`

**Interfaces:**
- Produces:
  - `interface BranchOwner { id: string; keys: string[]; template: string | null; branch: string | null }` — открытое направление: ключи его задач в проектах профиля, имя по шаблону, своя ветка
  - `branchCandidates(owners: readonly BranchOwner[], heads: readonly string[]): Record<string, string[]>` — только для направлений без `branch`, с непустыми `keys`, чья ветка по шаблону не в `heads`; значение — отсортированные кандидаты, ключ отсутствует при пустом списке

Алгоритм (тесты его фиксируют):
1. Владение: `branch` каждого направления и его `template`, если он в `heads`.
2. Ключи в имени — `ticketKeysIn(name.toUpperCase())`; ключи направлений сравниваются в верхнем регистре.
3. Кандидат направления D: есть хотя бы один ключ D; нет ключей другого направления из `owners`; не принадлежит другому направлению; не равен и не ребёнок (`isChildBranch`) `D.template`.
4. Убрать детей других кандидатов D; оставить с наибольшим числом ключей D.

- [ ] **Step 1: тесты** (`test('branchCandidates: …')`, по одному на правило):
  - шаблон есть в heads → `{}`;
  - `['APP-1', 'APP-1-test', 'APP-1_base']` для `{keys:['APP-1'], template:'feature/APP-1'}` → `['APP-1']`;
  - регистр: `['app-1-by']` → `['app-1-by']`;
  - больше ключей: `['WEB-2', 'WEB-2_APP-1']` для `keys ['APP-1','WEB-2']` → `['WEB-2_APP-1']`;
  - ничья: `['APP-1', 'release/APP-1']` → `['APP-1', 'release/APP-1']`;
  - дети пропавшей ветки по шаблону: `['feature/APP-1_WEB-2_aliases']` для `template 'feature/APP-1_WEB-2'` → `{}`;
  - чужие ключи: D1 `APP-1`, D2 `WEB-2`, heads `['APP-1_WEB-2']` → `{}`;
  - чужая ветка: D1 `keys ['APP-1']`, D2 `keys ['WEB-2'], branch 'APP-1-x'`, heads `['APP-1-x', 'APP-1']` → D1 `['APP-1']`;
  - с `branch` и без `keys` направление не ищется.
- [ ] **Step 2:** `node --test shared/model.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `branchCandidates`.
- [ ] **Step 4:** `node --test shared/model.test.ts` — PASS.
- [ ] **Step 5:** коммит «Поиск ветки направления по ключам задач».

### Task 3: опрос веток находит и записывает

**Files:**
- Modify: `server/merge-requests.ts` (`scanBranches`), `server/branches.ts` (`scanOnce`, `state`), `server/store.ts`, `shared/model.ts` (`BranchesState`)
- Test: `server/merge-requests.test.ts`, `server/branches.test.ts`, `server/store.test.ts`

**Interfaces:**
- Consumes: `directionBranch`, `templateBranch`, `branchCandidates`, `BranchOwner` (задачи 1–2)
- Produces:
  - `scanBranches(codeRoot, bases, lsRemote?): Promise<{ byBase: Map<string, DirectionBranch[]>; heads: string[] }>` — один `ls-remote` с шаблонами `refs/heads/*` и `refs/merge-requests/*/head`, даже при пустых `bases` (нужны heads для поиска)
  - `BranchesState.candidates: Record<string, string[]>` — direction id → кандидаты, когда их больше одного
  - `Store.applyFoundBranches(found: ReadonlyMap<string, string>): Promise<number>` — пишет `branch` открытым не-примерам без `branch`, у которых `templateBranch` не `null`; без события; возвращает число записанных

- [ ] **Step 1: тесты:**
  - `merge-requests.test.ts`: `scanBranches` зовёт `lsRemote` с `['refs/heads/*', 'refs/merge-requests/*/head']` и возвращает `heads` по выводу.
  - `store.test.ts`: `applyFoundBranches` пишет ветку; не трогает направление с `branch`, пример, готовое и без задач проектов профиля.
  - `branches.test.ts` (фейковый `lsRemote`): одна находка → `direction.branch` записан, следующий `state()` без кандидатов, `onChange` вызван; две → `state().candidates[id]` из двух, данные не тронуты; ветка по шаблону в origin → ничего не пишется.
- [ ] **Step 2:** `node --test server/merge-requests.test.ts server/branches.test.ts server/store.test.ts` — FAIL.
- [ ] **Step 3:** реализовать. `scanOnce`: open-направления → `owners` (`keys` — ключи задач в проектах профиля) и `bases` (`directionBranch`); `scanBranches`; `branchCandidates(owners, heads)`; одиночные → `applyFoundBranches`, при записи сразу повторить скан (база сменилась); множественные → `candidates` в памяти; `changed` учитывает `candidates`.
- [ ] **Step 4:** те же тесты — PASS.
- [ ] **Step 5:** коммит «Опрос веток находит ветку направления в origin».

### Task 4: переименование — API и CLI

**Files:**
- Modify: `server/store.ts` (`setDirectionBranch`), `server/api.ts` (`PATCH /api/directions/:id`), `cli/commands.ts` (`dir branch`, `dir show`), `README.md` (список команд)
- Test: `server/store.test.ts`, `server/api.test.ts`, `cli/cli.test.ts`

**Interfaces:**
- Consumes: `templateBranch`, `isBranchName`
- Produces:
  - `Store.setDirectionBranch(id: string, branch: string | null): Promise<Direction>` — `null` или пустая после trim строка удаляют `branch`; некорректное имя → `ValidationError('Некорректное имя ветки: <name>')`; `templateBranch` `null` → `ValidationError('У направления нет задач <labels через «, »> — ветку не задать')`; пример → `ValidationError` как у других запретов примера. В истории отмены, `updatedAt` меняется.
  - `PATCH /api/directions/:id` с `branch` (`nullableString`) → `setDirectionBranch`, затем `void branches?.scan()`
  - CLI: `worklog dir branch <ref> <name>` и `worklog dir branch <ref> --reset`, печатает ветку или «ветка по шаблону: <имя>»; `dir show` печатает строку `Ветка: <имя>` (своя — как есть, по шаблону — с пометкой «(по шаблону)»)

- [ ] **Step 1: тесты** — по одному на каждое правило `setDirectionBranch`; API: PATCH c `{ branch: 'WEB-1_APP-2' }` → 200 и поле в ответе, `{ branch: 'a b' }` → 400; CLI: `dir branch` задаёт, `--reset` сбрасывает, `dir show` печатает строку.
- [ ] **Step 2:** `node --test server/store.test.ts server/api.test.ts cli/cli.test.ts` — FAIL.
- [ ] **Step 3:** реализовать; README — строка `worklog dir branch <ref> <name>|--reset` рядом с `dir rename`.
- [ ] **Step 4:** те же тесты — PASS.
- [ ] **Step 5:** коммит «Ветку направления можно задать руками».

### Task 5: личный шаблон ветки

**Files:**
- Modify: `server/env-file.ts` (`SETTINGS`, `settingProblem`), `server/config.ts` (экспорт личного шаблона, `integrationSettings`), `shared/model.ts` (`withPersonalBranch`, `IntegrationsView.branch`, `INTEGRATION_SETTINGS`), `server/main.ts`, `cli/worklog.ts`, `server/integrations.ts` (`readIntegrations`, `applyIntegrationSetting`)
- Test: `server/env-file.test.ts`, `shared/profile.test.ts`, `server/integrations.test.ts`, `server/integration-routes.test.ts`

**Interfaces:**
- Produces:
  - в модели `isBranchTemplate(value: string): boolean` (`/^[A-Za-z0-9._/-]*\{keys\}$/`) и `isBranchSeparator(value: string): boolean` (`/^[A-Za-z0-9._-]{1,3}$/`) — их же использует окно в задаче 7
  - настройки `WORKLOG_BRANCH_TEMPLATE` и `WORKLOG_BRANCH_SEPARATOR`; `settingProblem` проверяет через `isBranchTemplate`/`isBranchSeparator` («шаблон кончается на {keys}, до него — префикс ветки»; «1–3 символа: буквы, цифры, . _ -»)
  - `withPersonalBranch(profile: Profile | null, personal: { template?: string; separator?: string }): Profile | null` — без `profile.branch` возвращает профиль как есть; иначе новый объект с `branch.prefix` = шаблон без `{keys}`, `branch.separator` = личный; незаданное берётся из профиля
  - `INTEGRATION_SETTINGS` += `'branch-template'`, `'branch-separator'`; `applyIntegrationSetting` проверяет через `settingProblem` и пишет; пустое значение очищает настройку
  - `IntegrationsView.branch: { template: string | null; separator: string | null; profile: { prefix: string; separator: string } } | null` — `null` без `profile.branch`; `profile` — исходный профиль (у `IntegrationsEnv.profile` остаётся исходный)
  - `main.ts`: `createApp` получает `withPersonalBranch(profile, …)`; бот (`botCodeOptions`) — исходный `profile`; `cli/worklog.ts` накладывает так же

- [ ] **Step 1: тесты** — `settingProblem` для обеих настроек (`{keys}`, `feature/{keys}` — ok; `{keys}-x`, `a b{keys}` — проблема; разделитель `_`, `-` ok, пустой/`a b` — проблема); `withPersonalBranch`: пустой префикс, только разделитель, без `branch` в профиле; `readIntegrations` отдаёт `branch` с исходным профилем; `PUT /api/integrations/branch-template` с `'{keys}'` пишет env и перезапускает, с `'x'` — 400, с `''` — очищает.
- [ ] **Step 2:** `node --test server/env-file.test.ts shared/profile.test.ts server/integrations.test.ts server/integration-routes.test.ts` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** те же тесты — PASS; затем вся пачка: `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`.
- [ ] **Step 5:** коммит «Личный шаблон ветки поверх профиля».

---

## Пачка 2 — окно и «Что нового»

### Task 6: страница «Настройки» с терминалом и редактором

**Files:**
- Create: `web/src/app/settings/settings-view.{ts,html,scss,spec.ts}` (`wl-settings-view`, классы `sv__*`)
- Modify: `web/src/app/core/tabs-layout.ts` (`FIXED_TABS` += `'settings'`), `web/src/app/core/tabs-store.ts` (`{ title: 'Настройки', icon: '⚙︎' }`), `web/src/app/pane/pane.html` (`@case ('settings')` по образцу `integrations`), `web/src/app/sidebar/sidebar.html` (кнопка «Настройки» перед «Интеграции»; у «Интеграции» title без «терминал и редактор»), `web/src/app/integrations/integrations-view.{html,ts,spec.ts}` (блок «Терминал и редактор» и `terminals`/`editors`/`choose` уходят)
- Test: `settings-view.spec.ts`, `tabs-layout.spec.ts`, `integrations-view.spec.ts`

**Interfaces:**
- Consumes: `IntegrationsStore` (`view()`, `set(setting, value): Promise<boolean>`)
- Produces: `wl-settings-view` с проецируемыми действиями панели, как у `wl-integrations-view`; блок «Терминал и редактор» без изменений поведения

- [ ] **Step 1: тесты** — `isTabId('settings')`; на «Настройках» есть селекты «Терминал» и «Редактор» и выбор зовёт `set`; на «Интеграциях» их нет.
- [ ] **Step 2:** `npm run test:web -- settings-view tabs-layout integrations-view` — FAIL.
- [ ] **Step 3:** реализовать (перенос разметки и методов; стили `iv__row`/`iv__select` переходят в `sv__*`).
- [ ] **Step 4:** те же тесты — PASS.
- [ ] **Step 5:** коммит «Страница «Настройки»: терминал и редактор».

### Task 7: блок «Ветки» на «Настройках»

**Files:**
- Create: `web/src/app/settings/branch-settings.{ts,html,scss,spec.ts}` (`wl-branch-settings`, классы `bs__*`)
- Modify: `shared/model.ts` (`branchFromTemplate`), `web/src/app/settings/settings-view.html`
- Test: `branch-settings.spec.ts`, `shared/model.test.ts`

**Interfaces:**
- Consumes: `IntegrationsView.branch`, `IntegrationsStore.set('branch-template' | 'branch-separator', value)`
- Produces: `branchFromTemplate(template: string, separator: string, keys: readonly string[]): string` в модели (пример в окне); блок показывается только при `view.branch !== null`

Поведение: поля «Шаблон» (placeholder — шаблон профиля `<prefix>{keys}`) и «Разделитель»; сохранение по Enter и уходу с поля, если значение изменилось; некорректное (`isBranchTemplate`/`isBranchSeparator` из задачи 5) подсвечивается `bs__input_invalid` и не отправляется; «Пример» — `branchFromTemplate` по ключам первого открытого направления с `templateBranch`, иначе по `ticketKeyExamples(profile)`; строка «Из профиля: `<prefix>{keys}`, «<separator>»» и «Сбросить» (оба значения в `''`), видна, когда задано хоть одно.

- [ ] **Step 1: тесты** — `branchFromTemplate('{keys}', '_', ['APP-1','WEB-2']) === 'APP-1_WEB-2'`; в компоненте: пример меняется при наборе; Enter отправляет; некорректный шаблон не отправляется; «Сбросить» отправляет два пустых; отказ `set` (false) возвращает в поле прежнее значение.
- [ ] **Step 2:** `node --test shared/model.test.ts` и `npm run test:web -- branch-settings` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** те же тесты — PASS.
- [ ] **Step 5:** коммит «Свой шаблон ветки на странице «Настройки»».

### Task 8: переименование и выбор ветки в строке ветки

**Files:**
- Modify: `web/src/app/direction/branch-line.{ts,html,scss,spec.ts}`, `web/src/app/core/worklog-store.ts` (`setDirectionBranch`), `web/src/app/core/api.ts` (PATCH с `branch`)
- Test: `branch-line.spec.ts`

**Interfaces:**
- Consumes: `PATCH /api/directions/:id { branch }` (задача 4), `BranchesState.candidates` (задача 3)
- Produces: `WorklogStore.setDirectionBranch(id: string, branch: string | null): Promise<void>`

Поведение: у основной строки кнопка «✎» (title «Переименовать ветку») → поле `bl__rename` с текущим именем, Enter сохраняет (пустое — `null`), Esc и уход с поля отменяют, некорректное имя (`isBranchName`) подсвечено и не отправляется. При `candidates[directionId]` — строка «Нашлось несколько веток:» и плашки `bl__pick` по образцу `as__branch-pick` окна поручения; нажатие — `setDirectionBranch(id, name)`.

- [ ] **Step 1: тесты** — переименование отправляет имя; пустое имя — сброс (`null`); Esc ничего не отправляет; плашки видны при кандидатах и нажатие отправляет имя; без кандидатов плашек нет.
- [ ] **Step 2:** `npm run test:web -- branch-line` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** те же тесты — PASS.
- [ ] **Step 5:** коммит «Строка ветки: переименование и выбор из найденных».

### Task 9: «Что нового» и демо

**Files:**
- Modify: `shared/whats-new.ts` (новый выпуск сверху, id `2026-12-14-4` или следующая свободная дата), `scripts/demo-data.ts` (направление со своей `branch`)
- Create: `web/public/whats-new/<id>/branch.png`

- [ ] **Step 1:** демо-направление со своей веткой (`branch` не по шаблону) — видно в строке ветки.
- [ ] **Step 2:** выпуск: заголовок «Ветка направления», подзаголовок «Находится сама, переименовывается, свой шаблон»; текст — Worklog ищет ветку в origin по ключам задач, если веток несколько — предлагает выбрать, ветку можно переименовать «✎», свой шаблон и разделитель — на новой странице «Настройки» (туда же переехали терминал и редактор); картинка из `npm run demo`: строка ветки с полем переименования или страница «Настройки», 2x, 1080 px, до 580 px высотой и 300 KB.
- [ ] **Step 3:** `node --test scripts/whats-new.test.ts` — PASS; вся пачка: `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`.
- [ ] **Step 4:** коммит «Что нового: ветка направления и настройки».
