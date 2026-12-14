# Итог запуска агента: почему не получилось — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** запуск агента хранит причину неудачи, закрывается сам после выхода агента, а страница «Интеграции» показывает причину и даёт сбросить зависший запуск.

**Architecture:** причина — необязательное поле `AgentRun.failure`; её пишут `agent done --failed`, сторож `agent exit` в команде запуска и сброс из окна. Окно берёт причину последнего законченного запуска каждой задачи интеграции чистой функцией модели.

**Tech Stack:** Node (`node --test`), CLI `cli/commands.ts`, Angular 22 (Vitest).

**Spec:** `docs/superpowers/specs/2026-12-14-integration-run-failure-design.md`

## Global Constraints

- Правила `CLAUDE.md` клона: ничего о компании, без `as`, тест сначала, коммиты — одна строка по-русски без трейлеров.
- Тексты причин — строчные фразы для «Не получилось: …», тире только `-`.
- Сторож работает в zsh, bash и fish: без `$?`, только `&&` / `||`.
- Тесты не вызывают настоящий `~/.local/bin/worklog`.

## Review Focus

1. Агент сам сделал `agent done`, потом вышел — сторож ничего не меняет, `failure` не появляется (тест в задаче 1).
2. Старые запуски без `failure` читаются; запуск с `failure` проходит проверку `isRun` (задача 1).
3. Повтор той же задачи: пока идёт новый запуск, строки нет; новый успешный запуск убирает старую причину (задачи 1 и 3).
4. «Сбросить» у расшифровки закрывает все идущие запуски её трёх задач (задача 3).
5. `--failed ""` или из пробелов — ошибка, а не пустая причина (задача 1).

---

### Task 1: причина в модели, хранилище и CLI

**Files:**
- Modify: `shared/model.ts` (`AgentRun`, `WORKLOG_CLI`, `agentPrompt`), `server/store.ts` (`finishRun`, `isRun`), `cli/commands.ts` (`agent done`, `agent exit`), `README.md` (команды)
- Test: `shared/model.test.ts`, `server/agent-launch.test.ts`, `cli/cli.test.ts`

**Interfaces:**
- Produces:
  - `AgentRun.failure?: string`
  - `export const WORKLOG_CLI = '~/.local/bin/worklog'` (сделать экспортом)
  - `export const RUN_RESET_FAILURE = 'запуск сброшен вручную, результат неизвестен - посмотрите вывод в терминале'`
  - `export function runExitFailure(code: number): string` — `0` → `'агент завершился, не сообщив результат'`, иначе `'агент завершился с ошибкой - подробности в терминале'`
  - `export function integrationFailures(runs: readonly AgentRun[]): ReadonlyMap<IntegrationTask, string>` — по каждой задаче берётся последний по `startedAt` **законченный** запуск; в карту попадает, если у него есть `failure`
  - `Store.finishRun(id: string, now?: Date, failure?: string): Promise<AgentRun>` — уже законченный не меняется
  - CLI: `agent done <id> [--failed <причина>]`, `agent exit <id> <код>`

- [ ] **Step 1: тесты**
  - `shared/model.test.ts`: `integrationFailures` — для `jira-repack` два законченных запуска (ранний с причиной, поздний без) → карта пуста; поздний с причиной `'нет OpenSSL 3'` → `get('jira-repack') === 'нет OpenSSL 3'`; незаконченный запуск с причиной не учитывается; запуски без `integration` не учитываются. `runExitFailure(0)` и `runExitFailure(130)` — тексты выше.
  - тот же файл, тест `agentPrompt for an integration…`: в запросе есть `agent done r1 --failed`.
  - `server/agent-launch.test.ts`, к `finishRun marks once`: `finishRun(id, now, 'нет пароля')` пишет `failure`; второй `finishRun(id, later, 'другое')` не меняет ни `finishedAt`, ни `failure`.
  - `cli/cli.test.ts`, новый тест `agent done --failed и agent exit`:
    - `agent done <id> --failed "нет OpenSSL 3"` → код 0, `state` содержит `failure: 'нет OpenSSL 3'`; `--failed "  "` → код 1;
    - `agent exit <id> 1` у идущего запуска → `failure === runExitFailure(1)`; `agent exit <id> 0` → `runExitFailure(0)`;
    - `agent exit` у уже законченного без причины → код 0, `failure` нет, вывод пустой;
    - `agent exit nope 0` → код 1.
