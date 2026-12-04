# Своё окно Worklog — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Worklog — отдельное приложение `~/Applications/Worklog.app` с одной иконкой: поднимает сервер, показывает страницу в своём окне, шлёт системные уведомления; коллеги переходят кнопкой «Установить» в окне Chrome.

**Architecture:** тонкая обёртка на Swift (AppKit + WKWebView) в `launcher/`, собирается `scripts/build-launcher.sh` через `swiftc`. Поднятие сервера вынесено из `start.sh` в `scripts/serve.sh`, его зовут и обёртка, и `start.sh` (запасной путь через Chrome). Сервер отдаёт состояние приложения и собирает/открывает его по кнопке; обновление по кнопке пересобирает уже установленное приложение.

**Tech Stack:** Swift 6 из Command Line Tools (без Xcode), zsh, Node (erasable TS, `node:test`), Angular 22 (Vitest).

**Spec:** `docs/superpowers/specs/2026-12-04-own-window-design.md`

## Global Constraints

- Всё из `CLAUDE.md` клона: без `as`, `.ts`-импорты, `import type`, OnPush, `inject()` выше зависящих полей, BEM `_mod` с базовым классом, токены `--wl-*`, UI-тексты по-русски, минимум комментариев, тест сначала.
- Ничего о компании и человеке: bundle id `local.worklog.app`, в тестах — временные папки и выдуманные пути.
- Тесты не трогают `data/`, порт 4317, реальные `~/Applications` и `~/Desktop`: папки через `HOME`/`WORKLOG_APP_DIR`, компилятор через `WORKLOG_SWIFTC` (заглушка), `open`/`osascript` — заглушки как в `scripts/start.test.ts`.
- Без Xcode, Rust, скачиваний и sudo.
- Ключи `Info.plist`: `CFBundleIdentifier` = `local.worklog.app`, `CFBundleName` = `Worklog`, `WorklogRoot` (абсолютный путь клона), `WorklogSourceHash` (хэш `launcher/*` + путь клона), `NSAppTransportSecurity.NSAllowsLocalNetworking` = true.
- Признак обёртки для страницы: `applicationNameForUserAgent` = `WorklogApp` (страница проверяет `navigator.userAgent.includes('WorklogApp')`).
- Контракт `scripts/serve.sh` (его зовут обёртки старых и новых версий — менять только совместимо): успех — код 0 и одна строка адреса окна в stdout; сбой — код 1 и текст причины в stderr (без заголовка «Worklog не запустился»).
- Коммиты — одна короткая строка по-русски, без трейлеров, в `main`; задачу коммитить сразу после её проверок. Полный прогон `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — в конце пачки (задача 9).

## Review Focus

- Путь клона с пробелами, кавычками и `\` — обёртка находит `serve.sh`, `build-launcher.sh` пишет `WorklogRoot` без порчи. Тест в задаче 3.
- `~/Applications` не существует — сборка создаёт папку. Тест в задаче 3.
- Чужой `~/Applications/Worklog.app` (другой bundle id) — сборка, кнопка «Установить» и `uninstall.sh` его не трогают. Тесты в задачах 3, 5, 8.
- Приложение собрано из другого клона — строки «Открыть/Установить» нет, `doctor` `app` — warn «собрано из …». Тесты в задачах 5 и 8.
- Сервер ещё поднимается, когда обёртка грузит страницу (холодный старт до 5 с) — окно не показывает ошибку WebKit: обёртка грузит адрес только после строки из `serve.sh`. Проверка вручную в задаче 9 (живой переход).

---

### Task 1: Проверка рисков на прототипе (без коммита)

Прототип уже лежит в scratchpad сессии (`wrapper-spike/main.swift`); можно собрать заново там же. Ничего в репозиторий.

- [ ] **Step 1:** добавить в прототип `UNUserNotificationCenter`: `requestAuthorization([.alert, .sound])` при запуске, затем уведомление через 3 с. Собрать бандл с bundle id `local.worklog.app`, подписать `codesign -s - --force`, запустить. Ожидается: macOS спрашивает разрешение, после «Разрешить» приходит баннер от «Worklog».
- [ ] **Step 2:** из прототипа запустить `osascript -e 'tell application "Terminal" to get name'` через `Process`. Ожидается запрос «Автоматизация» от Worklog. Разрешить, пересобрать с изменённым исходником (новая ad-hoc подпись), повторить. Записать: спрашивает ли снова.
- [ ] **Step 3:** итог пользователю. Уведомления не работают — **стоп**, решение за пользователем. Повторный запрос «Автоматизации» — допустим (решено в спеке), учесть текстом в задаче 9.

### Task 2: `scripts/serve.sh` — поднять сервер отдельно от окна

**Files:**
- Create: `scripts/serve.sh`
- Modify: `scripts/start.sh` (поднятие сервера → вызов `serve.sh`; алерт, поиск окна и `open -na "Google Chrome"` остаются)
- Test: `scripts/start.test.ts` (существующие тесты `start.sh` не меняются и проходят), новые тесты `serve.sh` там же

**Interfaces:**
- Produces: `zsh <clone>/scripts/serve.sh` — контракт из Global Constraints; адрес `http://localhost:<WORKLOG_PORT|4317>`. Причины сбоя — те же тексты, что сейчас у `start.sh`: «Не найден node — укажи WORKLOG_NODE в ~/.config/worklog/env», «Порт N занят, а Worklog на нём не отвечает. Подробности: worklog doctor», причина из лога + «\n\nПодробности: logs/server.log». Сборка фронта при отсутствии `web/dist` — тоже здесь.

