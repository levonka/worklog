# Подзадачи тикетов из Jira — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** страница направления показывает подзадачи тикетов со статусами, решённые свёрнуты.

**Architecture:** поиск статусов просит ещё `subtasks`; подзадачи хранятся в `TicketJira.subtasks`; новый компонент `wl-subtasks` под строкой тикетов.

**Tech Stack:** Node (`node --test`), Angular 22 (Vitest через `ng test`).

**Spec:** `docs/superpowers/specs/2026-12-18-jira-subtasks-design.md`

## Global Constraints

- Ничего о компании в коде, тестах, доках, коммитах: `TEST_PROFILE`, `example.com`, придуманные ключи и типы (`Bug`, `Build`).
- Без `as`-приведений; Angular: standalone, OnPush, `inject()`, сигналы, префикс `wl`; BEM `wl-subtasks` / `st__…`, цвета из `--wl-*`.
- Тексты: «подзадачи», «ещё N решённых ▸», «свернуть».
- Коммит - одна строка на русском, без трейлеров.

## Review Focus

- Старый файл без `subtasks` читается, после опроса заполняется (Task 1).
- Подзадача без статуса или ключа в ответе Jira пропускается, ответ не падает (Task 1).
- У тикета только решённые подзадачи: видна лишь строка «ещё N решённых ▸» (Task 2).
- Склонение: 1 решённая, 2 решённые, 5 решённых (Task 2).
- Подзадачи сменились без смены статуса тикета: тикет обновлён, события в ленте нет (Task 1).

---

### Task 1: подзадачи в модели, клиенте и Store

**Files:** `shared/model.ts`, `server/store.ts`, `server/jira.ts`, `server/jira.test.ts`, `server/store.test.ts`

**Interfaces:**
- Produces:
  - `export interface TicketSubtask { key: string; summary: string; type: string; status: string; done: boolean }` (model)
  - `TicketJira.subtasks?: TicketSubtask[]` (нет у старых данных)
  - `JiraIssue.subtasks: TicketSubtask[]` (`server/store.ts`)
  - `searchUrl` просит `status,subtasks[,<segmentField>]`; `parseSearch` читает `fields.subtasks` (`done` - `status.statusCategory.key === 'done'`, `summary`/`type` - пустая строка, если нет)
  - `applyJira` пишет `subtasks` в `ticket.jira`; `jiraChanged` учитывает подзадачи (сравнение по JSON); `isTicketJira` принимает необязательный массив подзадач

- [ ] Тесты: `searchUrl` с полями `status,subtasks,<field>`; `parseSearch` читает подзадачи, пропускает без ключа/статуса, без `subtasks` - `[]`; store: смена только подзадач даёт `applyJira` = 1 без события; старый тикет с `jira` без `subtasks` читается.
- [ ] Увидеть падение, реализовать, `node --test server/jira.test.ts server/store.test.ts`, `npm run typecheck` - зелёные. Существующие фальшивые `JiraIssue` в тестах дополнить `subtasks: []`.

### Task 2: компонент `wl-subtasks`

**Files:** создать `web/src/app/direction/subtasks.{ts,html,scss}`; `web/src/app/direction/direction-view.{html,scss}`, `web/src/app/direction/direction-view.spec.ts`

**Interfaces:**
- Consumes: `TicketSubtask`, `ticketFromKey(key, profile).url`, `wl-jira-status`
- Produces: `Subtasks` (`wl-subtasks`), `input.required<Ticket>()`; в `direction-view.html` после `.dv__tickets` блок `@for` по тикетам с непустыми `jira.subtasks`

- [ ] Тесты в `direction-view.spec.ts`: тикет с двумя открытыми и тремя решёнными подзадачами - видны строки открытых (ключ, название, тип, статус) и кнопка «ещё 3 решённых ▸»; клик - видны все пять и «свернуть»; ссылка ключа - `https://jira.example.com/browse/<KEY>` с `target="_blank"`; тикет только с одной решённой - только «ещё 1 решённая ▸»; без подзадач - блока нет; склонение 1/2/5.
- [ ] Увидеть падение, реализовать (раскрытие - `signal(false)` внутри компонента), `npx ng test --watch=false --include src/app/direction/direction-view.spec.ts` - зелёный.

### Task 3: доки, демо, «Что нового», проверки, коммит

**Files:** `docs/specs/worklog.md`, `CLAUDE.md` (строка про `server/jira.ts`), `scripts/demo-data.ts` (подзадачи у тикета демо-направления), `shared/whats-new.ts` (релиз `2026-12-18-2`), `web/public/whats-new/2026-12-18-2/subtasks.png`

- [ ] Доки; демо-данные: в демо Jira выключена, поэтому подзадачи пишутся прямо в файл направления после CLI (как делает demo-data для других полей) или через `Store.applyJira`.
- [ ] Картинка из `npm run demo` (2x, 1080 px, до 580 px, до 300 KB).
- [ ] `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` - зелёные; ревью; коммит `Подзадачи тикетов из Jira на странице направления`; перезапуск сервера 4317.
