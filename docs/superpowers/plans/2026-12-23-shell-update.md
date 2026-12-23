# Обновление оболочки по кнопке, план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** «Обновить Worklog» меняет и содержимое, и программу вокруг него.

**Architecture:** Прежний процесс обновления после содержимого скачивает и проверяет программу и пишет итог `ready`. Окно соглашается закрыться (само или кнопкой «Перезапустить»), сервер запускает второй процесс: он закрывает окно, останавливает сервер, меняет программу, открывает её и ждёт окно; на маке при неудаче возвращает старую.

**Tech Stack:** Node 24 (TypeScript без сборки), Angular 22, node:test, Vitest, Inno Setup.

**Spec:** docs/superpowers/specs/2026-12-23-shell-update-design.md

## Global Constraints

- Комментарии в коде по-английски, новые тесты с русскими названиями; коммит - одна строка по-русски; без пуша.
- Программа Worklog пользователя, порт 4317 и `data/` не участвуют ни в тестах, ни в проверках.
- `worklogShellMin` не поднимать.
- Прежние программы должны разбирать новый `latest.json`.

## Review Focus

- Окно открывает новая программа, пока `update.json` говорит `running`: запуск ждал бы до минуты. Итог пишется до открытия.
- Открыты две программы Worklog (клон и установленная, или две копии): меняется только своя.
- `ready` остался с прошлого дня, а подготовленных файлов уже нет: понятный отказ, без круга.
- Окно не закрывается (открыт системный диалог): ничего не тронуто.
- Новая программа принесла новое содержимое и не запустилась: возвращаются и программа, и `app/current`, и данные.

### Task 1: Что изменилось в оболочке

**Files:** `shared/model.ts`, `scripts/release-manifest.ts`, `scripts/shell-sum.ts` (новый), `package.json`, их тесты.
**Produces:** `ReleaseManifest.shell?: string`; `UpdateCheck` с `'shell'`; `releaseCheckOf(latest, content, shell)`; `releaseManifest({ …, shell })`; `shellSum(rootDir): string`.

- [x] Тесты: манифест без `shell` разбирается, с кривым - нет; содержимое то же и оболочка старше `shell` → `'shell'`; оболочка неизвестна → `'none'`; `shell` новее выпуска → ошибка сборки манифеста; `shellSum` сходится с `worklogShellSum`.
- [x] Код до зелёного, коммит.

### Task 2: Замена программы

**Files:** `server/shell-swap.ts`, `server/shell-swap.test.ts` (новые).
**Produces:** `releaseShellOf(platform, arch)`, `shellAppOf(platform, bundled)`, `prepareShell(deps, manifest)`, `swapShell(deps, startedAt)`; действия над системой - в `ShellDeps`.

- [x] Тесты: сумма не сошлась; нет прав; программа из `AppTranslocation`; чужая подпись, id или версия; окно не закрылось - старая на месте, сервер не остановлен; удача - новая на месте, старой нет; новая не поднялась - старая на месте и открыта; пришло новое содержимое и откат - `current` и данные прежние; итог записан до открытия; Windows - ошибка установщика, открыта прежняя.
- [x] Код до зелёного, коммит.

### Task 3: Сервер и запуск

**Files:** `server/update-main.ts`, `server/update-program.ts`, `server/update-routes.ts`, `server/main.ts`, `server/program-launch.ts`, `server/program-launch-main.ts`, `server/app.ts`, их тесты.
**Produces:** `WORKLOG_SHELL_APP` в окружении сервера; `POST /api/update/shell`; `UpdateRun` с фазой `'ready'` и пометкой `shell?: true`; `page` в статусе при `'shell'` и `'new-shell'`.

- [x] Тесты: кнопка принимает `'shell'` и `'new-shell'`; `/api/update/shell` без `ready` → 409; `ready` переживает разбор; тексты неудачи.
- [x] Код до зелёного, коммит.

### Task 4: Окно

**Files:** `web/src/app/update/*`, `web/src/app/core/api.ts`, их спеки.

- [x] Тесты: `ready` в программе и ничего не набрано → `POST /api/update/shell`; набирают → «Перезапустить»; в обычном браузере само не перезапускает; `'shell'` → «Обновить Worklog»; после неудачи с оболочкой → «Скачать новый Worklog»; причина в полосе закрывается.
- [x] Код до зелёного, коммит.

### Task 5: Проверка вживую, CI, документы

- [x] Мак: отдельная копия программы, свой порт и папка, выпуск с локального сервера: удача и откат.
- [x] `release.yml`, `build-win`: поставить прошлый выпуск, закрыть окно и обновить тем же кодом, сверить версию.
- [x] CLAUDE.md, README, INSTALL, «Что нового». Полный прогон. Независимое ревью, один проход исправлений.
