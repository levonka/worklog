# MR из Jira у новых тикетов — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** опрос Jira один раз на тикет читает его remote links и добавляет MR ссылками в направление.

**Architecture:** клиент Jira становится объектом с двумя запросами (поиск статусов и remote links тикета); модель получает отметку тикета `linksCheckedAt` и чистые функции отбора; `Store.applyJiraLinks` пишет MR и отметки; опрос после статусов проверяет тикеты без отметки.

**Tech Stack:** Node (`node --test`), TypeScript erasable syntax, Angular не меняется.

**Spec:** `docs/superpowers/specs/2026-12-18-jira-mr-links-design.md`

## Global Constraints

- Ничего о компании в коде, тестах, доках и коммитах: только `TEST_PROFILE`, `example.com`, придуманные ключи.
- Тесты не ходят в настоящую Jira: фальшивый `JiraRequest`/клиент.
- Без `as`-приведений, `.ts`-расширения в импортах, `import type` для типов.
- Название ссылки - `MR !N`, описание - заголовок из Jira без префикса `Merge request - `.
- Коммиты - одна строка на русском, без трейлеров.

## Review Focus

- Тикет в двух открытых направлениях: MR добавляется в оба, отметка ставится обоим (Task 2).
- MR уже есть ссылкой с хвостом `/diffs` или `/`: второй раз не добавляется (Task 2).
- Remote link без `object.url`, с адресом коммита или ветки: пропускается, ответ не падает (Task 1).
- Одна проверка упала по сети, другая прошла: отметка только у прошедшей, здоровье опроса `ok` (Task 3).
- Направление закрыто или пример онбординга: его тикеты не проверяются и не помечаются (Task 2, 3).

---

### Task 1: клиент Jira читает MR тикета

**Files:**
- Modify: `server/jira.ts`, `server/jira.test.ts`, `server/jira-poller.ts` (тип), `server/jira-poller.test.ts` (обёртка фальшивок), `server/app.ts`, `server/main.ts`, `server/api.test.ts`

**Interfaces:**
- Produces:
  - `export interface JiraMergeRequest { url: string; title: string }` (в `shared/model.ts`, рядом с `Link`)
  - `export interface JiraClient { search(keys: readonly string[]): Promise<JiraIssue[]>; mergeRequests(key: string): Promise<JiraMergeRequest[]> }` в `server/jira.ts`; `JiraFetch` удаляется
  - `createJiraClient(config, readPassword, request?) : Promise<JiraClient | string>` (переименование `createJiraFetch`)
  - `remoteLinksUrl(base: string, key: string): string` → `<base>/rest/api/2/issue/<KEY>/remotelink`
  - `parseRemoteLinks(body: unknown): JiraMergeRequest[]`
  - `mergeRequests` на 404 отдаёт `[]`, остальное - как `search` (`parseAnswer`, `requestError`)

- [ ] **Step 1: тесты в `server/jira.test.ts`**
  - `remoteLinksUrl` строит адрес без двойного `/` при базе с хвостовым `/`.
  - `parseRemoteLinks`: из массива с коммитом (`…/-/commit/abc`), MR (`object: { url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'Merge request - APP-1 Поиск' }`), MR без префикса в заголовке, записью без `object.url` → только два MR (`{ url: …/12, title: 'APP-1 Поиск' }` и второй с заголовком как есть); не-массив → `JiraError('непонятный ответ')`.
  - `createJiraClient(...).mergeRequests('APP-1')`: запрос уходит на `remoteLinksUrl`, 404 → `[]`, 401 → `JiraError` kind `token`.
  - Существующие тесты `createJiraFetch` переписать на `createJiraClient(...).search`.
- [ ] **Step 2:** `npm test -- server/jira.test.ts` (или `node --test server/jira.test.ts`) - падает.
- [ ] **Step 3:** реализовать; в `jira-poller.ts`, `app.ts`, `main.ts`, `api.test.ts`, `jira-poller.test.ts` заменить `JiraFetch` на `JiraClient` (в тестах фальшивка `{ search: async () => […], mergeRequests: async () => [] }`).
- [ ] **Step 4:** `node --test server/jira.test.ts server/jira-poller.test.ts server/api.test.ts` и `npm run typecheck` - зелёные.

### Task 2: отметка тикета и запись MR в Store

**Files:**
- Modify: `shared/model.ts`, `shared/model.test.ts`, `server/store.ts`, `server/store.test.ts`

