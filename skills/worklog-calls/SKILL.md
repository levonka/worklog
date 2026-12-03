---
name: worklog-calls
description: Use when the user gives a call recording or asks to record a call or meeting in Worklog — «разбери созвон ~/Movies/2026-12-01 15.00.mov», «запиши созвон с Олегом», «вот запись созвона», a video file of a call or a link to a recording in Kontur Talk (…/recordings/<id>) in the conversation — or asks what was decided on calls («что решали про кэш», «что обещал Олег на планёрке»).
---

# Worklog: record a call

A call in Worklog is a record with blocks: title, when, participants (colleagues) and guests, directions, «меня не было», «О чём говорили», «Что касается меня», «Обещали», «Темы» with timecodes, «Договорились», «Не решили», «На следующий раз», the recording path, frames of the shared screen and the transcript. It shows on the «Созвоны» page, in the feed of each of its directions and in the history of every participant. Calls with the same title are a series.

Run the CLI exactly as `~/.local/bin/worklog <command>`, one command per Bash call, no `cd`. Never edit files under Worklog's `data/` by hand. Nothing is written before the user confirms the draft.

## From a Kontur Talk recording

A link `https://<space>/recordings/<id>` is a recording in Kontur Talk. Talk has already transcribed it with every speaker's name and split it into chapters — better than `call transcribe`, so use it instead of the video.

1. `call talk <link>` prints the title, the start, the length, the participants, the chapters as `[мм:сс] Заголовок — текст` and a transcript file with lines `[чч:мм:сс] Имя Фамилия: текст`.
   - «Толк не подключён» — say so in one line: the «Интеграции» page in the Worklog window takes the address of the space and the personal key (Толк → аватар → Настройки → API ключи → «Выпустить ключ»). Never ask for the key in the chat. Meanwhile the user can download the transcript in Talk («Скачать» → «Транскрипция») and give you the file: `call add --transcript <that file>` turns it into the same lines with names.
   - «Толк ещё не готов» — the transcript is still being made; say so and offer to come back later.
2. Read the transcript, then continue from step 4 below. The names are the speakers': match them to `colleague list --json`, the authors of promises are known for sure. The chapters are a draft of «Темы»: shorten them to the user's words, keep their timecodes. No frames: Talk keeps the video.
3. Write with `--recording <link>` (the «▶ Запись» button opens it in the browser) and `--transcript <the file from call talk>`.

## From a recording

1. Find the file. A recording dropped into the chat may arrive only as an icon: look for the newest video in `~/Movies` and `~/Downloads` by the time the user names, and ask if unsure.
2. `call transcribe <video>` — the sound to text on this machine, lines `[чч:мм:сс] текст`. It takes about a minute per ten minutes of recording: run it in the background if you can and tell the user it is running. It prints the transcript file and the length.
   - «Расшифровка не подключена» — say so in one line and offer to connect it: the «Интеграции» page in the Worklog window, or the phrase «подключи расшифровку созвонов в worklog» (the `worklog-setup` skill). Connecting installs programs and downloads a model of several hundred megabytes, so it is the user's choice; meanwhile ask for the text or a short retelling instead.
3. While it runs: `call frames <video>` — up to 30 candidate frames, one per picture the screen settled on, with timecodes, in a temporary folder. Look at the pictures and keep the moments where the shared screen shows a diagram, code, a document or a board — never faces; at most 8, each with a short caption. Without ffmpeg it answers with an error: write the call without frames.
4. Read the transcript, then `colleague list --json`, `state` and `note list`. Whisper sometimes writes lines on silence that were never said («Субтитры создавал…», «Продолжение следует…», «Спасибо за просмотр»): ignore them.
5. Title and series: ask for the title or take it from the file name («Планёрка платежей 01.12.26» → «Планёрка платежей»). `call list --search "<title>"` also finds calls that only mention the words, so keep the ones whose title is the same, ignoring case; read the latest with `call show <id>` and mark in the draft which of its «На следующий раз» lines were discussed.
6. Show a draft and wait for the user's corrections:
   - title, date and time (from the file name or its time), length;
   - «меня не было» — when the user says so or gives someone else's recording; if unclear, ask; it is a separate line of the draft;
   - participants — by how people address each other and what they say, matched to the colleague list; anyone you cannot tell — ask. Someone who is not a colleague and not worth one (a contractor, a person from another company) is a guest; a guest already seen on other calls — offer `colleague add`;
   - directions — every direction the call was about (several are fine);
   - «О чём говорили» — two or three sentences;
   - «Что касается меня» — what touches the user's directions, open todos and knowledge notes, or what they were asked about; short lines;
   - «Обещали» — only promises said explicitly («подготовлю», «уточню», «пришлю») whose result the user waits for: made to the user, about the user's directions, or blocking the user's work. Promises between colleagues that do not concern the user stay in «Темы» as text;
   - «Темы» — one line per topic: `[мм:сс] Заголовок — текст`, the timecode of where the topic starts in the transcript;
   - «Договорились», «Не решили», «На следующий раз» — short lines, one each;
   - frames — the chosen moments with captions;
   - todos for the user — «от @Полное Имя: <what to do>»; only what the user was asked to do or promised themselves.
   Do not invent anything the recording does not say; when unsure, mark it with «?» in the draft.
7. After the user confirms, write:
   - `call add --with "<Полное Имя>"... [--guest "<Имя>"]... --at "YYYY-MM-DD HH:MM" [--duration <min>] [--title "<название>"] [--absent] [--dir <ref>]... --summary "<о чём говорили>" [--for-me "<line>"]... [--promise "@<Полное Имя>: <что>"]... [--topic "[мм:сс] <Заголовок> — <текст>"]... [--outcome "<line>"]... [--open "<line>"]... [--next "<line>"]... [--recording <video>] [--frame "<file>@<мм:сс> <подпись>"]... --transcript <transcript file>` — it prints the call id. A guest's promise is `--promise "<Имя>: <что>"`. The frame file is a path from `call frames`; a path with spaces is fine;
   - each accepted todo: `todo add "<what to do>" --from "@<Полное Имя>" [--dir <ref>] --call <call id>`.
8. Report in one line what was written.

## Without a recording

«Запиши созвон с Олегом: обсудили X, договорились Y» — the same draft from the user's words (no transcript, no frames), then `call add` without `--transcript`. A short agreement outside a call is `agreement add` (the `worklog-update` skill).

## Changing a call

`call show <id>` prints every block in the form `call add` takes, promises numbered. `call edit <id>` takes the same flags: a list flag replaces the whole list, `--no-<field>` clears it; frames are the exception — `--frame` adds to the frames already there, so to change them run `call edit <id> --no-frame` first and then `call edit <id> --frame …` with the full set; `--promise-done N` / `--promise-undo N` mark a promise, `--read` / `--unread` the reading of a call the user missed. «Олег прислал схему» — find the call with `call list --promises`, then `call edit <id> --promise-done N`.

## What was decided

«Что решали про кэш», «что обещал Олег» — `call list --search "<word>"` (titles, people, every block and the transcript), then `call show <id>` for the found calls; answer with the call's date and title.

## Texts

Every block is the user's notes: first person singular where it matters, colleagues as `@Полное Имя`, no words about AI, an agent or a session.
