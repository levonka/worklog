# Интеграции через агента — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** у каждой интеграции, кроме терминала и редактора, — кнопка агента в любом состоянии.

**Architecture:** четыре новые задачи интеграции в модели и их разделы в `INSTALL.md`; общий компонент `wl-agent-action` для Толка, Rocket.Chat и Jenkins; правки разметки Jira, расшифровки и второго агента.

**Tech Stack:** Node (`node --test`), Angular 22 (Vitest).

**Spec:** `docs/superpowers/specs/2026-12-14-integrations-via-agent-design.md`

## Global Constraints

- Правила `CLAUDE.md` клона; агент не вводит секреты; тексты по-русски, тире в новых строках интерфейса — как в соседних строках.
- `integrationOf` в модели берёт префикс до последнего `-`: новые задачи обязаны называться `<интеграция>-connect`.

## Review Focus

1. Во время запуска `jira-repack` не видно ни «Перепаковать», ни «Через агента» — одна строка «Агент работает…» (задача 2).
2. Jenkins без хостов в профиле — блока нет, кнопки нет (уже так: блок под `@if`).
3. `agentPrompt` для новых задач содержит фразу и правило `--failed` (задача 1).
4. Старые запуски с прежними задачами читаются (задача 1: список только растёт).
5. Сервер принимает новые задачи в `POST /api/agent/runs` (задача 1).

---

### Task 1: задачи и инструкции агента

**Files:** `shared/model.ts` (`INTEGRATION_TASKS`, `INTEGRATION_TASK_PHRASES`), `INSTALL.md`, `skills/worklog-setup/SKILL.md` (фразы в description), тесты `shared/model.test.ts`, `server/api.test.ts`.

**Produces:** задачи `'jira-connect' | 'talk-connect' | 'chat-connect' | 'jenkins-connect'`.

- [ ] Тест: `agentPrompt` для `talk-connect` содержит `Фраза: «подключи толк в worklog»` и `--failed`; `POST /api/agent/runs` с `integration: 'jenkins-connect'` → 201. Убедиться, что падает.
- [ ] Добавить задачи и фразы; в `INSTALL.md` — разделы «подключи jira / толк / rocket.chat / jenkins в worklog» (что агент делает сам, что делает человек на странице, проверка `integration list`, неудача — `--failed`); фразы — в description навыка.
- [ ] `npm test`, `npm run typecheck` — зелёные. Коммит «Задачи агента для Jira, Толка, Rocket.Chat и Jenkins».

### Task 2: кнопки на странице

**Files:** создать `web/src/app/integrations/agent-action.{ts,html,scss,spec.ts}`; изменить `integrations-view.html|ts`, `jira-connect.html|ts`, их спеки.

**Interfaces:** `AgentAction` (`wl-agent-action`), `task = input.required<IntegrationTask>()`, `hint = input('')`; использует `IntegrationsStore.running|failures|start|reset`.

- [ ] Тесты:
  - `agent-action.spec.ts`: «Через агента» вызывает `start(task)`; при идущем запуске — «Агент работает в терминале…» и «Сбросить» → `reset([task])`, кнопки «Через агента» нет; причина задачи → «Не получилось: …».
  - `integrations-view.spec.ts`: у Толка и Rocket.Chat есть «Через агента» (`talk-connect`, `chat-connect`); у Jenkins с хостом — `jenkins-connect`; расшифровка `on` — «Проверить через агента» → `transcribe-fix`; второй агент `on` — «Проверить через агента» → `second-agent-fix`.
  - `jira-connect.spec.ts`: `none` и `on` — «Через агента» → `jira-connect`; `error` — её нет, есть «Починить через агента»; при идущем `jira-repack` нет ни «Перепаковать через агента», ни «Через агента», «Агент работает…» один раз, «Сбросить» → `reset` всех задач Jira.
- [ ] Убедиться, что падают; реализовать; `npm run test:web`, `npm run build` — зелёные. Коммит «Интеграции: агент у каждой интеграции в любой момент».

### Task 3: «Что нового» и проверка

- [ ] Выпуск `2026-12-14-2`: «Интеграции — через агента», картинка из демо (блок Толка с кнопкой). Все четыре проверки. Живая проверка на демо. Коммит; `npm run build`, перезапуск сервера на 4317.