- [ ] **Step 1: тесты.** `serve.sh prints the window address when the server is already up` (stdout `http://localhost:<port>\n`, код 0, новый сервер не запускается); `serve.sh starts the server and prints the address`; `serve.sh fails with the node message when node is not found` (код 1, stderr с текстом про WORKLOG_NODE, `osascript` не вызывался); `serve.sh fails at once on a port held by a server that does not answer`; `serve.sh puts the server's error line into stderr`.
- [ ] **Step 2:** `node --test scripts/start.test.ts` — новые падают.
- [ ] **Step 3:** вынести из `start.sh` в `serve.sh`: `is_up`, `start_failure`, сборку фронта, запуск сервера с `PATH=${NODE:h}:$PATH`. `start.sh` запускает `serve.sh`, при коде 1 показывает `alert "Worklog не запустился" "<stderr>"` и выходит 1.
- [ ] **Step 4:** `node --test scripts/start.test.ts` — всё зелёное.
- [ ] **Step 5:** commit `Запуск: поднятие сервера вынесено в serve.sh`.

### Task 3: Сборка приложения — `scripts/build-launcher.sh` и `launcher/`

**Files:**
- Create: `launcher/Worklog.swift` (минимум для компиляции: пустое окно; содержимое — задача 4), `launcher/icon.png` (1024×1024)
- Modify: `scripts/build-launcher.sh` (переписать), `package.json` (`launcher` остаётся `zsh scripts/build-launcher.sh`)
- Test: `scripts/build-launcher.test.ts` (переписать)

**Interfaces:**
- Produces: `zsh scripts/build-launcher.sh [--update]`.
  - Приложение: `${WORKLOG_APP_DIR:-$HOME/Applications}/Worklog.app`; компилятор `${WORKLOG_SWIFTC:-swiftc}`; бинарник `Contents/MacOS/Worklog`; иконка `Contents/Resources/Worklog.icns` из `launcher/icon.png` (`sips` + `iconutil`); `codesign -s - --force`.
  - «Наше приложение» — `CFBundleIdentifier` = `local.worklog.app` (чтение `plutil -extract … raw`). Иное в этом месте — stderr «<путь> уже есть и это не Worklog: не трогаю. Убери или переименуй его и запусти снова», код 1.
  - Хэш: `shasum -a 256` по `launcher/*` (по имени) и пути клона. Наше приложение с тем же `WorklogRoot` и `WorklogSourceHash` — «Worklog.app уже собрано», код 0, без сборки.
  - Сборка во временную папку рядом, затем замена; сбой `swiftc` — код 1, прежнее приложение на месте.
  - После сборки: удалить `~/Desktop/Worklog.app`, если это наш апплет (проверка `osadecompile` как сейчас: `/scripts/start.sh"$`), напечатать «Убрано: …».
  - `--update`: нет нашего приложения из этого клона — код 0 без вывода; иначе как без флага.
  - Последняя строка при сборке — «Собрано <путь>».

