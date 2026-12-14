# Готовая программа, часть 5: переезд с клона и документы Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Нынешние пользователи клона на маке переезжают на программу фразой агенту без потери данных и настроек; программа через неделю напоминает об оставшемся клоне; README, INSTALL.md, навык `worklog-setup` и CLAUDE.md описывают программу (мак и Windows) и клон как режим разработчика.

**Architecture:** Переезд делает агент по новому разделу `INSTALL.md` «Move to the program» (шаги спеки): скопировать `data/` в папку программы, перевесить команду и навыки, проверить, удалить клон по согласию. Программе нужна одна новая команда CLI — `worklog where` (режим, корень содержимого, папка программы, папка данных, путь к `INSTALL.md`), чтобы навык и агент находили инструкцию в любом режиме и на любой системе, — и одна новая запись в данных: `data/migration.json` (`{ "clone": "<путь>", "at": "<ISO>" }`), по которой окно через 7 дней показывает напоминание, пока клон на диске. «Что нового» получает выпуск переходной версии с фразой для агента.

**Tech Stack:** как в частях 1–4; без новых зависимостей.

**Spec:** `docs/superpowers/specs/2026-12-14-installable-app-windows-design.md` (разделы «Переезд с клона», «Документы»). Сценарий пилота — `docs/windows-pilot.md` (часть 4).

## Global Constraints

- Всё из Global Constraints частей 1–4: ничего о компании; без `as`; тесты не трогают настоящие данные, профиль, env, порт 4317, связку ключей, `~/.local/bin`, `~/.claude`, `~/.agents`; коммиты одной строкой по-русски без трейлеров; полный набор команд — в конце пачки; без пуша, тегов и запуска сценариев.
- Языки: `INSTALL.md`, `CLAUDE.md`, навыки — английский (как сейчас); `README.md`, тексты окна, «Что нового» — русский.
- Переезд никогда не удаляет и не меняет клон и его `data/` без явного «да» человека; данные копируются, не переносятся.
- Программа сама клон не трогает: напоминание только предлагает фразу агенту.
- Сопровождающий на программу не переезжает: в клоне всё как сейчас.

## Review Focus

1. Переезд, прерванный на середине (скопирована половина `data/`, сервер клона остановлен) — повторная фраза продолжает, а не портит; клон цел (Task 3).
2. Клон удалён руками раньше недели или папка переименована — напоминание не появляется и не падает (Task 2).
3. `worklog where` в клоне, в программе на маке и на Windows — верные пути, `INSTALL.md` существует (Task 1).
4. Навык `worklog-setup` в программе находит `INSTALL.md` без `readlink` на клон (Task 1).
5. «Что нового» в программе на Windows: фраза переезда показывается только там, где она имеет смысл — в клоне на маке (Task 4).

---

### Task 1: `worklog where` и навык без `readlink`

**Files:**
- Modify: `cli/setup-commands.ts`, `cli/setup.ts` (или соседний модуль команд), `cli/setup.test.ts`, `skills/worklog-setup/SKILL.md`, `skills/worklog/…` и другие навыки, если они находят клон через `readlink`

**Interfaces:**
- Produces: `worklog where [--json]` — `mode` (`clone` | `program`), `root` (корень содержимого: клон или `app/<текущая>`), `home` (папка программы; в клоне — `null`), `data` (папка данных, с учётом `WORKLOG_DATA_DIR`), `install` (путь к `INSTALL.md` в `root`); без `--json` — строки `ключ: значение`. Не требует запущенного сервера и рабочих настроек (как `doctor`).
- Produces: `worklog-setup` шаг 1 — `~/.local/bin/worklog where --json` вместо `readlink`; нет команды — спросить, где Worklog.

- [ ] **Step 1: Тесты** — `where` в клоне (временный клон с `.git`), в программе (`WORKLOG_INSTALL_MODE=program`, `WORKLOG_HOME`), с `WORKLOG_DATA_DIR`, `--json` разбирается, пути абсолютные; на Windows-платформе (`WORKLOG_PLATFORM=win`) пути через `path.win32`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; навыки: `grep -rn readlink skills/` — заменить на `where`. **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "worklog where: режим и папки, навык установки находит инструкцию в любом режиме"`

### Task 2: Напоминание об оставшемся клоне

**Files:**
- Create: `server/migration.ts`, `server/migration.test.ts`, компонент полосы в `web/src/app/…` (по образцу существующих полос окна, например `app-bundle-strip`) и его spec
- Modify: маршрут API (по образцу соседних), `cli/…` (`worklog migration done <клон>` — запись `data/migration.json`), `shared/model.ts` (тип ответа)

**Interfaces:**
- Produces: `data/migration.json` `{ "clone": string, "at": string }`; `worklog migration done <путь к клону>` пишет его (путь абсолютный, существующая папка с `.git`); `GET /api/migration` → `{ clone: string | null, remind: boolean }`: `remind` — режим программы, прошло ≥ 7 дней с `at`, папка `clone` существует и в ней есть `.git`, напоминание не скрыто; `POST /api/migration/dismiss` — скрыть (поле `dismissedAt` в том же файле). Клон удалён — `remind: false`, файл не трогается.
- Produces: полоса в окне: «Старая копия Worklog ещё на диске: <путь>. Если всё на месте, её можно удалить.» + `wl-prompt` с фразой «удали старую копию worklog» + «Скрыть».

- [ ] **Step 1: Тесты** — сервер: 6 дней → нет, 7 → да, клон без `.git` или удалён → нет, скрыто → нет, режим клона → нет, битый файл → нет и строка лога; CLI: запись, отказ на несуществующую папку или без `.git`. Окно: полоса показывается по ответу, «Скрыть» шлёт запрос и прячет.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Напоминание о старой копии Worklog через неделю после переезда"`

