# Интеграции, пачка 2: окно — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** страница «Интеграции» в окне: состояние каждой интеграции, шаги Jira с файлом сертификата, паролем и токеном, выбор терминала и редактора, кнопки, запускающие агента с готовым заданием; шаг «Подключи Jira» в «Первых шагах»; демо и «Что нового».

**Architecture:** сервер и API — пачка 1 (`docs/superpowers/plans/2026-12-02-integrations-1-server.md`, «Итог пачки 1»). Окно держит состояние в `IntegrationsStore` (грузится, когда страницу открыли; перечитывается после переподключения к серверу и когда заканчивается поручение агенту на интеграцию). Страница — новая постоянная вкладка `integrations`, открывается ссылкой внизу сайдбара. Запуск агента — существующий `WorklogStore.startAgent` с шаблоном `integration`.

**Tech Stack:** Angular 22 (zoneless, standalone, signals, OnPush), Vitest; Node для сервера и демо.

**Spec:** `docs/superpowers/specs/2026-12-02-integrations-design.md`

## Global Constraints

- CLAUDE.md клона: standalone, OnPush, `inject()` выше зависимых полей, сигналы, префикс `wl`; BEM `wl-<name>` + сокращение (`integrations-view` → `iv__…`, `jira-connect` → `jc__…`), модификаторы `_mod`, плоский SCSS, цвета и размеры из `--wl-*`; вид — нативный macOS (строки как в «Системных настройках»), светлая и тёмная темы.
- Без всплывающих окон браузера (`alert`, `confirm`, Popover API, `<dialog>`); подтверждения — текстом в строке.
- Секрет из поля уходит только в `PUT /api/integrations/jira/secret`; после ответа поле очищается; в сигналах, логах и текстах ошибок значения нет.
- Ничего о компании: в тестах и демо — `TEST_PROFILE`, `example.com`, выдуманные пути.
- Тексты по-русски; без `as` (кроме `as const`).
- Тесты пишутся с задачей; весь набор (`npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`) — один раз в конце пачки.

## Review Focus

- Сервер перезапускается после смены настройки: страница показывает «Worklog перезапускается…», не ошибку, и после переподключения сама перечитывает состояние. Тест — задача 2.
- Сохранение секрета не удалось (500, 409): поле не очищается, текст ошибки в строке, значения в тексте нет. Тест — задача 5.
- Профиль без Jira: строки Jira нет, шага «Подключи Jira» нет, «Первые шаги» считают как раньше. Тест — задачи 4 и 6.
- Агент для интеграции уже работает: кнопка показывает «агент подключает…» и не запускает второго. Тест — задача 4.
- Выбор в списке терминала или редактора того же значения, что сейчас: запрос не уходит. Тест — задача 4.

---

### Task 1: Демо и поиск программ без машины

**Files:**
- Modify: `server/env-file.ts` (`SETTINGS` + `WORKLOG_BIN_PATH`), `server/integrations.ts` (`findBin`), `scripts/demo.sh`, `cli/integration.ts` (подписи терминалов)
- Test: `server/integrations.test.ts`, `cli/integration.test.ts`

**Interfaces — Produces:**
```ts
// server/integrations.ts
/** WORKLOG_BIN_PATH (folders through `:`) — look only there, no login shell: the demo and tests */
export function binFinder(searchPath: string | undefined): (name: string) => Promise<string | null>
export const findBin = binFinder(process.env.WORKLOG_BIN_PATH)   // через setting() не идёт: findBin нужен и до чтения env-файла
```
- [ ] **Step 1: Тест** `binFinder('<tmp>/a:<tmp>/b')`: находит исполняемый `b/code`, не находит неисполняемый файл и отсутствующий; `binFinder(undefined)` — прежний путь через `zsh -lc` (не тестируется).
- [ ] **Step 2: Реализация**; `WORKLOG_BIN_PATH` в `SETTINGS`; `server/main.ts` и `cli/integration.ts` берут `findBin`. CLI-тест `integration list` получает `WORKLOG_BIN_PATH` на пустую папку и проверяет `secondAgent: null`, `editor.installed: []`.
- [ ] **Step 3: Демо.** `scripts/demo.sh`: папка `$dir/bin` с исполняемыми заглушками `code` и `codex` (`#!/bin/sh` + `exit 0`), `WORKLOG_BIN_PATH=$dir/bin`, `WORKLOG_JIRA_KEYCHAIN=worklog-demo-p12`, `WORKLOG_JIRA_TOKEN_KEYCHAIN=worklog-demo-token` (их нет в связке ключей: демо не видит настоящих секретов).
- [ ] **Step 4: CLI.** `formatIntegrations` подписывает терминалы `Warp`, `iTerm2`, `Терминал` (свои подписи вместо `TERMINAL_OPEN_LABELS`).
- [ ] **Step 5: Commit** `git commit -m "Интеграции: поиск программ для демо и тестов"`

