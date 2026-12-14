# Готовая программа, часть 4: программа для Windows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Worklog ставится на Windows установщиком без прав администратора и работает как обычная программа: своё окно и иконка, встроенный Node, команда `worklog` для PowerShell и Git Bash без `cmd.exe`, секреты в Диспетчере учётных данных; выпуск собирает установщик рядом с программой для мака.

**Architecture:** Оболочка в `launcher-win/` на C# (.NET Framework 4.8, есть на Windows 10 и 11): окно `Worklog.exe` (WinForms + WebView2), команда `worklog.exe` (консольная прослойка: читает `app\current` и запускает встроенный Node с аргументами по правилам Windows, без `cmd.exe`) и `worklog-secrets.exe` (контракт `get`/`set` из части 3 поверх Credential Manager). Общая логика без Windows API (разбор и сборка строк) — в `launcher-win/Core/` и проверяется тестами на .NET 10 на маке; сами программы на маке только компилируются (`~/.dotnet/dotnet`). Запускальщик `program-launch-main.ts` копирует `worklog.exe` и `worklog-secrets.exe` из папки оболочки в `<home>\bin` и в папку команды; `WORKLOG_SECRETS_BIN` по умолчанию указывает на свою копию. Установщик — Inno Setup на `windows-latest` в `release.yml`; настоящий Windows проверяют CI (`windows-tests.yml`) и пилот по сценарию `docs/windows-pilot.md`.

**Tech Stack:** C# (LangVersion latest, без `record`/`init`), .NET Framework 4.8 (`Microsoft.NETFramework.ReferenceAssemblies` 1.0.3, `EnableWindowsTargeting`), `Microsoft.Web.WebView2` 1.0.3485.44, тесты — xunit на `net10.0`; .NET SDK 10 (на маке `~/.dotnet/dotnet`); Inno Setup 6; Node 24 как в частях 1–3.

**Spec:** `docs/superpowers/specs/2026-12-14-installable-app-windows-design.md` (разделы «Оболочка Windows», «Слой платформы», «Выпуски», «Пилот»). Перенесённое из части 3 — «После итогового ревью» в `docs/superpowers/plans/2026-12-14-program-3-platform.md` (`worklog.exe` вместо `worklog.cmd`, настоящий прогон скрипта PATH).

## Global Constraints

- Всё из Global Constraints частей 1–3: ничего о компании в коде, сборке, CI и документах; без `as` в TS; тесты не трогают настоящие данные, профиль, env, порт 4317, связку ключей, `~/.local/bin`, `~/.claude`, `~/.agents`; коммиты одной строкой по-русски без трейлеров; полный набор четырёх команд — в конце пачки; без пуша, тегов и запуска сценариев.
- На маке поведение и тексты прежние; существующие тесты проходят без правок ожиданий, кроме тех, что меняет сама задача.
- Секрет не попадает в аргументы командной строки, логи и ответы API; `worklog-secrets.exe` не пишет значение в stderr.
- Ни одна строка из данных пользователя не проходит через `cmd.exe`: `worklog.exe` запускает Node через `CreateProcess` с аргументами, собранными по правилам разбора командной строки Windows (`CommandLineToArgvW`).
- Без прав администратора: установка в `%LOCALAPPDATA%\Programs\Worklog`, данные в `%LOCALAPPDATA%\Worklog` (папка программы части 1); удаление программы данные не трогает.
- Все пакеты NuGet — точные версии и файлы `packages.lock.json` в репозитории (`RestorePackagesWithLockFile`); actions в сценариях — по хэшу.
- Код C# компилируется без предупреждений (`TreatWarningsAsErrors`, `Nullable` enable); всё, что можно проверить без Windows, — тестом в `launcher-win/Tests`.
- Тесты Node, которые трогают настоящий Windows (Диспетчер учётных данных, реестр, запуск `.exe`), выполняются только при `WORKLOG_REAL_WINDOWS=1` и только на Windows; иначе `skip` с причиной.

## Review Focus

1. Профиль с пробелом и кириллицей (`C:\Users\Тест Тестов`) — окно, запускальщик, `worklog.exe`, `worklog-secrets.exe`, установщик (Tasks 2–5).
2. Аргументы `worklog` с `"`, `&`, `%PATH%`, `!`, обратной косой в конце, пустой строкой и кириллицей — доходят до `cli/worklog.ts` байт в байт (Tasks 1, 3, 6).
3. Второй запуск окна, пока первый ещё поднимает сервер, — одно окно, один сервер (Task 4).
4. Обновление `worklog.exe`, пока агент выполняет `worklog …`, — замена не падает на занятом файле (Task 3).
5. Нет WebView2 Runtime или Node не запустился — понятный текст в окне, а не падение (Task 4).