### Task 3: Переезд агентом — INSTALL.md

**Files:**
- Modify: `INSTALL.md` (новый раздел «Move to the program» и строка в «Uninstall» про «удали старую копию worklog»), `skills/worklog-setup/SKILL.md` (фразы «переведи worklog на программу», «удали старую копию worklog»), тест текста инструкции, если есть (`scripts/…test.ts`)

**Interfaces:**
- Produces: раздел по шагам спеки, для мака (Windows — только программа):
  1. `worklog where --json` — в клоне; иначе «уже программа», стоп.
  2. `worklog data commit`; остановить сервер клона (как `CLAUDE.md` клона).
  3. Скачать `Worklog-mac-<arch>.zip` последнего выпуска (`https://github.com/levonka/worklog/releases/latest/download/…`, `uname -m` → arm64/x64), распаковать `ditto -x -k` во временную папку; прежний `~/Applications/Worklog.app` переименовать в `Worklog (клон).app`, новый положить на его место; ярлык рабочего стола — на него.
  4. Скопировать `<клон>/data` в `~/Library/Application Support/Worklog/data` (`ditto`), если там пусто; не пусто — спросить. Клон не трогать.
  5. `~/.config/worklog/` и связку ключей не трогать.
  6. Убрать ссылки клона из `~/.local/bin/worklog` и навыков только свои (ведут в клон); открыть программу (`open`) — она сама ставит команду и навыки; `worklog migration done <клон>`.
  7. Спросить «направления, дела и заметки на месте?»: да — предложить удалить клон (отдельное «да»); нет — вернуть `Worklog (клон).app` на место, `npm run skills` в клоне, программу закрыть, `~/Library/Application Support/Worklog/data` не удалять без вопроса.
  - Повторная фраза после сбоя: каждый шаг проверяет, сделан ли он уже (Review Focus 1).
- «удали старую копию worklog»: путь из `data/migration.json`, показать, спросить, удалить папку клона; `.git` данных клона — часть клона.

- [ ] **Step 1:** Написать раздел; если есть тест структуры `INSTALL.md` — дополнить его (раздел есть, шаги пронумерованы); иначе — тест, что раздел и обе фразы навыка на месте.
- [ ] **Step 2: Run** — PASS. **Step 3: Commit** `git commit -m "INSTALL: переезд с клона на программу и удаление старой копии"`

### Task 4: «Что нового» переходной версии

**Files:**
- Modify: `shared/whats-new.ts` (новый выпуск первым), картинка `web/public/whats-new/<id>/program.png` (снимок окна в демо, 1080 px; если снимок сделать нельзя — по образцу соседних выпусков без новой картинки нельзя: тогда снять окно «Что нового»/доски в демо через `npm run demo` и браузер), компонент выпуска, если ему нужна фраза (`wl-prompt`), `scripts/whats-new.test.ts`

**Interfaces:**
- Produces: выпуск «Worklog можно поставить как обычную программу»: текст — что меняется (обновления без git, своё окно, Windows), что клон остаётся режимом разработчика; фраза для агента «переведи worklog на программу» через `wl-prompt` — показывается только в режиме клона (`/api/health` или существующий признак режима в окне); в программе вместо фразы — строка «Вы уже в программе».

- [ ] **Step 1: Тесты** — `whats-new.test.ts` (структура, картинка существует), spec окна: фраза только в клоне.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Что нового: Worklog как обычная программа"`

### Task 5: README и CLAUDE.md, проверка пачки

**Files:**
- Modify: `README.md`, `CLAUDE.md`, `INSTALL.md` (разделы для Windows, где агент делает системное: «Integrations» и «Worklog does not work» — пути `%LOCALAPPDATA%\Worklog`, Диспетчер учётных данных, `worklog.exe`), этот план («Итог пачки 5»)

- [ ] **Step 1: README** — «Установка»: для всех — скачать программу с Releases (мак: zip, перетащить в «Программы», «Всё равно открыть»; Windows: установщик, SmartScreen «Подробнее → Выполнить в любом случае»), потом подключить агента фразой; установка агентом в клон — раздел «Для разработчиков Worklog». Требования: macOS или Windows 10/11; для клона — как сейчас. «Что появляется на машине» — для программы (папка программы на обеих системах, `~/.config/worklog/`, связка ключей или Диспетчер учётных данных, команда и навыки, ярлыки) и отдельно для клона. «Что уходит с машины» — добавить GitHub Releases: `latest.json`, `.sig` и архив; о человеке ничего не уходит.
- [ ] **Step 2: CLAUDE.md** — абзац о двух частях программы (оболочка и содержимое), режимах, выпусках и `where`/`migration`; сверить с кодом, лишнего не писать.
- [ ] **Step 3:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`, `npm run test:win-shell` (`DOTNET=~/.dotnet/dotnet`) — зелёные; `readlink ~/.local/bin/worklog` — клон; проверка утечек проходит.
- [ ] **Step 4:** «Итог пачки 5» в конце плана; коммит `git commit -m "README и CLAUDE.md: программа и клон; итог пачки 5"`.