### Task 2: API и хранилище окна

**Files:**
- Modify: `web/src/app/core/api.ts`, `web/src/app/core/live-updates.ts`
- Create: `web/src/app/integrations/integrations-store.ts`, `web/src/app/integrations/integrations-store.spec.ts`

**Interfaces — Produces:**
```ts
// api.ts
integrations(): Observable<IntegrationsView>                                   // GET /api/integrations
setIntegration(setting: 'terminal' | 'editor' | 'jira' | 'second-agent', value: string): Observable<{ restarting: true }>
saveJiraCert(p12Base64: string): Observable<IntegrationsView['jira']>          // PUT /api/integrations/jira/cert
saveJiraSecret(kind: 'cert-password' | 'token', value: string): Observable<IntegrationsView['jira']>
// IntegrationsStore (providedIn root)
readonly view: Signal<IntegrationsView | null>
readonly loading: Signal<boolean>
readonly restarting: Signal<boolean>            // после 202, до первого успешного load()
readonly failure: Signal<string | null>         // messageOf(error), без значений секретов
readonly running: Signal<ReadonlySet<IntegrationTask>>   // из worklog.activeRuns(): run.integration без finishedAt
load(): Promise<void>                           // ставит watched; без ошибки при 503 — failure «Интеграции недоступны»
reloadIfWatched(): void                          // зовёт LiveUpdates на open
set(setting, value): Promise<void>               // 202 → restarting = true
saveCert(file: File): Promise<boolean>           // base64 из file.arrayBuffer(); ответ кладёт в view.jira
saveSecret(kind, value): Promise<boolean>        // true — сохранено
start(task: IntegrationTask): Promise<void>      // worklog.startAgent({ template: 'integration', integration: task, include: [], extra: '', branch: baseBranch(profile) }); уже в running — ничего
```
`IntegrationSetting` и `SecretKind` для окна — в `shared/model.ts` (`INTEGRATION_SETTINGS`, `SECRET_KINDS` переезжают из сервера в модель, сервер импортирует их оттуда).

- [ ] **Step 1: Тесты** (`HttpTestingController`, как `update-store.spec.ts`):
  - `load` → `GET /api/integrations`, `view` заполнен; 503 → `failure` «Интеграции недоступны», `view` `null`.
  - `set('editor', 'none')` → `PUT /api/integrations/editor` `{value:'none'}`, после 202 `restarting()` `true`; следующий успешный `load` снимает его.
  - `saveSecret('token', 'tok-123')` при 500 `{error:'Связка ключей не приняла значение (worklog-jira-token)'}` → `false`, `failure` равен этому тексту и не содержит `tok-123`; при 200 → `true`, `view().jira` заменён ответом.
  - `saveCert(new File(['cert'], 'a.p12'))` → тело `{ p12: 'Y2VydA==' }`.
  - `start('transcribe-connect')` → `POST /api/agent/runs` c `template: 'integration'`, `integration: 'transcribe-connect'`; при задаче в `running` запрос не уходит.
  - когда run с `integration` получает `finishedAt` (смена `state`), `load` вызывается снова.
- [ ] **Step 2: Реализация.** `LiveUpdates`: в обработчике `open` — `this.integrations.reloadIfWatched()`. Перечитывание по концу поручения — `effect` в хранилище по числу активных run с `integration`.
- [ ] **Step 3: Commit** `git commit -m "Интеграции: хранилище окна"`

### Task 3: Вкладка и ссылка в сайдбаре

**Files:**
- Modify: `web/src/app/core/tabs-layout.ts` (`FIXED_TABS` + `'integrations'`), `web/src/app/core/tabs-store.ts` (`view`: `{ title: 'Интеграции', icon: '🧩︎' }`), `web/src/app/pane/pane.ts`, `web/src/app/pane/pane.html` (`@defer` как у «Коллег»), `web/src/app/sidebar/sidebar.html` (в `sb__foot` — ссылка «Интеграции» перед «Проверить обновления»)
- Test: `web/src/app/sidebar/sidebar.spec.ts`, `web/src/app/core/tabs-layout.spec.ts`

- [ ] **Step 1: Тесты:** клик по «Интеграции» открывает вкладку `integrations`; `isTabId('integrations')` → `true`; сохранённая раскладка с вкладкой читается.
- [ ] **Step 2: Реализация**; вкладка в `NAV_TABS` не входит (страница нужна изредка).
- [ ] **Step 3: Commit** `git commit -m "Интеграции: вкладка и ссылка в сайдбаре"`

### Task 4: Страница: расшифровка, второй агент, терминал, редактор