---

### Task 1: Общее ядро оболочки и тесты на маке

**Files:**
- Create: `launcher-win/Directory.Build.props`, `launcher-win/Core/CommandLine.cs`, `launcher-win/Core/ProgramPointer.cs`, `launcher-win/Core/LaunchAnswer.cs`, `launcher-win/Core/WindowPlacement.cs`, `launcher-win/Tests/Tests.csproj`, `launcher-win/Tests/*Tests.cs`, `launcher-win/.gitignore` (`bin/`, `obj/`)
- Modify: `package.json` (скрипт `test:win-shell`), `CLAUDE.md` (Layout: `launcher-win/`)

**Interfaces:**
- Produces (namespace `Worklog.Core`, `static` классы, без Windows API):
  - `CommandLine.Quote(string arg): string` и `CommandLine.Join(IEnumerable<string> args): string` — строка, которую `CommandLineToArgvW` разберёт обратно в те же аргументы (пустой → `""`, пробелы/табы/`"` → в кавычках, обратные косые перед `"` и перед закрывающей кавычкой удваиваются).
  - `ProgramPointer` — файл `worklog-program.txt` рядом с копией `worklog.exe`: строки `home=<папка программы>` и `node=<путь к node.exe>`, UTF-8 без BOM, `\r\n`. `ProgramPointer.Parse(string text): ProgramPointer?` (поля `Home`, `Node`; `null`, если нет любой из строк или значение пустое), `ProgramPointer.Format(string home, string node): string`. Тот же формат пишет `server/program-links.ts` (Task 3).
  - `LaunchAnswer.Parse(string line): LaunchAnswer?` — строка запускальщика `{"url":"http://…","links":"system"|"chrome"}`; `Url` (только `http://127.0.0.1` или `http://localhost`), `LinksInChrome`; без JSON-библиотеки (простой разбор двух строковых полей, экранирование `\"` и `\\`).
  - `WindowPlacement.Parse(string text): WindowPlacement?` / `Format(...)` — `x,y,width,height,maximized` одной строкой; ширина и высота не меньше 480×360.
- `Directory.Build.props`: `TargetFramework` `net48` для программ, `EnableWindowsTargeting`, `LangVersion latest`, `Nullable enable`, `TreatWarningsAsErrors`, `Deterministic`, `RestorePackagesWithLockFile`, `Microsoft.NETFramework.ReferenceAssemblies` 1.0.3 (`PrivateAssets=all`). Тестовый проект переопределяет `TargetFramework` на `net10.0` и включает `..\Core\*.cs` ссылками.

- [ ] **Step 1: Тесты** — `CommandLineTests`: таблица `[аргументы] → строка` и обратная проверка своим разборщиком по правилам `CommandLineToArgvW` (написать в тестах): `a b`, `a"b`, `C:\Тест Тестов\`, `""`, `100%`, `&|<>^!`, `\\server\share\`, `"`, `\"`, перевод строки. `ProgramPointerTests`: разбор с `\r\n` и `\n`, пробелы и кириллица в путях, нет `node=` → `null`, BOM в начале → разбирается. `LaunchAnswerTests`: `system`/`chrome`, чужой хост → `null`, мусор → `null`, экранированные кавычки. `WindowPlacementTests`: круг формат↔разбор, слишком маленькое окно → `null`.
- [ ] **Step 2: Run** `~/.dotnet/dotnet test launcher-win/Tests` — FAIL (нет классов).
- [ ] **Step 3: Implement** классы ядра.
- [ ] **Step 4: Run** — PASS; `npm run test:win-shell` (скрипт: `${DOTNET:-dotnet} test launcher-win/Tests`; на маке `DOTNET=~/.dotnet/dotnet`).
- [ ] **Step 5: Commit** `git commit -m "Оболочка Windows: общее ядро и тесты на маке"`

### Task 2: `worklog-secrets.exe` и секреты по умолчанию

**Files:**
- Create: `launcher-win/WorklogSecrets/WorklogSecrets.csproj` (`Exe`, `AssemblyName` `worklog-secrets`), `launcher-win/WorklogSecrets/Program.cs`, `launcher-win/WorklogSecrets/packages.lock.json`
- Modify: `server/config.ts` (умолчание `SECRETS_BIN`), `server/secrets.test.ts`, `server/config.test.ts` (или соседний тест настроек)