- [ ] **Step 1: иконка.** Нарисовать 3 варианта (скриптом на Swift/CoreGraphics в scratchpad: скруглённый квадрат macOS, символ SF Symbols, светлый/тёмный фон) и показать пользователю PNG; выбранный — `launcher/icon.png`.
- [ ] **Step 2: тесты** (заглушка `WORKLOG_SWIFTC` пишет исполняемый файл по `-o` и логирует вызов): `build-launcher.sh builds Worklog.app with the clone path and the source hash` (plist: id, `WorklogRoot` = realpath клона с кавычками и `\` в имени, `WorklogSourceHash` непустой, есть `Worklog.icns`); `build-launcher.sh creates the Applications folder`; `build-launcher.sh skips the build when nothing changed` (второй запуск — swiftc не вызван); `build-launcher.sh rebuilds when a launcher file changed`; `build-launcher.sh keeps the previous app when swiftc fails`; `build-launcher.sh leaves a foreign Worklog.app alone`; `build-launcher.sh removes our Desktop launcher and keeps a foreign one`; `build-launcher.sh --update does nothing without an app of this clone`; `build-launcher.sh --update rebuilds an app of this clone`.
- [ ] **Step 3:** `node --test scripts/build-launcher.test.ts` — падают.
- [ ] **Step 4:** реализация.
- [ ] **Step 5:** `node --test scripts/build-launcher.test.ts` — зелёные; один раз настоящая сборка `WORKLOG_APP_DIR=$(mktemp -d) zsh scripts/build-launcher.sh` — код 0, бандл запускается.
- [ ] **Step 6:** commit `Приложение Worklog: сборка в ~/Applications`.

### Task 4: Обёртка — окно, меню, ссылки, уведомления

**Files:**
- Modify: `launcher/Worklog.swift`

**Interfaces:**
- Consumes: `serve.sh` (задача 2), ключ `WorklogRoot` (задача 3).
- Produces: признак `WorklogApp` в user agent; `window.Notification` в странице: `static permission: 'default'|'granted'|'denied'` (значение macOS, вписанное в скрипт до загрузки), `static requestPermission(): Promise<permission>` (через `WKScriptMessageHandlerWithReply` `notifyPermission`), `new Notification(title, { body, tag })` (сообщение `notify`, `tag` → identifier запроса, повтор заменяет), `close()`, `onclick` — пустые, фокус окна делает натив.
  - `WORKLOG_APP_URL` в окружении процесса: грузить этот адрес без `serve.sh` — только для ручных проверок на демо.

- [ ] **Step 1:** запуск: `serve.sh` из `WorklogRoot` в фоне (`/bin/zsh`, окружение процесса), строку адреса — в `webView.load`; код ≠ 0 — `NSAlert` «Worklog не запустился» + stderr, выход. Нет `WorklogRoot`/скрипта — тот же алерт «Не найдена папка Worklog: <путь>. Пересобери: npm run launcher».
- [ ] **Step 2:** окно: одно, автосохранение рамки `WorklogWindow`, заголовок = `webView.title`; закрытие окна завершает приложение; `applicationShouldHandleReopen` — показать окно. Меню как в спеке. `isInspectable = true`.
- [ ] **Step 3:** ссылки: навигация к другому origin, `target=_blank`, `window.open` → http(s) в `com.google.Chrome` (`NSWorkspace.urlForApplication(withBundleIdentifier:)`), без него — `NSWorkspace.open`; прочие схемы — `NSWorkspace.open`.
- [ ] **Step 4:** уведомления: `UNUserNotificationCenter` с делегатом: `willPresent` → `[.banner, .sound]`, `didReceive` → `NSApp.activate`, окно вперёд.
- [ ] **Step 5: ручная проверка на демо.** `npm run demo`, сборка во временную папку (`WORKLOG_APP_DIR=$(mktemp -d)`), запуск `open --env WORKLOG_APP_URL=http://127.0.0.1:4399 <app>` (переменная из Interfaces). Чек-лист: окно открывается, ⌘C/⌘V/⌘Z/⌘R/⌘W/⌘Q, внешняя ссылка → Chrome, повторный `open` выводит то же окно, конец помидора даёт уведомление, клик по нему выводит окно. Холодный старт без `WORKLOG_APP_URL` проверяется в задаче 9 на живом переходе.
- [ ] **Step 6:** commit `Приложение Worklog: окно, меню, ссылки в Chrome, уведомления`.

### Task 5: Сервер — состояние приложения и «Открыть»/«Установить»

**Files:**
- Create: `server/app-bundle.ts`, `server/app-bundle.test.ts`
- Modify: `server/api.ts` (`ApiOptions.appBundle`, маршруты), `server/app.ts`, `server/main.ts` (реальные зависимости)

**Interfaces:**
- Produces:
  - `export const APP_BUNDLE_STATES = ['ours', 'missing', 'other', 'no-swiftc'] as const; export type AppBundleState = …` — в `shared/model.ts` (нужен окну). `ours` — наше приложение с `WorklogRoot` = этот клон; `other` — наше из другого клона или чужое; `missing` — нет, `swiftc` есть; `no-swiftc` — нет и `swiftc` нет.
  - `export interface AppBundleOptions { state(): Promise<AppBundleState>; build(): Promise<void>; open(): Promise<void> }` — `build` запускает `build-launcher.sh` (таймаут 2 мин, ошибка — stderr скрипта), `open` — `open <app>`.
  - `GET /api/app` → `{ state }`; `POST /api/app/open`: `ours` → `open`; `missing` → `build`, затем `open`; `other` → 409 «Worklog.app собрано из другой папки»; `no-swiftc` → 409 «Нет swiftc: xcode-select --install». Сбой сборки → 500 с текстом скрипта. Без `appBundle` → 503.
- [ ] **Step 1: тесты** на каждую ветку `state` и `POST` с фейковыми `AppBundleOptions` (вызовы `build`/`open` записываются; `missing` — сначала build, потом open; сбой build — open не вызван, 500 с текстом). Отдельно `appBundleState(appDir, rootDir, probes)`: plist с чужим id → `other`; `WorklogRoot` другого клона → `other`.
- [ ] **Step 2:** `node --test server/app-bundle.test.ts` — падают.
- [ ] **Step 3:** реализация по образцу `server/chat-app.ts`.
- [ ] **Step 4:** тесты зелёные.
- [ ] **Step 5:** commit `Сервер: состояние приложения Worklog, открытие и установка`.

### Task 6: Окно Chrome — строка «Worklog теперь отдельное приложение»

**Files:**
- Create: `web/src/app/app-bundle/app-bundle-store.ts`, `app-bundle-strip.ts|html|scss`, спеки рядом
- Modify: `web/src/app/core/api.ts` (`getAppBundle`, `openAppBundle`), `web/src/app/app.html` (строка над `wl-tab-bar`, рядом с `rt__problem`)

**Interfaces:**
- Consumes: `GET /api/app`, `POST /api/app/open`, `AppBundleState` из `@worklog/model`.
- Produces: `wl-app-bundle-strip`; `AppBundleStore.shown: Signal<boolean>` — не в обёртке и `state` ∈ `ours|missing|no-swiftc`.

- [ ] **Step 1: тесты.** В обёртке (user agent с `WorklogApp`) — строки нет и `/api/app` не запрашивается; `ours` — текст «Worklog теперь отдельное приложение» и кнопка «Открыть»; `missing` — кнопка «Установить», во время запроса «Устанавливаю…» и кнопка недоступна; сбой — текст ошибки сервера в строке; `no-swiftc` — «Для приложения нужны инструменты разработчика: xcode-select --install», без кнопки; `other` — строки нет; после успешного «Открыть»/«Установить» — «Worklog открыт в приложении — это окно можно закрыть».
- [ ] **Step 2:** `npm run test:web -- app-bundle` — падают.
- [ ] **Step 3:** реализация; вид — как `rt__problem_quiet`, без иконки-треугольника, кнопка в стиле кнопок полосы обновления.
- [ ] **Step 4:** тесты зелёные.
- [ ] **Step 5:** commit `Окно: переход в приложение Worklog из Chrome`.

### Task 7: Обновление по кнопке пересобирает приложение

**Files:**
- Modify: `server/update-run.ts` (после `healthy` в ветке успеха), `server/update-run.test.ts`

**Interfaces:**
- Consumes: `deps.npm` (уже есть), `build-launcher.sh --update` (задача 3).

- [ ] **Step 1: тесты.** В `a successful update …`: после перезапуска вызван `npm run launcher -- --update`, итог `done`. Новый: `a failing app build does not fail the update` — `npm` для `launcher` падает, итог `done`, в логе «Приложение Worklog не пересобрано: …». Неуспешный старт новой версии — `launcher` не вызывается.
- [ ] **Step 2:** `node --test server/update-run.test.ts` — падают.
- [ ] **Step 3:** `await deps.npm(['run', 'launcher', '--', '--update']).catch(quietly('Приложение Worklog не пересобрано'))` перед `finish(done)`.
- [ ] **Step 4:** тесты зелёные.
- [ ] **Step 5:** commit `Обновление пересобирает приложение Worklog`.

### Task 8: doctor, удаление, документы

**Files:**
- Modify: `server/doctor.ts` (+ тест), `scripts/uninstall.sh` (+ `scripts/uninstall.test.ts`), `INSTALL.md` (шаги 9, 10, раздел удаления), `README.md` («Что появляется на машине»), `docs/specs/worklog.md` (§4 «Окно», «Текущее дело и помидоры» — уведомление системное в приложении, §5 «Сервер» — запуск), `CLAUDE.md` клона (Layout: `launcher/`, `serve.sh`, `app-bundle`; «Applying a change»: `npm run launcher` собирает `~/Applications/Worklog.app`; `WORKLOG_APP_URL` для проверок)

**Interfaces:**
- Produces: `CHECK_IDS` + `'swiftc'`, `'app'` (после `'web'`); `DoctorMachine.appDir: string`. `swiftc`: `swiftc --version` код 0 → ok (первая строка), иначе warn «swiftc не найден: без него нет приложения Worklog, только окно Chrome», fix `xcode-select --install`. `app`: `ours` → ok путь; `missing` → warn «приложение Worklog не собрано», fix `npm run launcher` (в клоне); `other` → warn «Worklog.app собрано из другой папки или чужое», fix `npm run launcher` после переименования. Переиспользовать `appBundleState` из задачи 5.

- [ ] **Step 1: тесты** `doctor` на три состояния `app` и два `swiftc`; `uninstall.sh removes the app built from this clone`, `… keeps an app of another clone`, `… keeps a foreign Worklog.app`.
- [ ] **Step 2:** прогнать эти тесты — падают.
- [ ] **Step 3:** реализация и тексты документов (INSTALL шаг 10: `open ~/Applications/Worklog.app` — открывается окно Worklog, не Chrome; предупредить о запросах «Автоматизации» и уведомлений).
- [ ] **Step 4:** тесты зелёные.
- [ ] **Step 5:** commit `doctor и удаление знают о приложении Worklog, документы`.

### Task 9: «Что нового» и проверка пачки

**Files:**
- Modify: `shared/whats-new.ts` (новый выпуск `2026-12-04` сверху), Create: `web/public/whats-new/2026-12-04/app.png`

- [ ] **Step 1:** пункт: заголовок «Worklog — отдельное приложение», подзаголовок «Своя иконка в Dock и уведомления macOS», текст: в окне Chrome нажмите «Установить» — появится `~/Applications/Worklog.app`, его можно закрепить в Dock, окно Chrome закройте; macOS один раз спросит разрешение на уведомления и управление терминалом (и снова — после редких обновлений самого приложения); без инструментов разработчика (`xcode-select --install`) Worklog работает в окне Chrome, как раньше. Иконка `🖥`, оттенок `blue`.
- [ ] **Step 2:** кадр из `npm run demo` в окне Chrome со строкой «Установить»: 2x, 1080 px шириной, до 580 px высотой, до 300 КБ.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build` — все зелёные.
- [ ] **Step 4:** commit `Что нового: приложение Worklog`.
- [ ] **Step 5:** живой переход на машине пользователя — только с его согласия: `npm run build`, перезапуск сервера на 4317 по `CLAUDE.md` клона, ⌘R в окне Chrome, «Установить», проверка окна, закрепление в Dock. Пуш — только по просьбе.