**Interfaces:**
- Consumes: `JiraMergeRequest`
- Produces:
  - `Ticket.linksCheckedAt?: string` (ISO); `isTicket` принимает его как необязательную строку
  - `ticketKeysWithoutLinks(directions: readonly Direction[]): string[]` в модели: ключи тикетов без `linksCheckedAt` в открытых направлениях (`ownDirections`, не `done`), без повторов
  - `sameMergeRequest(a: string, b: string): boolean` в модели: адреса равны до `/merge_requests/<N>` включительно (хвост `/diffs`, `/`, `?…` не важен); не-MR адреса сравниваются без хвостового `/`
  - `Store.applyJiraLinks(found: ReadonlyMap<string, readonly JiraMergeRequest[]>, at: string): Promise<number>` - для каждого тикета с ключом из `found` в открытом не-примерном направлении ставит `linksCheckedAt = at` (если ещё нет) и добавляет MR, которых нет среди ссылок (`sameMergeRequest`), как `{ title: 'MR !N', url, kind: 'mr', description: title }` (описание опускается, если заголовок пуст); возвращает число добавленных ссылок; ничего не изменилось - файл не пишется

- [ ] **Step 1: тесты**
  - модель: `ticketKeysWithoutLinks` пропускает помеченные, закрытые и пример; `sameMergeRequest('…/merge_requests/12', '…/merge_requests/12/diffs')` - да, `…/12` и `…/121` - нет, разные проекты - нет.
  - store: `applyJiraLinks` добавляет `MR !12` с описанием и отметку; повторный вызов ничего не добавляет; тикет в двух направлениях - MR в обоих; ссылка `…/12/diffs` уже есть - не дублируется; закрытое направление не трогается; пустой список MR - только отметка; старые данные без `linksCheckedAt` читаются.
- [ ] **Step 2:** `node --test shared/model.test.ts server/store.test.ts` - падают.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** те же тесты и `npm run typecheck` - зелёные.

### Task 3: опрос проверяет новые тикеты

**Files:**
- Modify: `server/jira-poller.ts`, `server/jira-poller.test.ts`

**Interfaces:**
- Consumes: `JiraClient.mergeRequests`, `ticketKeysWithoutLinks`, `Store.applyJiraLinks`

- [ ] **Step 1: тесты в `server/jira-poller.test.ts`**
  - после `refresh` у тикета без отметки появились MR-ссылка и `linksCheckedAt`; второй `refresh` не спрашивает `mergeRequests` этого ключа.
  - `mergeRequests` одного ключа бросает `JiraError('нет связи', 'network')`, другого отдаёт `[]`: здоровье `ok`, отметка только у второго, следующий `refresh` спрашивает первый снова.
  - `search` упал - `mergeRequests` не спрашивается.
  - одновременно не больше 4 запросов `mergeRequests` (10 ключей, счётчик одновременных).
- [ ] **Step 2:** `node --test server/jira-poller.test.ts` - падает.
- [ ] **Step 3:** после `applyJira` в `poll` прочитать store, взять `ticketKeysWithoutLinks`, опросить по 4 за раз (`Promise.allSettled` порциями), успешные - в `applyJiraLinks(found, at)`; ошибки отдельных тикетов глотаются (если `closed` - не писать).
- [ ] **Step 4:** `npm test` и `npm run typecheck` - зелёные.

### Task 4: доки, «Что нового», проверки, коммит

**Files:**
- Modify: `docs/specs/worklog.md` (раздел «Направление» про ссылки MR; модель `Ticket`), `README.md` («Что уходит с машины», строка Jira: «…и один раз на тикет - его ссылки, чтобы взять MR»), `shared/whats-new.ts` (релиз `2026-12-18`), `web/public/whats-new/2026-12-18/*.png`, при нужде `scripts/demo-data.ts`

- [ ] **Step 1:** правки доков; пункт «Что нового»: при добавлении задачи её MR из Jira появляются в направлении сами - удобно, когда заводишь сразу все свои задачи.
- [ ] **Step 2:** `npm run demo`, снять картинку направления с MR-ссылкой с описанием (2x, 1080 px, до 580 px, до 300 KB).
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` - зелёные.
- [ ] **Step 4:** перезапуск сервера на 4317 по CLAUDE.md, коммит `MR из Jira у новых тикетов направления`.