**Interfaces:**
- Consumes: контракт из `server/secrets.ts` (часть 3): `get <service>` — секрет в stdout UTF-8 без перевода строки, код 1 — нет записи; `set <service>` — секрет из stdin, код 0 — записан; иное — ошибка, пояснение в stderr без значения.
- Produces: `worklog-secrets.exe` — `CredReadW`/`CredWriteW`/`CredDeleteW` (P/Invoke `advapi32`), `CRED_TYPE_GENERIC`, `TargetName` = `<service>`, `UserName` = имя пользователя Windows, `Persist` = `CRED_PERSIST_LOCAL_MACHINE`, значение — байты UTF-8 (`CredentialBlob`, не больше 2560 байт — иначе код 2 и текст «Секрет длиннее 2560 байт»). Дополнительно `delete <service>` (код 0 или 1 — нет записи) — для тестов и будущей уборки. stdin читается как байты до конца, без преобразования переводов строк; stdout — байты, без BOM.
- Produces: в режиме программы на Windows `SECRETS_BIN` по умолчанию — `<WORKLOG_HOME>\bin\worklog-secrets.exe` (настройка `WORKLOG_SECRETS_BIN` перекрывает); на маке и в клоне — как сейчас.

- [ ] **Step 1: Тесты** — `config`: программа + `WORKLOG_PLATFORM=win` + `WORKLOG_HOME` → `SECRETS_BIN` = `path.win32.join(home, 'bin', 'worklog-secrets.exe')`; заданная настройка перекрывает; клон и мак — `''`/прежнее. `secrets.test.ts`: блок «настоящий Диспетчер учётных данных» (только `WORKLOG_REAL_WINDOWS=1` на win32, путь к программе из `WORKLOG_SECRETS_BIN`): запись и чтение обратно секрета с `"`, `\`, пробелами по краям, кириллицей и переводом строки; отсутствующая запись → «нет»; удаление через `delete` в `finally`; имя записи `worklog-ci-<случайное>`.
- [ ] **Step 2: Run** `node --test server/secrets.test.ts server/config.test.ts` — FAIL (умолчание).
- [ ] **Step 3: Implement** `Program.cs` (без зависимостей, `Main` возвращает код; исключение → код 3 и текст без значения) и умолчание в `config.ts`.
- [ ] **Step 4: Run** — PASS; `~/.dotnet/dotnet build launcher-win/WorklogSecrets -c Release` — без предупреждений.
- [ ] **Step 5: Commit** `git commit -m "Секреты на Windows: worklog-secrets.exe и путь к нему по умолчанию"`

### Task 3: `worklog.exe` вместо `worklog.cmd`

**Files:**
- Create: `launcher-win/WorklogCli/WorklogCli.csproj` (`Exe`, `AssemblyName` `worklog`), `launcher-win/WorklogCli/Program.cs`, `packages.lock.json`
- Modify: `server/program-links.ts`, `server/program-launch-main.ts` (аргумент `--shell-bin`), `server/program-launch.ts` (если нужен проход аргумента), `server/doctor.ts` (`cmdCheck` → проверка `worklog.exe` и `worklog-program.txt`), `server/main.ts` (`agentCliCommand`), их тесты, `CLAUDE.md`

**Interfaces:**
- Consumes: `ProgramPointer`, `CommandLine` (Task 1).
- Produces: `worklog.exe` — читает `worklog-program.txt` из своей папки; версию — первая строка `<home>\app\current` без пробелов по краям; запускает `<node> "<home>\app\<v>\cli\worklog.ts" <аргументы>` через `Process` с `UseShellExecute=false`, `Arguments = CommandLine.Join(…)`, без перенаправления (консоль общая); `Console.CancelKeyPress` отменяется (Ctrl+C получает Node), ждёт выхода и возвращает его код. Нет указателя, нет версии, нет `node.exe` — текст в stderr по-русски и код 1.
- Produces (`program-links.ts`): `program-launch-main.ts --shell-bin <папка>` (необязательный; старая оболочка мака его не передаёт). На Windows в `installProgramLinks`:
  - `worklog.exe` и `worklog-secrets.exe` из `--shell-bin` копируются в `<home>\bin`, если байты отличаются;
  - копия в папку команды (`binDir`) — пара `worklog.exe` + `worklog-program.txt`; владение — по указателю, правила как у `worklog.cmd` части 3: своя или из мёртвой папки программы — заменить, живая чужая или без указателя — оставить с «оставляю», PATH тогда не трогать;
  - занятый `worklog.exe` (идёт команда) не перезаписывается поверх: старый переименовывается в `worklog.exe.old-<время>`, новый кладётся рядом; оставшиеся `*.old-*` удаляются при следующей установке, ошибка удаления — только строка лога;
  - свои `worklog.cmd` (пометка части 3, своя или мёртвая папка) в `<home>\bin` и `binDir` удаляются; чужие не трогаются;
  - нет `--shell-bin` или в нём нет `worklog.exe` — строка лога, остальное как прежде.
- Produces: `agentCliCommand('win', 'program', home)` → `<home>\bin\worklog.exe`; `doctor` на Windows проверяет `worklog.exe` и указатель в `binDir` (тексты «нет …», «… запускает Worklog из …»).

- [ ] **Step 1: Тесты** — `program-links.test.ts` (Windows, подставленные `fs`): копирование двух программ, указатель с `home` и `node`, своя/мёртвая/живая чужая/без указателя, занятый файл (подделка `copyFile`/`writeFile` с `EBUSY` → переименование и запись рядом), удаление своих `worklog.cmd` и не-удаление чужих, нет `--shell-bin`. `program-launch.test.ts`: `--shell-bin` доходит до `installProgramLinks`. `doctor.test.ts`: `cli` на Windows по `worklog.exe` и указателю. `agent-launch`/`main`: путь `worklog.exe`. Тесты `CommandLine` уже есть (Task 1).
- [ ] **Step 2: Run** `node --test server/program-links.test.ts server/program-launch.test.ts server/doctor.test.ts server/agent-launch.test.ts` — FAIL.
- [ ] **Step 3: Implement** `Program.cs` прослойки и изменения сервера; `commandCmd`/`putCommandCopy` части 3 удаляются вместе с тестами, которые их проверяли, кроме удаления старых своих `worklog.cmd`.
- [ ] **Step 4: Run** — PASS; `~/.dotnet/dotnet build launcher-win/WorklogCli -c Release` без предупреждений; `npm run typecheck`.
- [ ] **Step 5: Commit** `git commit -m "Команда worklog на Windows: worklog.exe без cmd.exe, копии из папки оболочки"`

### Task 4: Окно `Worklog.exe`

**Files:**
- Create: `launcher-win/Worklog/Worklog.csproj` (`WinExe`, `UseWindowsForms`, `ApplicationIcon` `..\icon.ico`, `Microsoft.Web.WebView2` 1.0.3485.44), `launcher-win/Worklog/Program.cs`, `MainForm.cs`, `ServerStart.cs`, `Notifications.cs`, `packages.lock.json`, `launcher-win/icon.ico`, `scripts/make-ico.ts` (+ тест)

**Interfaces:**
- Consumes: `LaunchAnswer`, `WindowPlacement` (Task 1); запускальщик `content\server\program-launch-main.ts --bundled <папка>\content --shell-version <версия> --shell-bin <папка>\bin` (строка JSON в stdout, ошибка в stderr, код 1).
- Produces — обязанности окна из спеки:
  - одна копия: `Mutex` `Local\WorklogWindow`; второй запуск сигналит `EventWaitHandle` `Local\WorklogWindowShow` и выходит, первый поднимает окно (`WindowState` из свёрнутого, `Activate`);
  - запуск сервера: встроенный `node\node.exe` с аргументами через `CommandLine.Join`, `CreateNoWindow`, чтение stdout/stderr асинхронно; пока ждёт — текст «Запускаю Worklog…»; ошибка — текст stderr в окне и кнопка «Попробовать снова»; версия оболочки — `AssemblyInformationalVersion`;
  - WebView2: папка данных `%LOCALAPPDATA%\Worklog\shell\webview`; к user agent дописывается ` WorklogApp`; нет WebView2 Runtime (`WebView2RuntimeNotFoundException`) — текст «Не найден Microsoft Edge WebView2 Runtime» и ссылка на страницу загрузки Microsoft;
  - ссылки: `NavigationStarting` на чужой адрес и `NewWindowRequested` — отмена и открытие снаружи: `http(s)` — в браузере по умолчанию (`Process.Start` с `UseShellExecute=true`) или в Chrome при `links: "chrome"` (путь из трёх папок установки Chrome, иначе браузер по умолчанию); прочие схемы (`rocketchat://`, `mailto:`) — системе;
  - уведомления: как в Swift-окне — скрипт до загрузки страницы подменяет `window.Notification` (разрешение `granted`), `postMessage` в окно; окно показывает `NotifyIcon.ShowBalloonTip` (заголовок, текст), нажатие на уведомление поднимает окно;
  - заголовок от страницы (`DocumentTitleChanged`), иконка из `icon.ico`, размер и положение — `%LOCALAPPDATA%\Worklog\shell\window.txt` через `WindowPlacement` (за пределами экранов — по центру основного);
  - перезагрузка F5 / Ctrl+R — штатные клавиши WebView2 остаются включёнными; системное меню окна получает «О программе» (версия оболочки и содержимого) и «Выход»; закрытие окна завершает программу, сервер продолжает работать (как на маке).
