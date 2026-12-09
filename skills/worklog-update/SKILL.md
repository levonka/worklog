---
name: worklog-update
description: Use when the user asks to record something in Worklog, their personal tracker of work directions — an event in a direction («по сео: Олег подтвердил баг бэка»), a link or ticket («добавь к карте ссылку на BRD»), a new direction («заведи направление»), a status change («сео на тестировании», «жду девопсов по сертификату»), a todo or a colleague's request («аналитик попросил завести задачу на бэк»), a sidebar link, a description of a link («к КЭДО допиши, что там подписываю отпуска»), a colleague («Олег Смирнов — бэкенд, платежи»), who does what («кто у нас по бэку?», «что мы решали с Олегом»), an agreement with a colleague («договорились с Олегом, что…»), a colleague updated from the Rocket.Chat conversation («обнови Олега по переписке», a link to a direct chat), or «подготовь дейлик». Knowledge notes («запиши в базу») are the `worklog-notes` skill; call recordings are `worklog-calls`.
---

# Worklog: record by phrase

Worklog's folder is where `~/.local/bin/worklog` points (`readlink ~/.local/bin/worklog`); its data is the user's real work log. Write only through the CLI.

## CLI

- Always run it as `~/.local/bin/worklog <command>`: this exact path, one command per Bash call, no `cd`, no `&&` chains, so one permission rule (`Bash(~/.local/bin/worklog:*)` in Claude Code) can cover every call.
- `~/.local/bin/worklog` with no arguments prints every command and status alias. Works whether the app is open or not; an open window updates by itself.
- Never edit files under Worklog's `data/` by hand. Changing the app's code is a different job: read `CLAUDE.md` (`AGENTS.md`) in Worklog's folder first.

## Steps

1. Run `state` once per conversation (again after the user says they changed things in the app) to see directions, statuses and open todos with their ids.
2. Pick the direction. `<ref>` is a direction id, a ticket key, or part of the title («сео», «карт»). If the CLI says several match, use the id from `state`. If you cannot tell which direction the user means, ask one short question.
3. Run the commands. One phrase often means several: «жду девопсов, завёл им INFRA-2208» = `ticket add`, `dir status … wait --waiting девопсы` and an `event`.
4. Report in one line what was written. Do not ask for confirmation when the request is clear — recording must take no longer than saying the phrase.

## Phrase → command