**Files:**
- Create: `web/src/app/integrations/integrations-view.{ts,html,scss,spec.ts}` (`wl-integrations-view`, `iv__…`)

Вид (строки в группах, как в «Системных настройках»):
```
Интеграции                                [Проверить]   ⋯pane actions
──────────────────────────────────────────────────────
Jira                    (задача 5)
──────────────────────────────────────────────────────
Расшифровка созвонов                   ● Подключена
Видеозапись созвона → текст на этой машине   [Удалить]
──────────────────────────────────────────────────────
Второй агент · Codex                   ○ Не подключён
Поручения и дейлик из его сессий           [Подключить]
──────────────────────────────────────────────────────
Терминал    [ Warp ▾ ]     куда открываются поручения агенту
Редактор    [ Нет  ▾ ]     открытие файлов из заметок
```
Точка состояния: зелёная — `on`, серая — `none`/`off`, красная — `error` (`--wl-*` токены статусов). При `error` — `detail` и `fix` под строкой и кнопка «Починить» (задача `*-fix`). Кнопки по состоянию:
- расшифровка: `none` — «Подключить» (`transcribe-connect`), `on` — «Удалить» (`transcribe-remove`) с подтверждением в строке «Удалить программы и модель? [Удалить] [Отмена]»;
- второй агент (строки нет, если `secondAgent === null`): `none` — «Подключить» (`second-agent-connect`), `on` — «Отключить» (`set('second-agent', 'off')`), `error` — «Починить»;
- задача в `running` — вместо кнопки «Агент работает в терминале…».
Подписи под кнопками агента: «Откроется агент в терминале с готовым заданием; он спросит разрешение перед установкой».
Терминал и редактор — `<select>` из `installed` (+ «Нет» у редактора; текущее значение, если его нет в `installed`, тоже в списке с пометкой «не найден»). Смена → `set(...)`; то же значение — без запроса.
Шапка: «Проверить» → `load()`; при `restarting()` — полоса «Worklog перезапускается с новыми настройками…» вместо строк; `failure()` — строка ошибки под шапкой; до первого ответа — «Проверяю…».

- [ ] **Step 1: Тесты** (`view` подставляется через хранилище с моком `ApiClient`): строки по состояниям; профиль без Jira (`jira: null`) — блока Jira нет; `secondAgent: null` — строки нет; кнопка «Подключить» у расшифровки вызывает `start('transcribe-connect')`; при `running` с этой задачей — текст «Агент работает…» и кнопки нет; выбор того же терминала — запроса нет, другого — `PUT`; «Удалить» сначала показывает подтверждение.
- [ ] **Step 2: Реализация.**
- [ ] **Step 3: Commit** `git commit -m "Интеграции: страница"`

### Task 5: Jira на странице

**Files:**
- Create: `web/src/app/integrations/jira-connect.{ts,html,scss,spec.ts}` (`wl-jira-connect`, `jc__…`, вход `jira: NonNullable<IntegrationsView['jira']>`)

Состояния:
- `none`: «Подключить» раскрывает шаги (раскрыты сразу, если хоть один шаг уже `done`):
  1. **Сертификат** (нет при `skip`): `<input type="file" accept=".p12,.pfx">` → `saveCert`; `done` — «✓ Сертификат сохранён» + «Заменить»; `legacy` — «Сертификат старого формата» + «Перепаковать через агента» (`jira-repack`).
  2. **Пароль сертификата** (нет при `skip`): `<input type="password" autocomplete="off">` + «Сохранить» (Enter тоже) → `saveSecret('cert-password', …)`; `done` — «✓ Пароль в связке ключей» + «Заменить».
  3. **Токен**: ссылка «Открыть страницу токенов» (`tokenPageUrl`, `target="_blank" rel="noopener"`), подсказка «Create → имя worklog → Create → Copy», поле `type="password"` + «Сохранить» → `saveSecret('token', …)`; `done` — «✓ Токен в связке ключей» + «Заменить».
  4. «Включить Jira» — активна, когда все шаги `done`/`skip` → `set('jira', 'on')`.
- `off`: «Отключена; сертификат и токен сохранены» + «Включить».
- `on`: `detail` («отвечает, пользователь …») + «Отключить» (`set('jira', 'off')`) + «Заменить токен» (раскрывает шаг 3).
- `error`: `detail`, `fix`, шаги (чтобы заменить токен или пароль) и «Починить через агента» (`jira-fix`).
Поле секрета очищается только после `true` от `saveSecret`.