- `scripts/make-ico.ts`: `icon.ico` из `launcher/icon.png` — размеры 16, 32, 48, 256, каждый как PNG внутри ICO; масштабирование — `sips` на маке (скрипт запускается сопровождающим, результат коммитится). Тест — заголовок ICO и число записей на поддельном масштабировании.

- [ ] **Step 1: Тест** `scripts/make-ico.test.ts` (заголовок `00 00 01 00`, 4 записи, размеры, смещения); FAIL → реализация → PASS; `node scripts/make-ico.ts` → `launcher-win/icon.ico`.
- [ ] **Step 2: Implement** окно; логика, которую можно вынести без WinForms (выбор, куда открыть ссылку: `same-origin` / `browser` / `chrome` / `system`), — в `Core/LinkTarget.cs` с тестами в `launcher-win/Tests` (FAIL → PASS).
- [ ] **Step 3: Run** `~/.dotnet/dotnet build launcher-win/Worklog -c Release` — без предупреждений; `npm run test:win-shell` — PASS.
- [ ] **Step 4: Commit** `git commit -m "Окно Worklog для Windows: WebView2, одна копия, запуск сервера, ссылки и уведомления"`

### Task 5: Сборка программы и установщик

**Files:**
- Create: `scripts/build-program-win.ts`, `scripts/build-program-win.test.ts`, `launcher-win/installer.iss`
- Modify: `scripts/fetch-node.ts` (распаковка `.zip` через `tar -xf` на всех системах; `unzip` не нужен), `scripts/fetch-node.test.ts`, `package.json` (`program:win`)