| User says | Command |
|---|---|
| what happened in a direction | `event <ref> "<text>"` |
| a task number belongs to a direction | `ticket add <ref> <KEY>` |
| a link (BRD, Figma, MR, Swagger, Jenkins…) | `link add <ref> <url> --title "<short title>"` — the kind is detected from the URL |
| a new direction | `dir add "<title>" --ticket <KEY>... [--status S] [--waiting WHO]` |
| жду / отложено | `dir status <ref> wait\|parked [--waiting WHO]` |
| больше не жду, вернуть из отложенных | `dir unmark <ref>` |
| stage: в работе / в мерж реквесте / тестирование / ждёт релиза / готово | `dir status <ref> work\|mr\|test\|release\|done` — only for a direction whose `dir show` says `Этап: … (вручную)` |
| when a done direction was done: «промокоды сделал 9 апреля» | `dir done-at <ref> YYYY-MM-DD` — the app stamps the date itself when a direction becomes done |
| a todo, a colleague's request that can't be done right away | `todo add "<what to do>" [--dir <ref>] [--from "@Полное Имя"] [--due YYYY-MM-DD] [--time HH:MM] [--link <url>]` — `--from` without `@` for someone who is not a colleague in Worklog («девопсы») |
| a link or time for an existing todo or repeating todo: «к делу "проверить почту" добавь ссылку на почту» | `todo edit <id>` or `repeat edit <id>` (ids from `todo list` / `repeat list`) with `--link <url>` / `--no-link`, `--time HH:MM` / `--no-time`; editing an open todo made by a rule changes the rule too |
| a note for a todo, a few lines of its context: «к делу про бэк запиши: нужны поля адреса» | `todo edit <id> --note "<text>"` (`--no-note` removes it); the note goes along when the todo is given to the agent |
| something for a todo now runs on its own: «запустил ревьюер на МР Димы, отметь на фоне» | `todo edit <id> --background` (`--no-background` removes it; a done todo loses the mark) |
| a todo is done | `todo done <id>` (id from `state` or `todo list`) |
| a todo added by mistake or not needed: «дело не нужно» | `todo rm <id>` — no event; for a todo that was really done use `todo done` |
| a repeating todo: «каждый день проверять почту», «по понедельникам встреча» | `repeat add "<what to do>" --every day\|weekdays\|mon,…,sun [--dir <ref>] [--from "@Полное Имя"] [--time HH:MM] [--link <url>]` — today's todo appears at once if today is one of its days; `repeat list`, `repeat rm <id>` to stop it |
| a permanent link for the sidebar | `quicklink add "<group>" "<title>" <url> [--desc "<text>"]` — groups: Каждый день, Разработка, Дизайн и доки, Корпоративное |
| what a link is, how to log in, anything useful about it | direction link: `link desc <ref> <url> "<text>"`; sidebar link: `quicklink desc "<group>" <url> "<text>"`; `""` removes it. `link add … --desc` sets it at once |
| a colleague: «Олег Смирнов — бэкенд, платежи, ДР 14 марта» | `colleague add "Олег Смирнов" --position "Бэкенд-разработчик" --area "бэк: платежи" --birthday 03-14` (`--team`, `--contact`, `--note`); changes — `colleague edit <ref>` |
| a colleague left the company | `colleague edit <ref> --archive` — never `colleague rm`: that is only for one added by mistake |
| «какие договорённости с Олегом / по карте», a wrong agreement to fix | `agreement list [--with <ref>] [--dir <ref>] [--search <слово>]` (check it before `agreement add` to skip a repeat); `agreement edit <id> [--text] [--with]... [--date] [--dir\|--no-dir] [--link\|--no-link]` |
| «кто у нас по бэку / кто тестирует / кто делает дизайн» | `colleague list --search <word>`; answer in one or two lines with names and positions |
| «что мы решали с Олегом», «когда созванивались с Мариной» | `colleague show <ref>` (the last ten entries; `--json` for all); answer briefly from it |
| an agreement with a colleague, in a chat or anywhere: «договорились с Олегом, что 409 показываем как „повторите позже“» | `agreement add "<what was agreed>" --with "<Полное Имя>"... [--dir <ref>] [--date YYYY-MM-DD] [--link <url of the message>]` — only to remember, it has no state of being done |
| a colleague from the chat: «добавь Веру, логин в чате vera.k» | `colleague add [<name>] --from-chat <логин или фамилия>` (a surname or a name is looked up in the chat; several found — the error lists their logins) — name, position, team and the link to the conversation come from the chat profile; `colleague edit <ref> --from-chat <логин>` fills only what is empty; a switched-off chat account puts the card in the archive, as the output says |
| «обнови коллегу по переписке», a link to a direct chat | see «Rocket.Chat conversation» below |
| «разбери новые переписки», «у кого новые сообщения» | `chat unread --mark-read` — every colleague's new messages in one file, a section `=== @Имя · ссылка ===` each; handle each section as in «Rocket.Chat conversation» steps 2–4; «Без карточки» — `colleague add --from-chat <логин>` (skip bots) |
| «разбери все личные чаты» | `chat list` — every direct conversation with messages: login, count, date of the last one, the colleague whose card links it and «есть непрочитанное»; «нет карточки» — `colleague add --from-chat <логин>` (skip bots), then each one as in «Rocket.Chat conversation» |
| the agent's work in this session is finished (the starting prompt names the run id) | `agent done <id>`; `agent list` shows the running ones |
| «подготовь дейлик» | see below |

- A status change and a finished todo write their own event: do not add a second event that says the same.
- The stage of a direction with tickets in the company profile's projects comes from Jira (`dir show` says `Этап: … (Jira)`). When the user names a stage for it («сео на тестировании»), change nothing and answer in one line: «этап берётся из Jira, сейчас: <этап>». «Жду» and «Отложено» work for every direction.
- A link description replaces the old one: to add a line, read the current text first (`dir show <ref>` or `state --json`) and send the whole new text. It is for the user only, not the daily: write it as a short reference («Кадровый ЭДО: отпуска, справки, подпись документов. Вход — корпоративный логин»), never put passwords in it.
- Do not invent facts, names or numbers the user did not give; take URLs and keys only from the user or the open conversation.

## Colleagues and mentions

