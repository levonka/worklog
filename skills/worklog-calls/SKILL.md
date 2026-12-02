---
name: worklog-calls
description: Use when the user gives a call recording or asks to record a call or meeting in Worklog — «разбери созвон ~/Movies/2026-12-01 15.00.mov», «запиши созвон с Олегом», «вот запись созвона», a video file of a call in the conversation.
---

# Worklog: record a call

A call in Worklog is a record: when, with whom (colleagues), the direction, what was discussed, the outcomes and the transcript. It shows in the history of every participant and in the direction's feed. Run the CLI exactly as `~/.local/bin/worklog <command>`, one command per Bash call, no `cd`. Never edit files under Worklog's `data/` by hand. Nothing is written before the user confirms the draft.

## From a recording

1. Find the file. A recording dropped into the chat may arrive only as an icon: look for the newest video in `~/Movies` by the time the user names, and ask if unsure.
2. `call transcribe <video>` — the sound to text on this machine. It takes about a minute per ten minutes of recording: run it in the background if you can and tell the user it is running. It prints the transcript file and the length.
   - «Расшифровка не подключена» — say so in one line and offer to connect it: the «Интеграции» page in the Worklog window, or the phrase «подключи расшифровку созвонов в worklog» (the `worklog-setup` skill). Connecting installs programs and downloads a model of several hundred megabytes, so it is the user's choice; meanwhile ask for the text or a short retelling instead.
3. Read the transcript, then `colleague list --json` and `state`. On silence whisper sometimes writes lines that were never said («Субтитры создавал…», «Продолжение следует…», «Спасибо за просмотр»): ignore them.
4. Show a draft and wait for the user's corrections:
   - date and time (from the file name or its time), length;
   - participants — by how people address each other and what they say, matched to the colleague list; anyone you cannot tell — ask; someone not in the list — offer `colleague add`;
   - the direction, if the call was about one;
   - «О чём говорили» — two or three sentences;
   - «Договорились» — short lines, one decision each;
   - todos for the user — «от @Полное Имя: <what to do>»; only what the user was asked to do or promised.
   Do not invent anything the recording does not say; when unsure, mark it with «?» in the draft.
5. After the user confirms, write:
   - `call add --with "<Полное Имя>"... --at "YYYY-MM-DD HH:MM" [--duration <min>] [--dir <ref>] --summary "<о чём говорили>" --outcome "<line>"... --transcript <transcript file>` — it prints the call id;
   - each accepted todo: `todo add "<what to do>" --from "@<Полное Имя>" [--dir <ref>] --call <call id>`.
6. Report in one line what was written.

## Without a recording

«Запиши созвон с Олегом: обсудили X, договорились Y» — the same draft from the user's words (no transcript), then `call add` without `--transcript`. A short agreement outside a call is `agreement add` (the `worklog-update` skill).

## Texts

Summary and outcomes are the user's notes: first person singular where it matters, colleagues as `@Полное Имя`, no words about AI, an agent or a session.