**Interfaces:**
- Produces: `npm run program:win -- <версия> [--no-installer]` →
  - папка `release/win-x64/Worklog/`: `Worklog.exe` и его библиотеки (вместе с `runtimes\win-x64\native\WebView2Loader.dll`), `node\node.exe` (закреплённая сумма `win-x64` из `worklogNodeSums`) и `node\LICENSE`, `content\` (архив содержимого без изменений, проверка версии и обязательных файлов — как в `build-program-mac.ts`), `bin\worklog.exe`, `bin\worklog-secrets.exe`;
  - сборка C# — `dotnet publish -c Release` трёх проектов с `-p:Version=<числовая версия>` и `-p:InformationalVersion=<версия>` (путь к `dotnet` — `DOTNET` или `dotnet`);
  - без `--no-installer` — `ISCC.exe` (путь `ISCC` или стандартная папка Inno Setup 6) собирает `release/Worklog-setup-win-x64.exe`; нет ISCC — ошибка с текстом, как поставить.
- `installer.iss`: `PrivilegesRequired=lowest`, `DefaultDirName={localappdata}\Programs\Worklog`, `DisableDirPage=yes`, `AppId` постоянный GUID, версия из `/DAppVersion=`, ярлыки в «Пуске» и на рабочем столе (по умолчанию включён), `CloseApplications=yes` (Restart Manager закрывает окно), запуск после установки; удаление — только папка установки (данные `%LOCALAPPDATA%\Worklog` остаются), `UninstallDisplayIcon`; языки — русский и английский; никаких упоминаний компании.

- [ ] **Step 1: Тесты** — `build-program-win.test.ts` с подставленными `fetchNode`, `publish`, `iscc`: раскладка папки, версия в аргументах `dotnet` и `ISCC`, проверка архива содержимого (нет архива, чужая версия, нет обязательных файлов — ошибки), `--no-installer` не вызывает ISCC. Текст `installer.iss`: `PrivilegesRequired=lowest`, `{localappdata}\Programs\Worklog`, нет `{app}\..`, нет удаления `{localappdata}\Worklog`. `fetch-node.test.ts`: `.zip` распаковывается `tar -xf`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS; на маке `DOTNET=~/.dotnet/dotnet npm run program:win -- 2026.12.14 --no-installer` (после `npm run content -- 2026.12.14`) собирает папку; проверить её состав.
- [ ] **Step 5: Commit** `git commit -m "Программа для Windows: сборка папки и установщик Inno Setup"`

### Task 6: Выпуск и CI для Windows

**Files:**
- Modify: `.github/workflows/release.yml`, `.github/workflows/windows-tests.yml`, `scripts/release-manifest.test.ts` (тесты текста сценариев), `server/program-links.test.ts` (настоящий скрипт PATH), `cli/…test` или `server/…test` (настоящий `worklog.exe`)

**Interfaces:**
- Produces (`release.yml`): задание `build-win` на `windows-latest` после `build`, `contents: read`, скачивает `release-files`, ставит Inno Setup через `choco install innosetup -y --no-progress` с точной версией, если `ISCC` нет; `npm run program:win -- "$VERSION"`; выкладывает `Worklog-setup-win-x64.exe` отдельным артефактом; `sign-publish` ждёт оба задания, включает установщик в `latest.json` (имя из `SHELL_FILES['win-x64']`), в пробный артефакт и в выпуск.
- Produces (`windows-tests.yml`): кроме тестов слоя — `dotnet test launcher-win/Tests`, сборка `WorklogSecrets` и `WorklogCli`, затем тесты Node с `WORKLOG_REAL_WINDOWS=1`, `WORKLOG_SECRETS_BIN`, `WORKLOG_TEST_SHIM` (путь к собранному `worklog.exe`):
  - секреты (Task 2);
  - прослойка: временная папка программы с `app\current` и `cli\worklog.ts`, который печатает `JSON.stringify(process.argv.slice(2))`, указатель на текущий `node.exe`; вызов `worklog.exe` из Node (`execFile`, без оболочки) с аргументами из Review Focus 2 → тот же массив; код выхода Node возвращается;
  - скрипт PATH части 3 на настоящем реестре: до — сохранить сырое значение `HKCU\Environment\Path` и его тип, после — восстановить в `finally`; проверить, что папка добавлена один раз, `%…%` не раскрыты, тип сохранён.

- [ ] **Step 1: Тесты текста сценариев** (задание `build-win`, хэши actions как в соседних, `sign-publish` `needs` оба, установщик в списке файлов выпуска и пробного артефакта; `windows-tests.yml` — `dotnet test`, `WORKLOG_REAL_WINDOWS`) и сами тесты на настоящий Windows (на маке — `skip` с причиной).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS (на маке настоящие тесты пропущены). Сценарии не запускать.
- [ ] **Step 5: Commit** `git commit -m "Выпуск для Windows: установщик в release.yml, настоящие проверки в windows-tests.yml"`

### Task 7: Сценарий пилота и проверка пачки

**Files:**
- Create: `docs/windows-pilot.md`
- Modify: `CLAUDE.md` (оболочка Windows, сборка, тесты), этот план («Итог пачки 4»)

- [ ] **Step 1:** `docs/windows-pilot.md` по-русски, для коллеги-программиста с агентом, без сведений о компании: что скачать, установка (SmartScreen: «Подробнее → Выполнить в любом случае»), первый запуск, окно и иконка, ссылки (браузер по умолчанию, `rocketchat://`), уведомление помидора и нажатие на него, Jira с сертификатом (секреты в Диспетчере учётных данных), поручение агенту в Windows Terminal и в PowerShell, `worklog` в PowerShell и в Git Bash (из навыка), вкладки Chrome, обновление по кнопке на выпуск-пустышку, откат при испорченном архиве, удаление; для каждого шага — что должно получиться и что прислать, если нет (`%LOCALAPPDATA%\Worklog\logs`, `worklog doctor`). Отдельный раздел — список проверок, которые ждут настоящего Windows из «Итога пачки 3» и этой пачки.
- [ ] **Step 2:** `npm test`, `npm run typecheck`, `npm run test:web`, `npm run build`, `npm run test:win-shell` (`DOTNET=~/.dotnet/dotnet`), сборка трёх проектов C# без предупреждений, `program:win --no-installer` — всё зелёное; мак вживую не сломан (`doctor` клона); `readlink ~/.local/bin/worklog` — клон.
- [ ] **Step 3:** «Итог пачки 4» в конце плана; коммит `git commit -m "План 4: сценарий пилота и итог пачки"`.

