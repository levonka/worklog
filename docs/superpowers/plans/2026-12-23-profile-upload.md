# Загрузка профиля компании в окне - план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** профиль компании загружается и заменяется файлом в «Настройках», его новые ссылки попадают в сайдбар рядом со своими.

**Architecture:** окно шлёт текст файла в `PUT /api/profile`; `server/profile-upload.ts` проверяет его, добавляет ссылки, правит `env`, пишет `profile.json`; маршрут перезапускает сервер. Состояние профиля - новая строка `profile` в `IntegrationsView`. Чистые функции - в модели.

**Tech Stack:** Node (`node --test`), Angular 22 (Vitest).

**Spec:** `docs/superpowers/specs/2026-12-23-profile-upload-design.md`

## Global Constraints

- Ничего о компании в коде, тестах, доках, картинке, коммитах: `TEST_PROFILE`, `example.com`.
- Сервер: стираемый синтаксис, `.ts` в импортах, без `as` (кроме `as const`). Angular: OnPush, `inject()`, сигналы, BEM `sv__…` / `iv__…`, токены `--wl-*`.
- Тесты не трогают настоящие профиль, `env`, `data/` и порт 4317. Новые названия тестов - на русском.
- В задачах 1-3 гонять только их тесты; весь набор, сборка и коммит - в задаче 4. Коммит в `main`, одна строка на русском, без трейлеров; не пушить.

## Review Focus

- Сбой посреди загрузки, потом повтор того же файла: ссылки добавлены все и по одному разу (Task 1).
- Первая установка: папки настроек ещё нет (Task 1).
- Прежний профиль на диске битый: новый загружается, `WORKLOG_JIRA` не тронута (Task 1).
- Выбран не тот файл (картинка, чужой JSON): понятная причина в окне, прежний профиль на месте, перезапуска нет (Tasks 1, 2).
- Тот же файл выбран второй раз подряд после ошибки: отправляется снова, поле очищено (Task 3).

---

### Task 1: ссылки, сводка и сохранение профиля

**Files:** `shared/model.ts` (рядом с `profileQuickLinks`), `shared/profile.test.ts`; создать `server/profile-upload.ts`, `server/profile-upload.test.ts`

**Interfaces - Produces:**
- `interface ProfileUpload { added: number; present: number; skipped: string[] }` (model)
- `newProfileLinks(profile: Profile, previous: Profile | null, gitlabUser: string | undefined): { groups: ProfileLinkGroup[]; skipped: string[] }` - сравнивает адреса до подстановки `{gitlabUser}`, дальше `profileQuickLinks`
- `profileSummary(profile: Profile): string` - `Jira, проектов: 2`; части без Jira или проектов пропускаются, без обеих - пустая строка
- `profileUploadText(result: ProfileUpload): string`
- `saveUploadedProfile(text: string, opts: ProfileUploadOptions): Promise<ProfileUpload>`, где `ProfileUploadOptions = { profilePath: string; envFile: string; gitlabUser?: string; importLinks: (groups: readonly ProfileLinkGroup[]) => Promise<{ added: number; present: number }> }`

- [ ] **Тесты модели:** `newProfileLinks` без прежнего - все группы; с прежним - только ссылки с новым адресом, пустых групп нет; ссылка с `{gitlabUser}`, бывшая в прежнем, не приходит и в `skipped`. `profileSummary(TEST_PROFILE) === 'Jira, проектов: 2'`. `profileUploadText`:
  - `{7, 3, []}` → `Добавлено ссылок: 7, уже были: 3`; `{7, 0, []}` → `Добавлено ссылок: 7`; `{0, 0, []}` → `Новых ссылок нет`
  - `{1, 0, ['Мои MR']}` → `Добавлено ссылок: 1. Пропущены без логина GitLab: Мои MR`
- [ ] **Тесты `saveUploadedProfile`** (настоящий `Store` во временной папке):
  - папки настроек нет: `profile.json` совпадает с текстом, в `env` есть `WORKLOG_JIRA=off`, `skipped` = `['Мои MR']`
  - своя ссылка пользователя цела; удалённая руками ссылка прежнего профиля не возвращается при замене; новая добавлена
  - `WORKLOG_PROFILE_SOURCE` стёрт
  - `WORKLOG_JIRA` не меняется, если: уже задана; Jira была в прежнем профиле; прежний профиль битый
  - `'не json'` и `{"version":1}` с неверным `jira` → `ProfileError` с текстом `Профиль из файла: …`; профиль, `env` и ссылки прежние
  - запись профиля падает (на месте `profilePath` - папка), после починки повтор: ссылки в сайдбаре все и без повторов
- [ ] Увидеть падение, реализовать. Порядок: `profileFromText(text, 'из файла')` → `loadProfile` прежнего → `importLinks` → `env` → `writeTextAtomic(profilePath)` последним. `WORKLOG_JIRA` читать через `settingIn(readEnvFile(envFile), 'WORKLOG_JIRA')`.
- [ ] `node --test shared/profile.test.ts server/profile-upload.test.ts` - зелёные.

### Task 2: маршрут, состояние профиля, doctor

**Files:** `shared/model.ts` (`IntegrationsView`), `server/integrations.ts`, `server/integration-routes.ts`, `server/api.ts`, `server/main.ts`, `cli/integration.ts`, `cli/commands.ts`, `server/doctor.ts` и их тесты