- [ ] **Step 2: прогнать** `npm test` — новые тесты падают.
- [ ] **Step 3: реализация**
  - поле и `isOptionalString(v.failure)` в `isRun`;
  - `finishRun` пишет `failure` только вместе с `finishedAt`;
  - `agent done`: причина обрезается, пустая — ошибка `Причина пуста`; вывод `Отметка снята: <title>` или `Отметка снята, не получилось: <title>`;
  - `agent exit`: код — целое число; законченный — тихо 0;
  - в `agentPrompt` для `setup` правило перед «Когда работа закончена…»: ``Если сделать не получилось, выполни `${WORKLOG_CLI} agent done ${runId} --failed "<что случилось и что сделать, одной строкой>"` и не выполняй обычный `agent done`.``;
  - README: обе команды рядом с `agent done <id>`, `COMMANDS` в `cli/commands.ts`.
- [ ] **Step 4:** `npm test` и `npm run typecheck` — зелёные.
- [ ] **Step 5: коммит** `git commit -m "Запуск агента помнит, почему не получилось"`

### Task 2: сторож в команде запуска

**Files:**
- Modify: `server/agent-launch.ts` (`AgentConfig`, `agentCommand`), `server/main.ts:89`
- Test: `server/agent-launch.test.ts`

**Interfaces:**
- Consumes: `WORKLOG_CLI`, CLI `agent exit <id> <код>` (задача 1)
- Produces: `AgentConfig.cliCommand: string` — слово для shell как есть (в `main.ts` — `WORKLOG_CLI`, без кавычек, чтобы `~` раскрылась; тесты — путь к своему рекордеру)

- [ ] **Step 1: тесты**
  - ожидаемые строки в `tabConfig runs claude…` и `terminal command keeps a code root…` дополнить хвостом `` && <cli> agent exit <id> 0 || <cli> agent exit <id> 1``;
  - `setup()` теста кладёт в `cliCommand` рекордер-скрипт, который пишет свои аргументы в файл;
  - `the tab command hands the prompt over unchanged`: фальшивый claude выходит с 0 → рекордер получил `agent exit r1 0`; новый тест: фальшивый claude `exit 3` → рекордер получил `agent exit r1 1`.
- [ ] **Step 2:** `npm test` — падают.
- [ ] **Step 3:** `agentCommand` возвращает `<как сейчас> && ${cli} agent exit ${run.id} 0 || ${cli} agent exit ${run.id} 1`; `cliCommand` прокинуть в `main.ts`.
- [ ] **Step 4:** `npm test`, `npm run typecheck` — зелёные.
- [ ] **Step 5: коммит** `git commit -m "Запуск закрывается сам, когда агент вышел"`

### Task 3: сброс и причина на странице «Интеграции»

**Files:**
- Modify: `server/api.ts` (маршрут finish), `web/src/app/core/api.ts` (`finishAgent`), `web/src/app/core/worklog-store.ts` (`finishAgent`, `runs`), `web/src/app/integrations/integrations-store.ts`, `jira-connect.{ts,html,scss}`, `integrations-view.{ts,html,scss}`
- Test: `server/api.test.ts`, `web/src/app/integrations/{integrations-store,jira-connect,integrations-view}.spec.ts`