## Итог пачки 4

Сделано (`d9841c4..` коммит «План 4: сценарий пилота и итог пачки»): программа для Windows в `launcher-win/` на C# (.NET Framework 4.8, SDK закреплён `global.json`).
- Общее ядро `Core/` без Windows API: `CommandLine` (строка, которую `CommandLineToArgvW` разбирает обратно в те же аргументы), `ProgramPointer` (`worklog-program.txt`: `home=`, `node=`), `CliCommand`, `LaunchAnswer` и `LaunchFailure`, `WindowPlacement` и `ScreenFit`, `LinkTarget`, `NotifyMessage`. Тесты xunit на `net10.0` и `net48`, на маке — `-f net10.0`.
- `worklog-secrets.exe`: `get`/`set`/`delete` поверх Диспетчера учётных данных, секрет только через stdin/stdout, предел 2560 байт, значение не попадает в stderr. `WORKLOG_SECRETS_BIN` в программе на Windows по умолчанию — `<home>\bin\worklog-secrets.exe`.
- `worklog.exe` вместо `worklog.cmd`: читает указатель рядом с собой и запускает `cli/worklog.ts` из `app\current` на Node программы через `CreateProcess`, без `cmd.exe`. Запускальщик копирует обе программы из папки оболочки в `<home>\bin` и в папку команды (`--shell-bin`, при передаче — `WORKLOG_SHELL_BIN`); занятый файл переименовывается в `.old-<время>`; прежняя `worklog.cmd` уходит только после своей `worklog.exe`.
- Окно `Worklog.exe` (WinForms + WebView2): одна копия на сеанс, запуск сервера через `program-launch-main.ts` на встроенном Node, место и размер окна, ссылки `https` — в браузер по умолчанию, `mailto`, `tel`, `rocketchat`, `tg`, `msteams`, `slack`, `zoommtg` — сразу, опасные схемы — никогда, прочие — с вопросом; уведомления страницы — всплывающим сообщением у значка в области уведомлений, щелчок поднимает окно; нет WebView2 Runtime или Node — понятный текст в окне и «Попробовать снова»; «О программе» и «Выход» в системном меню.
- Сборка: `npm run program:win -- <версия> [--no-installer]` (`scripts/build-program-win.ts`): Node `win-x64` по закреплённой сумме, `dotnet publish` трёх проектов по lock-файлам, папка `release/win-x64/Worklog`, затем Inno Setup (`launcher-win/installer.iss`): установка без прав администратора в `%LOCALAPPDATA%\Programs\Worklog`, удаление данные не трогает.
- CI: в `release.yml` задание `build-win` (`windows-latest`, без секретов и npm-пакетов) собирает установщик, `sign-publish` кладёт его в `latest.json`, пробный артефакт и выпуск; в `windows-tests.yml` задание `shell` — тесты C# на обеих платформах, сборка помощников и тесты Node на настоящем Windows (`WORKLOG_REAL_WINDOWS=1`: Диспетчер учётных данных, `worklog.exe` с трудными аргументами, скрипт PATH на настоящем реестре с восстановлением).
- Сценарий пилота для коллеги на Windows — `docs/windows-pilot.md`; в `CLAUDE.md` — строки об оболочке, сборке, тестах и выпуске для Windows.