**Interfaces:**
- Consumes: `saveUploadedProfile`, `profileSummary`, `ProfileUpload`
- Produces: `IntegrationsView.profile: IntegrationLine` (`none` - `detail: 'не загружен'`; `on` - `profileSummary`; `error` - текст `loadProfile`); `IntegrationsEnv.profilePath: string` и `gitlabUser?: string`; `PUT /api/profile` `{ text }` → 202 `ProfileUpload`; третий параметр `createIntegrationRoutes(options, busy, importLinks)`, в `api.ts` - `groups => store.importQuickLinks(groups)`

- [ ] **Тесты маршрута:** годный профиль - 202, тело `{ added, present, skipped }`, один перезапуск, файл записан; негодный - 400 с причиной, перезапусков 0; `busy` - 409, файла нет; без поля `text` - 400.
- [ ] **Тесты `readIntegrations`:** нет файла - `none`; `TEST_PROFILE` - `on`, `Jira, проектов: 2`; `{` - `error`.
- [ ] **Тест doctor:** без источника - `status: 'ok'`, `detail` = `версия 1, источник не записан: новый профиль - файлом в «Настройках» окна`. Битый профиль и его отсутствие - прежние статусы, в `fix` добавить `или файлом в «Настройках» окна`. То же дополнение - в ошибку `profile update` без источника.
- [ ] Увидеть падение, реализовать: `notBusy()` до записи, `restart()` после ответа `saveUploadedProfile`, `ProfileError` → 400. `profilePath` и `gitlabUser` в `main.ts` и `cli/integration.ts` - из `PROFILE_PATH` и `GITLAB_USER`.
- [ ] `node --test server/integration-routes.test.ts server/integrations.test.ts server/doctor.test.ts cli/integration.test.ts cli/setup.test.ts` и `npm run typecheck` - зелёные.

### Task 3: окно

**Files:** `web/src/app/core/api.ts`, `integrations/integrations-store.ts`, `settings/settings-view.{ts,html,scss}`, `integrations/integrations-view.{ts,html,scss}`, `sidebar/sidebar.html` (подсказка «Настроек») и их спеки; в фальшивые `VIEW` трёх спек добавить `profile: { state: 'on', detail: 'Jira, проектов: 2' }`

**Interfaces:**
- Consumes: `PUT /api/profile`, `ProfileUpload`, `profileUploadText`, `IntegrationsView.profile`
- Produces: `ApiClient.uploadProfile(text: string): Observable<ProfileUpload>`; `IntegrationsStore.uploadProfile(file: File): Promise<boolean>` и `IntegrationsStore.profileUpload: Signal<ProfileUpload | null>` (живёт до следующей загрузки, перезапуск сервера его не стирает)

- [ ] **Тесты стора:** успех - тело `{ text }`, `restarting()` = true, после `load()` `profileUpload()` на месте; отказ 400 - `failure()` = текст сервера, `restarting()` = false, прежний `profileUpload` сброшен.
- [ ] **Тесты «Настроек»:** раздел «Профиль компании» первый; `none` - «Не загружен», «Выбрать файл…»; `on` - «Загружен · Jira, проектов: 2», «Заменить…» (при пустом `detail` - «Загружен»); `error` - причина и «Выбрать файл…»; выбор файла зовёт `uploadProfile`, после отказа поле пустое и тот же файл уходит снова; пока файл отправляется, кнопка недоступна; итог показан текстом `profileUploadText`.
- [ ] **Тесты «Интеграций»:** `jira: null` и `profile.state` `none` или `error` - «Jira появится после загрузки профиля компании», «Открыть настройки» зовёт `TabsStore.openTab('settings')`; `jira: null` и профиль `on` - строки нет.
- [ ] Увидеть падение, реализовать. Поле `<input type="file" accept=".json,application/json" aria-label="Файл профиля">` скрыто, его открывает кнопка `.sv__button`. Подсказка в сайдбаре: «Профиль компании, шаблон ветки, терминал и редактор».
- [ ] `cd web && npx ng test --watch=false` по четырём спекам (`settings-view`, `integrations-view`, `integrations-store`, `sidebar`) - зелёные.

### Task 4: доки, «Что нового», проверка, коммит

**Files:** `docs/specs/worklog.md` (§ про интеграции, не-цели, §7), `README.md`, `INSTALL.md` («Update the profile»), `CLAUDE.md` (строка про `server/profile-source.ts`), `shared/whats-new.ts`, `web/public/whats-new/2026-12-23/profile.png`

- [ ] Доки: загрузка файлом в «Настройках», правило ссылок, стёртый источник. INSTALL: файл из переписки ставится в окне, агент не нужен.
- [ ] «Что нового», выпуск `2026-12-23`: заголовок «Профиль компании - файлом», подзаголовок «Загрузите его в «Настройках», без команд», текст глазами пользователя (Jira, проекты, ветки и ссылки появятся сами; свои ссылки останутся), без git и источников.
- [ ] Живая проверка на `npm run demo` (4399): удалить `profile.json` из папки демо и перезапустить сервер демо → «Не загружен», строка на «Интеграциях» → загрузить профиль → перезапуск, «Загружен», итог, ссылки в сайдбаре, Jira «Не подключено» → битый файл → причина, профиль прежний. Светлая и тёмная темы. Снять картинку (1080 px, до 580 px, до 300 КБ).
- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` - зелёные.
- [ ] Коммит: `Профиль компании загружается файлом в «Настройках»`.
- [ ] Порт 4317: если там сервер клона - перезапустить по CLAUDE.md и попросить ⌘R; если открыта программа - не трогать и сказать об этом.