- Before writing any text about people, run `colleague list --json` once per conversation.
- A colleague in a text is written as `@Полное Имя` in the nominative, exactly as in the list, and the sentence is built so the nominative reads right in the daily («@Олег Смирнов подтвердил…», «созвонился, @Олег Смирнов…»): «Обсудил с @Олег Смирнов формат статуса», `--from "@Марина Соколова"`, `dir status <ref> wait --waiting "@Олег Смирнов"`. Turn the user's form («с Олегом», «Марине», «от Олега») into it yourself; the app shows it as a name chip and links it to the colleague's card. A full name declined to fit the sentence also works when it is clearly one colleague: «Обсудил с @Олегом Смирновым формат» keeps «Олегом Смирновым» in the text and links it; a first name alone («@Олегу») still has to be the full name.
- Two colleagues fit the name — ask which one. Nobody fits — say so and offer to add them (`colleague add`), then write. A name without `@` stays plain text, and so does `@word` like no colleague (`@angular/core`); a declined or partial name of a colleague is refused with the candidates — rewrite it as `@Полное Имя`.
- The CLI prints mentions as `@Полное Имя`; text read with `show` can be sent back as it is.

## Rocket.Chat conversation

For «обнови Олега по переписке» or a link to a conversation.

1. `chat history <коллега> --mark-read` — one call: it writes the conversation to a file and moves the colleague's «прочитано до» mark. Without `--since` it reads only what is after the mark; for a link (`chat history <ссылка>`) it reads everything and moves nothing; a link to a message (`…?msg=<id>`, a thread in a channel) reads only that thread. It prints `Переписка: <файл>`, the count and dates, `Ссылка на сообщение: <ссылка>?msg=<id>` and `Без карточки: Имя (логин), …` — people who wrote or were quoted and have no card: add each with `colleague add --from-chat <логин>` (a bot or a service account excepted), then mention them as `@Полное Имя`. «Новых сообщений нет» — say so and stop.
   - The colleague has no link to the conversation — `colleague edit <ref> --from-chat <логин>` (the colleague's login in the chat: the part after `/direct/` in a link to their conversation, or from their profile; ask the user if it is unknown) or `--chat <ссылка>`, then again.
   - «Чат не подключён» — say it in one line: the «Интеграции» page in the Worklog window takes the chat's address, the user id and the personal token (аватар → «Учетная запись» → «Токены для личного доступа» → «Добавить»; the user id is shown together with the token). Never ask for the token in the conversation.
2. Read the whole file (the `Read` tool, in parts when it is large). Lines are `YYYY-MM-DD HH:MM Имя Фамилия [<id сообщения>]: текст`; `> имя [<id>]: текст` is a quote (the id is the quoted message, good for `--link` of an agreement settled in it), `↳` an answer in a thread, `[реакция :+1: логин]` a reaction (an approval is often only that).
3. Write what you found: `colleague edit <ref>` with `--note-append "<one line>"` (it appends; to fix a wrong line, send the whole corrected note with `--note`), `--position` and `--area-add` only when the conversation says so. `--area-add` adds an area to the list (repeats are skipped); `--area` replaces the whole list. Do not repeat what the card already says (`colleague show <ref>`).
4. Agreements: `agreement list --with <ref>` first (skip what is already there), then `agreement add "<text>" --with "<Полное Имя>" --date <date of the message> --link "<ссылка>?msg=<id>"` for the message where it was settled; `--dir <ref>` when it belongs to a direction. Only what was really agreed.
5. If processing breaks midway, read the same file again (its path was printed) or call `chat history <коллега> --since YYYY-MM-DD`; do not run `--mark-read` again for the same period.
6. Never write passwords, tokens, keys or logins of test accounts seen in the conversation anywhere in Worklog. Notes and agreements are the user's own words, no mention of AI, Claude or an agent.
7. Report in one or two lines: how many messages, what was added to the card, which agreements.

## Event texts

Events go into the daily report the user reads to their manager. Hard rules:
- First person singular, past or present tense, as the user would say it: «@Олег Соколов подтвердил: это баг бэка, договорились завести задачу на фикс», «Создал задачу девопсам через их дашборд (INFRA-2208), жду реакции».
- Never mention AI, Claude, an agent, a session or generation — the work is the user's own.
- One or two short sentences, no Markdown. Keep the user's own wording when it is already fine; add ticket keys when they matter.
- Text that starts with `-` goes after `--`: `event <ref> -- "-5 багов"`.

## «Подготовь дейлик»

1. Run `daily show`: the period, the current daily text (the app's draft — the template from events, or the session summary if the user built it) and whom the user is waiting for.
2. If this conversation contains work that is not in the text, offer to record it as events first; after recording, run `daily show` again. If the user already edited the text in the app, it is not rebuilt: say that the app shows «появились новые события — пересобрать?».
3. Show the text as it is. For a fuller version from all sessions, the user presses «✦ Собрать из сессий» on the Дейлик screen. Editing the text and «Дейлик прошёл» happen in the app.