- [ ] **Step 1: Тесты:** шаги по `steps` (`skip` скрывает шаги сертификата); Enter в поле токена вызывает `saveSecret('token', значение)` и очищает поле при успехе, не очищает при отказе; «Включить Jira» неактивна при `token: 'todo'`; `legacy` показывает «Перепаковать через агента» → `start('jira-repack')`; ссылка на страницу токенов — `tokenPageUrl` с `rel="noopener"`.
- [ ] **Step 2: Реализация**; `wl-integrations-view` вставляет `wl-jira-connect` первой группой при `view.jira !== null`.
- [ ] **Step 3: Commit** `git commit -m "Интеграции: подключение Jira в окне"`

### Task 6: «Подключи Jira» в «Первых шагах»

**Files:**
- Modify: `web/src/app/onboarding/first-steps.{ts,html}`
- Test: `web/src/app/onboarding/first-steps.spec.ts`

- [ ] **Step 1: Тесты:** профиль с Jira и `JiraHealthStore.health().state === 'off'` → пятый пункт «Подключите Jira» (необязательный) с кнопкой «Открыть «Интеграции»», которая открывает вкладку `integrations`; `state !== 'off'` → пункт отмечен; профиль без Jira → пунктов четыре; все четыре прежних шага сделаны, Jira нет → блок скрывается как раньше (`stepsDone` не ждёт Jira).
- [ ] **Step 2: Реализация.** Пункт только в окне (`FIRST_STEPS` модели не меняется); входит в счётчик «N из M», но не в условие `allDone`: необязательный, как вкладки Chrome.
- [ ] **Step 3: Commit** `git commit -m "Первые шаги: подключить Jira"`

### Task 7: «Что нового», демо-картинка, спека

**Files:**
- Modify: `shared/whats-new.ts` (новый релиз `2026-12-02-2` сверху), `docs/specs/worklog.md` (раздел про окно: страница «Интеграции»)
- Create: `web/public/whats-new/2026-12-02-2/integrations.png`

- [ ] **Step 1:** пункт «Интеграции»: subtitle «Подключайте нужное, когда понадобится»; текст — Jira, расшифровка, второй агент, терминал и редактор на одной странице; секреты Jira вводятся прямо в окне; «Подключить» открывает агента с готовым заданием; icon `🧩`, tint `purple`.
- [ ] **Step 2: Картинка:** `npm run demo`, вкладка «Интеграции» (Jira не подключена, шаги раскрыты), снимок окна 2x, 1080 px шириной, до 580 px высотой и 300 KB (`scripts/whats-new.test.ts` проверит).
- [ ] **Step 3: Commit** `git commit -m "Что нового: интеграции"`

### Конец пачки

- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — все зелёные.
- [ ] Ручная проверка в демо (браузер): открыть страницу, шаги Jira, сменить редактор (перезапуск и переподключение), кнопка агента (в демо нет папки проекта — понятная ошибка). Секреты в демо не вводить: запись в связку ключей проверена тестами и на одноразовой связке ключей.
- [ ] Финальное ревью обеих пачек; пуш — только по просьбе пользователя.

## Итог пачки 2

Сделано: `fd56a00`..`054aa3d` и правки ревью; проверки — `npm test` 755/755, typecheck, `test:web` 537/537, сборка; в демо — страница в светлой и тёмной теме, шаги Jira, смена редактора с перезапуском и переподключением, кнопка агента без папки проекта.

Решения по ходу:
- Файл env демо — в его временной папке (страница пишет туда настройки); `WORKLOG_BIN_PATH` читается только из окружения, как `WORKLOG_BIN_DIR`.
- Ссылка «Интеграции» внизу сайдбара — после «Проверить обновления».
- Пункт «Подключите Jira» в «Первых шагах» появляется, когда известно состояние Jira (после первого ответа `/api/jira`); необязательный и не входит в «всё сделано».
- Пока сервер перезапускается по новой настройке, полоса сверху спокойно пишет «Worklog перезапускается с новыми настройками…» вместо «Нет связи».
- Кнопка агента считается занятой с нажатия, до ответа сервера: второй агент на ту же задачу не запускается.
- Поля пароля и токена — текстовые с точками вместо букв: Chrome не предлагает сохранить их в менеджер паролей; набранный и не сохранённый секрет держит перезагрузку окна.
- Токен сохраняется без пробелов по краям, пароль — как набран.
- Новый секрет или сертификат при включённой Jira: окно ждёт перезапуска сервера.
- Отказ сервера возвращает список терминала или редактора к сохранённому значению.

Отложенные мелочи ревью:
- Ошибка запуска агента видна дважды: в общей полосе и на странице.
- Демо после смены настройки: перезапущенный сервер отвязан от Ctrl+C, лог пишется в `logs/server.log` клона, `WORKLOG_JIRA=off` из окружения сильнее файла.
- `STATE_LABELS` не переиспользован в блоке Jira; имя класса `IntegrationsView` совпадает с типом модели; двойная пустая строка в `server/integrations.ts`; стандартный вид поля выбора файла.
