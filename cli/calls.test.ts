import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Call } from '../shared/model.ts';
import { Store } from '../server/store.ts';
import type { TranscribeRunner } from '../server/transcribe.ts';
import { runCli } from './commands.ts';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-cli-calls-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const TRANSCRIBE = { whisperBin: undefined, model: undefined, lang: 'ru', ffmpegBin: 'ffmpeg', tmpDir: tmpdir() };
const writeOutput: TranscribeRunner = async (_bin, args) => {
  await writeFile(args[args.length - 2], 'jpg');
};

async function run(dataDir: string, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return runCli(args, { dataDir, transcribe: TRANSCRIBE, transcribeRun: writeOutput });
}

async function ok(dataDir: string, ...args: string[]): Promise<string> {
  const result = await run(dataDir, ...args);
  assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function parsed<T>(text: string): T {
  return JSON.parse(text);
}

async function setup(t: TestContext): Promise<{ dataDir: string; oleg: string; map: string; promo: string; shot: string }> {
  const dataDir = await tempDir(t);
  const oleg = await ok(dataDir, 'colleague', 'add', 'Олег Смирнов');
  const map = await ok(dataDir, 'dir', 'add', 'Карта пунктов');
  const promo = await ok(dataDir, 'dir', 'add', 'Промокоды');
  const shot = path.join(dataDir, 'shot.png');
  await writeFile(shot, 'png');
  return { dataDir, oleg, map, promo, shot };
}

test('call add: гость без --with, никого — ошибка', async t => {
  const { dataDir } = await setup(t);
  assert.match(await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00'), /^[0-9a-z]+$/);
  const nobody = await run(dataDir, 'call', 'add', '--at', '2026-12-01 15:00');
  assert.equal(nobody.code, 1);
  assert.match(nobody.stderr, /--with или --guest/);
});

test('call add со всеми блоками, show по разделам', async t => {
  const { dataDir, oleg, map, promo, shot } = await setup(t);
  const id = await ok(
    dataDir, 'call', 'add', '--with', 'Олег Смирнов', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--duration', '90',
    '--title', 'Планёрка', '--absent', '--dir', map, '--dir', promo, '--summary', 'обзор',
    '--for-me', 'поменять кэш', '--topic', '[06:46] Склад — остатки', '--topic', 'Разное',
    '--promise', '@Олег Смирнов: схема старта', '--promise', 'Пётр: макет',
    '--outcome', 'релиз в среду', '--open', 'кто платит', '--next', 'бюджет',
    '--recording', '/tmp/call.mov', '--frame', `${shot}@24:30 схема старта`,
  );
  const call = parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json'));
  assert.equal(call.title, 'Планёрка');
  assert.equal(call.attended, false);
  assert.deepEqual(call.participantIds, [oleg]);
  assert.deepEqual(call.guests, ['Пётр']);
  assert.deepEqual(call.directionIds, [map, promo]);
  assert.deepEqual(call.forMe, ['поменять кэш']);
  assert.deepEqual(call.topics, [{ title: 'Склад', at: 406, text: 'остатки' }, { title: 'Разное', text: '' }]);
  assert.deepEqual(call.promises.map(p => [p.colleagueId, p.guest, p.text]), [[oleg, undefined, 'схема старта'], [undefined, 'Пётр', 'макет']]);
  assert.deepEqual([call.outcomes, call.open, call.next], [['релиз в среду'], ['кто платит'], ['бюджет']]);
  assert.equal(call.recording, '/tmp/call.mov');
  assert.equal(call.frames.length, 1);
  assert.equal(call.frames[0].at, 1470);
  assert.equal(call.frames[0].caption, 'схема старта');
  await access(path.join(dataDir, 'calls', id, call.frames[0].file));

  const text = await ok(dataDir, 'call', 'show', id);
  const order = ['О чём говорили:', 'Касается меня:', 'Темы:', 'Обещали:', 'Договорились:', 'Не решили:', 'На следующий раз:', 'Запись:', 'Кадры:'];
  const positions = order.map(head => text.indexOf(head));
  assert.ok(positions.every(p => p > 0), text);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
  assert.match(text, /Планёрка · .* · Олег Смирнов, Пётр \(гость\) · Карта пунктов, Промокоды · меня не было · не прочитано/);
  assert.match(text, /  \[06:46\] Склад — остатки/);
  assert.match(text, /  1\. ☐ @Олег Смирнов: схема старта\n  2\. ☐ Пётр: макет/);
  assert.match(text, /  \[24:30\] .+\.jpg — схема старта/);
});

test('call show: пустых разделов нет; неверная тема — ошибка с примером', async t => {
  const { dataDir } = await setup(t);
  const id = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00');
  assert.doesNotMatch(await ok(dataDir, 'call', 'show', id), /Темы:|Обещали:|Кадры:|Касается меня:/);
  const bad = await run(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--topic', '[7:99] X');
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /\[мм:сс\] Заголовок — текст/);
});

test('call edit: выполнено сохраняется при замене, прочитано, конфликт флагов', async t => {
  const { dataDir } = await setup(t);
  const id = await ok(dataDir, 'call', 'add', '--with', 'Олег Смирнов', '--at', '2026-12-01 15:00', '--absent', '--promise', '@Олег Смирнов: схема');
  await ok(dataDir, 'call', 'edit', id, '--promise-done', '1');
  assert.match(await ok(dataDir, 'call', 'show', id), /1\. ☑ @Олег Смирнов: схема/);
  await ok(dataDir, 'call', 'edit', id, '--promise', '@Олег Смирнов: схема', '--promise', 'Пётр: макет');
  const shown = await ok(dataDir, 'call', 'show', id);
  assert.match(shown, /1\. ☑ @Олег Смирнов: схема\n  2\. ☐ Пётр: макет/);
  assert.match(await ok(dataDir, 'call', 'list', '--unread'), new RegExp(id));
  await ok(dataDir, 'call', 'edit', id, '--read');
  assert.equal(await ok(dataDir, 'call', 'list', '--unread'), 'Созвонов нет');
  const both = await run(dataDir, 'call', 'edit', id, '--title', 'X', '--no-title');
  assert.equal(both.code, 1);
  assert.match(both.stderr, /Нельзя одновременно/);
  await ok(dataDir, 'call', 'edit', id, '--no-promise');
  assert.deepEqual(parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json')).promises, []);
});

test('call list: поиск по расшифровке и темам, фильтр обещаний', async t => {
  const { dataDir } = await setup(t);
  const transcript = path.join(dataDir, 't.txt');
  await writeFile(transcript, '[00:01:00] говорили про ёлки\n');
  const withTalk = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--title', 'Ёлки', '--transcript', transcript);
  const withTopic = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-02 15:00', '--topic', 'Склад — остатки', '--promise', 'Пётр: макет');
  assert.match(await ok(dataDir, 'call', 'list', '--search', 'ёлки'), new RegExp(`^${withTalk} · 01\\.12 15:00 · Ёлки`));
  assert.match(await ok(dataDir, 'call', 'list', '--search', 'остатки'), new RegExp(`^${withTopic} `));
  assert.match(await ok(dataDir, 'call', 'list', '--promises'), new RegExp(`^${withTopic} .* · ждём: 1$`));
  assert.equal((await ok(dataDir, 'call', 'list')).split('\n')[0].split(' ')[0], withTopic);
});

test('todo: заметка при создании, привязка к созвону и снятие', async t => {
  const { dataDir } = await setup(t);
  const call = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00');
  const todo = await ok(dataDir, 'todo', 'add', 'прочесть', '--note', 'контекст');
  const stored = async (): Promise<{ note?: string; callId?: string } | undefined> => (await new Store(dataDir).read()).todos.find(t => t.id === todo);
  assert.equal((await stored())?.note, 'контекст');
  await ok(dataDir, 'todo', 'edit', todo, '--call', call);
  assert.equal((await stored())?.callId, call);
  await ok(dataDir, 'todo', 'edit', todo, '--no-call');
  assert.equal((await stored())?.callId, undefined);
});

test('call frames: без видео — понятная ошибка', async t => {
  const { dataDir } = await setup(t);
  const missing = await run(dataDir, 'call', 'frames', path.join(dataDir, 'nope.mov'));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Нет файла/);
});

test('call add: неудачный кадр — созвон не записан', async t => {
  const { dataDir } = await setup(t);
  const failed = await run(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--frame', path.join(dataDir, 'nope.png'));
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /Нет файла/);
  assert.equal(await ok(dataDir, 'call', 'list'), 'Созвонов нет');
});

test('call edit: ошибка проверки — ничего не записано', async t => {
  const { dataDir } = await setup(t);
  const id = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--title', 'Старое', '--promise', 'Пётр: макет');
  const read = await run(dataDir, 'call', 'edit', id, '--title', 'Новое', '--read');
  assert.equal(read.code, 1);
  assert.match(read.stderr, /всегда прочитан/);
  const mixed = await run(dataDir, 'call', 'edit', id, '--title', 'Новое', '--promise', 'Пётр: x', '--promise-done', '1');
  assert.equal(mixed.code, 1);
  assert.match(mixed.stderr, /--promise-done/);
  const call = parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json'));
  assert.equal(call.title, 'Старое');
  assert.deepEqual(call.promises.map(p => p.text), ['макет']);
  await ok(dataDir, 'call', 'edit', id, '--absent', '--read');
  assert.ok(parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json')).readAt !== undefined);
});

test('call add: путь кадра с пробелами и таймкодом', async t => {
  const { dataDir } = await setup(t);
  const shot = path.join(dataDir, 'Снимок экрана 2026-12-01 в 10.00.00.png');
  await writeFile(shot, 'png');
  const id = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--frame', `${shot}@01:20 схема старта`, '--frame', shot);
  const call = parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json'));
  assert.deepEqual(call.frames.map(f => [f.at, f.caption]), [[80, 'схема старта'], [undefined, '']]);
});

test('call add: пустой путь записи — ошибка', async t => {
  const { dataDir } = await setup(t);
  const empty = await run(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--recording', '');
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /Пустой путь записи/);
});

test('call show --transcript: обрывки расшифровки — абзацами', async t => {
  const { dataDir } = await setup(t);
  const transcript = path.join(dataDir, 't.txt');
  await writeFile(transcript, '[00:01:00] Ну, то есть,\n[00:01:01] есть понимание.\n');
  const id = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--transcript', transcript);
  assert.match(await ok(dataDir, 'call', 'show', id, '--transcript'), /\[00:01:00\] Ну, то есть, есть понимание\.$/);
});

test('call add и call edit: транскрипция Толка — реплики с именами', async t => {
  const { dataDir } = await setup(t);
  const talk = path.join(dataDir, 'talk.txt');
  await writeFile(talk, 'Транскрипция записи "Планёрка" 1 декабря 2026 г\n00:00:02\tОлег Смирнов\tНачнём со схемы.\n00:00:09\tПётр\tДа.\n');
  const id = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--transcript', talk);
  assert.equal(parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json', '--transcript')).transcript, '[00:00:02] Олег Смирнов: Начнём со схемы.\n[00:00:09] Пётр: Да.');
  const other = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-02 15:00');
  await ok(dataDir, 'call', 'edit', other, '--transcript', talk);
  assert.match(parsed<Call>(await ok(dataDir, 'call', 'show', other, '--json', '--transcript')).transcript, /^\[00:00:02\] Олег Смирнов: /);
});

test('call talk: черновик из Толка и файл расшифровки, без ключа — подсказка', async t => {
  const { dataDir } = await setup(t);
  const link = 'https://talk.example.com/recordings/AbC123xyz';
  const answers: Record<string, string> = {
    '/api/recordings/AbC123xyz': JSON.stringify({ title: 'Планёрка', createdDate: new Date(2026, 11, 1, 12, 0).toISOString(), duration: 1800, participants: [{ userInfo: { firstname: 'Олег', surname: 'Смирнов' } }], transcription: { status: 'complete' } }),
    '/api/recordings/v2/AbC123xyz/summary': JSON.stringify({ shortSummaryV2: { status: 'success', chunks: [{ type: 'briefsummaryWithHighlights', timestamp: 65, text: JSON.stringify({ headline: 'Склад', summary: 'остатки' }) }] } }),
    '/api/recordings/AbC123xyz/transcript/file?type=Text': 'Транскрипция\n00:01:05\tОлег Смирнов\tНачнём.\n',
  };
  const talkFetch = async (url: string): Promise<{ status: number; text(): Promise<string> }> => {
    const body = answers[url.replace('https://talk.example.com', '')];
    return { status: body === undefined ? 404 : 200, text: async () => body ?? '' };
  };
  const env = { dataDir, transcribe: { ...TRANSCRIBE, tmpDir: dataDir }, talkFetch, talkToken: async () => 'talkusr.secret', talkOrigin: 'https://talk.example.com' };
  const result = await runCli(['call', 'talk', link], env);
  assert.equal(result.code, 0, result.stderr);
  const out = result.stdout;
  assert.match(out, /^Название: Планёрка$/m);
  assert.match(out, /^Начало: 2026-12-01 12:00$/m);
  assert.match(out, /^Длительность: 30 мин$/m);
  assert.match(out, /^Участники: Олег Смирнов$/m);
  assert.match(out, /^ {2}\[01:05\] Склад — остатки$/m);
  const file = /^Расшифровка: (\S+) /m.exec(out)?.[1];
  assert.ok(file !== undefined, out);
  assert.equal(await readFile(file, 'utf8'), '[00:01:05] Олег Смирнов: Начнём.');
  const noKey = await runCli(['call', 'talk', link], { ...env, talkToken: async () => null });
  assert.equal(noKey.code, 1);
  assert.match(noKey.stderr, /Толк не подключён/);
  const noSpace = await runCli(['call', 'talk', link], { ...env, talkOrigin: null });
  assert.match(noSpace.stderr, /Толк не подключён/);
  const otherSpace = await runCli(['call', 'talk', 'https://other.example.com/recordings/AbC123xyz'], env);
  assert.match(otherSpace.stderr, /ссылка на запись Толка: https:\/\/talk\.example\.com/);
});

test('call add: запись — ссылкой на Толк остаётся ссылкой', async t => {
  const { dataDir } = await setup(t);
  const id = await ok(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--recording', 'https://talk.example.com/recordings/AbC123xyz');
  assert.equal(parsed<Call>(await ok(dataDir, 'call', 'show', id, '--json')).recording, 'https://talk.example.com/recordings/AbC123xyz');
});

test('call add: нет файла кадра с пробелами в пути — ошибка называет весь путь', async t => {
  const { dataDir } = await setup(t);
  const missing = path.join(dataDir, 'Снимок экрана 1.png');
  const failed = await run(dataDir, 'call', 'add', '--guest', 'Пётр', '--at', '2026-12-01 15:00', '--frame', `${missing}@01:20 схема`);
  assert.equal(failed.code, 1);
  assert.ok(failed.stderr.includes(`Нет файла: ${missing}`), failed.stderr);
});