Проверено на маке:
- `npm test` 1457: 1451 пройдено, 6 пропущено — тесты настоящего Windows (`worklog.exe` — 2, реестр — 1, Диспетчер учётных данных — 3) с причиной; `npm run test:web` 700 из 700 (66 файлов), `npm run typecheck`, `npm run build` — зелёные. Было после итогового ревью пачки 3: 1414 и 700.
- `npm run test:win-shell` (`DOTNET=~/.dotnet/dotnet`, SDK 10.0.405 с `global.json`) — 280 из 280 на `net10.0`.
- Сборка `Worklog`, `WorklogCli`, `WorklogSecrets` в Release с нуля (`--no-incremental`): 0 предупреждений, 0 ошибок.
- `npm run program:win -- 2026.12.14 --no-installer` — папка `release/win-x64/Worklog` (94 МБ): `Worklog.exe`, библиотеки WebView2, `node/node.exe`, `content`, `bin/worklog.exe`, `bin/worklog-secrets.exe`. Установщик на маке не собирается (нет ISCC).
- `worklog doctor` клона — как до пачки: ошибок нет, одно предупреждение `app` («собрано из старой версии») — от правок `launcher/` пачки 2, пачка 4 его не трогала. `readlink ~/.local/bin/worklog` — `<клон>/bin/worklog`. Настоящие данные, профиль, связка ключей и порт 4317 тестами не тронуты.

