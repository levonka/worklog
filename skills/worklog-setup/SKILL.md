---
name: worklog-setup
description: Use when the user asks to install, finish installing, update, re-check, repair or remove Worklog, to update its company profile, or to connect, repair or remove a Worklog integration — «обнови worklog», «обнови профиль worklog», «продолжи установку worklog», «worklog не работает», «проверь worklog», «удали worklog», «переведи worklog на программу», «удали старую копию worklog», «подключи расшифровку созвонов в worklog», «подключи второго агента в worklog», «подключи jira в worklog», «подключи толк в worklog», «подключи rocket.chat в worklog», «подключи jenkins в worklog», «перепакуй сертификат jira для worklog», «удали расшифровку созвонов из worklog», «поменяй редактор в worklog».
---

# Worklog: install, update, repair

1. Find Worklog: `~/.local/bin/worklog where --json` (on Windows in PowerShell: `worklog where --json`, else `& "$HOME\.local\bin\worklog.exe" where --json`) gives `mode` (`clone` or `program`), `root`, `home`, `data` and `install`, the path to `INSTALL.md`. No such command: for «переведи worklog на программу» or «продолжи установку worklog», if `~/Applications/Worklog (клон).app` exists, a move to the program stopped halfway. The clone is `plutil -extract WorklogRoot raw -o - "$HOME/Applications/Worklog (клон).app/Contents/Info.plist"`; read `<clone>/INSTALL.md` and continue «Move to the program» from step 6. For any other request, or without that app, ask the user where Worklog lies.
2. Read the `INSTALL.md` at `install` — its «Rules» first, then the section for the request:
   - «продолжи установку worklog», «установи worklog» — «Install», from the first step whose `doctor` checks do not pass;
   - «обнови worklog» — «Update Worklog»;
   - «обнови профиль worklog» — «Update the profile»;
   - «подключи / почини / отключи / удали <интеграцию> в worklog», «перепакуй сертификат jira», терминал, редактор, Jira вкл/выкл — «Integrations»;
   - «worklog не работает», «проверь worklog» — «Worklog does not work»;
   - «удали worklog» — «Uninstall»;
   - «переведи worklog на программу» — «Move to the program»; «удали старую копию worklog» — «Remove the old copy» in that section.
3. Do what the section says. Run the CLI as `~/.local/bin/worklog <command>` (on Windows in PowerShell: `worklog <command>`, else `& "$HOME\.local\bin\worklog.exe" <command>`), one command per call. Talk to the user in Russian.