**Interfaces:**
- Consumes: `RUN_RESET_FAILURE`, `integrationFailures`, `Store.finishRun(id, now, failure)` (задача 1)
- Produces:
  - `POST /api/agent/runs/:id/finish` с телом `{ reset: true }` → `finishRun(id, undefined, RUN_RESET_FAILURE)`; без тела — как раньше
  - `ApiClient.finishAgent(id: string, reset = false)`, `WorklogStore.finishAgent(id: string, reset = false)`
  - `IntegrationsStore.failures: Signal<ReadonlyMap<IntegrationTask, string>>` — `integrationFailures` по всем запускам
  - `IntegrationsStore.reset(tasks: readonly IntegrationTask[]): Promise<void>` — `finishAgent(id, true)` для каждого идущего запуска с `integration` из `tasks`

- [ ] **Step 1: тесты**
  - `server/api.test.ts`, в `agent runs…`: finish с `{ reset: true }` → в `state` `failure === RUN_RESET_FAILURE`; `{ reset: 'x' }` → 400.
  - `integrations-store.spec.ts`: `reset(['transcribe-connect','transcribe-fix','transcribe-remove'])` при двух идущих запусках расшифровки и одном `jira-fix` сбрасывает только два; `failures` отдаёт причину последнего законченного.
  - `jira-connect.spec.ts` (в фейк добавить `failures` и `reset`):
    - `legacy` + `failures` `{ 'jira-repack': 'нет OpenSSL 3' }` → видно `Не получилось: нет OpenSSL 3` и кнопку «Перепаковать через агента»;
    - `legacy` + идущий `jira-repack` → «Агент работает в терминале…», «Не получилось» нет, кнопка «Сбросить» вызывает `reset(['jira-repack'])`;
    - `cert: 'done'` + та же причина → строки нет;
    - `state: 'error'` + причина `jira-fix` → строка рядом с «Починить через агента»; при идущем `jira-fix` «Сбросить» → `reset(['jira-fix'])`.
  - `integrations-view.spec.ts`: расшифровка `error` + причина `transcribe-fix` → строка рядом с «Починить»; при идущем запуске «Сбросить» → `reset` трёх задач расшифровки; то же для второго агента.
- [ ] **Step 2:** `npm test` и `npm run test:web` — падают.
- [ ] **Step 3: реализация**
  - маршрут: `optionalBoolean(await readObject(ctx), 'reset')`;
  - разметка: «Агент работает в терминале…» + `<button class="…__link">Сбросить</button>` с `title="Если вкладку закрыли, а отметка осталась"`; строка `<p class="…__failed">Не получилось: {{ причина }}</p>` в той ветке, где стоит кнопка, запускающая ту же задачу (Перепаковать — `jira-repack`; Починить через агента — `jira-fix`; Подключить/Починить/Удалить расшифровки — свои задачи; Подключить/Починить второго агента — свои);
  - `__failed` — цвет ошибки из `--wl-*`, как у `jc__error`.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — зелёные.
- [ ] **Step 5: коммит** `git commit -m "Интеграции: причина неудачи агента и сброс зависшего запуска"`

### Task 4: «Что нового» и проверка вживую

**Files:**
- Modify: `shared/whats-new.ts`, `scripts/demo-data.ts` (запуск `jira-repack` с причиной, если сертификат в демо старый; иначе — `transcribe-fix`)
- Create: `web/public/whats-new/2026-12-14/integration-failure.png`

- [ ] **Step 1:** в демо-данные — законченный запуск интеграции с причиной `нет OpenSSL 3 - поставьте: brew install openssl@3`, видимый на «Интеграциях».
- [ ] **Step 2:** выпуск `2026-12-14` сверху `RELEASES`: «Видно, почему агент не справился» — строка «Не получилось» на «Интеграциях», запуск закрывается сам, когда агент вышел, «Сбросить» — если вкладку закрыли; картинка из `npm run demo` (2x, 1080 px, до 580 px высотой, до 300 KB).
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — зелёные.
- [ ] **Step 4:** вживую на демо (порт 4399): «Сбросить» и строка «Не получилось»; запуск интеграции через рекордер `WORKLOG_OPEN_BIN` — в tab-config есть хвост сторожа.
- [ ] **Step 5: коммит** `git commit -m "Что нового: причина неудачи агента"`; затем `npm run build` и перезапуск сервера на 4317 по `CLAUDE.md`.