Ждёт настоящего Windows:
- CI после пуша: `windows-tests.yml` (задания `layer` и `shell`) — ни одна проверка ещё не выполнялась на раннере; в первую очередь тесты C# на `net48`, P/Invoke Диспетчера учётных данных, `worklog.exe` с трудными аргументами и скрипт PATH на реестре.
- Пробный выпуск: `release.yml` вручную — `build-win` (восстановление по lock-файлам, Inno Setup через choco, ISCC, проверка версии Inno Setup) и установщик в артефакте `release-dry-run`; им же собирается установщик для пилота до первого выпуска.
- Пилот по `docs/windows-pilot.md`: установка, окно, ссылки, уведомление, Jira с сертификатом, поручение агенту, `worklog` в PowerShell и Git Bash, вкладки Chrome, обновление на выпуск-пустышку, откат при испорченном архиве, удаление; список проверок из пачек 3 и 4 — в разделе «Что ещё ждёт настоящего Windows».

Отложено (мелочи ревью, без Windows не проверить или не срочно):
- Ядро и окно: управляющие символы в пути адреса проходят экранированными; сбой в обработчике ошибок окна и `AppDomain.UnhandledException` не перехвачены; повтор во время идущего запуска ничего не делает; путь отказа долгий (10–20 с).
- Секреты: копия секрета в `MemoryStream` не обнуляется; «нет аргументов» и «слишком длинный» — один код 2.
- Команда: при убийстве `worklog.exe` Node остаётся (нет Job object, как было и у `cmd`); сообщения прослойки — в кодовой странице OEM.
- Сборка и CI: файл запускальщика проверяется только после `dotnet publish`; ошибка восстановления PATH в `finally` прячет исходную; `npm ci` в задании `shell` лишний; после удаления остаются копии в `<home>\bin` (решено оставить вместе с данными).

## После итогового ревью

Исправлено (`b7fdec7`, `003fda7`, `eafcd52`, `71b9ea1`):
- В папке команды на Windows рядом с `worklog.exe` лежит sh-обёртка `worklog` (без расширения, LF, строка-метка с папкой программы): она запускает `worklog.exe` с `MSYS_NO_PATHCONV=1` и `MSYS2_ARG_CONV_EXCL='*'`, так что Git Bash (оболочка Claude Code) не превращает аргумент `/api …` в путь Windows. Владение — по тем же правилам, что у `worklog.exe`; ставится только вместе со своей `worklog.exe`; `doctor` без неё — предупреждение. Цена: путь `/c/...`, переданный `worklog` из Git Bash, тоже не переводится.
- Обе задачи Windows ставят .NET SDK из `global.json` через `actions/setup-dotnet` по хэшу.
- Задача подписи скачивает установщик в свою папку, отдельно от архива содержимого.
- Проверка утечек не считает находкой строки `"contentHash"` в `packages.lock.json`.
- В сценарии пилота — аргумент с `/` из Git Bash и кавычки внутри аргумента из Windows PowerShell 5.1.

Проверено: `npm test` 1455 из 1462 (7 пропущены — только для настоящего Windows), `npm run test:web` 700 из 700, `npm run test:win-shell` 280 из 280, `npm run typecheck`, `npm run build`.

Решения:
- Уведомления на Windows — своё облачко в трее, не уведомления WebView2.
- Папка оболочки передаётся новому запускальщику переменной `WORKLOG_SHELL_BIN`; обновление по кнопке копии команды не трогает.
- Внешние схемы ссылок в окне: разрешённые открываются сразу, опасные (`file`, `ms-*`, `search-ms`, `javascript` и подобные) не открываются никогда, остальные — с вопросом.
- Тесты ядра оболочки — на net10.0 и net48; на маке только net10.0, на Windows CI обе.
- Сбой сборки для Windows останавливает и выпуск для мака: выпуск один на все оболочки. Цена: поломка задачи Windows задерживает исправление для мака, пока её не починят.

До первого выпуска для Windows обязательно: зелёный `windows-tests.yml` (обе задачи: ядро на net48, Диспетчер учётных данных, `worklog.exe` и обёртка с трудными аргументами, PATH в реестре) и зелёный пробный прогон `release.yml` (точное восстановление пакетов, Inno Setup, установщик в `release-dry-run` и `latest.json`).

Отложено на пилот: копия секрета в памяти `worklog-secrets.exe` не затирается; прерванная `worklog.exe` оставляет Node работать (как прежняя `.cmd`); сообщения прослойки в кодовой странице OEM на некириллических системах; второй запуск окна во время его закрытия теряется (повторный клик помогает); облачка уведомлений — второе прячет первое, в Центр уведомлений не попадают; старые файлы вне `content` остаются в папке установки; сервер может работать из `{app}\node`, если копия Node не создалась; окно не читает `WORKLOG_HOME` из файла настроек; исключение проверки утечек принимает любое base64-подобное значение.
