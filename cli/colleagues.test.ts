import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Call, Colleague, ColleagueHistoryEntry, Direction, WorklogState } from '../shared/model.ts';
import { localDate } from '../shared/model.ts';
import { Store } from '../server/store.ts';
import { runCli } from './commands.ts';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-cli-colleagues-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function ok(dataDir: string, ...args: string[]): Promise<string> {
  const result = await runCli(args, { dataDir });
  assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function parsed<T>(text: string): T {
  return JSON.parse(text);
}

async function withPeople(t: TestContext): Promise<{ dataDir: string; oleg: string; marina: string; direction: string }> {
  const dataDir = await tempDir(t);
  const oleg = await ok(dataDir, 'colleague', 'add', 'Олег Смирнов', '--position', 'Бэкенд-разработчик', '--area', 'бэк: платежи', '--birthday', '03-14');
  const marina = await ok(dataDir, 'colleague', 'add', 'Марина Соколова', '--position', 'QA', '--area', 'тестирование');
  const direction = await ok(dataDir, 'dir', 'add', 'Карта пунктов');
  return { dataDir, oleg, marina, direction };
}

test('colleague add/list: поиск, архив, день рождения', async t => {
  const { dataDir, oleg, marina } = await withPeople(t);
  assert.match(oleg, /^[0-9a-z]+$/);
  assert.equal(await ok(dataDir, 'colleague', 'list', '--search', 'бэк'), `${oleg}  Олег Смирнов · Бэкенд-разработчик · бэк: платежи`);
  const today = localDate(new Date()).slice(5);
  await ok(dataDir, 'colleague', 'edit', 'Марина', '--birthday', today);
  assert.match(await ok(dataDir, 'colleague', 'list', '--search', 'QA'), /· 🎂 сегодня$/);
  await ok(dataDir, 'colleague', 'edit', marina, '--archive');
  assert.equal(await ok(dataDir, 'colleague', 'list', '--search', 'тест'), `${marina}  Марина Соколова · QA · тестирование · в архиве`);
  assert.equal(parsed<Colleague[]>(await ok(dataDir, 'colleague', 'list', '--json')).at(-1)?.id, marina);
  assert.equal(await ok(dataDir, 'colleague', 'list', '--search', 'дизайн'), 'Никого не нашёл по «дизайн»');
});

test('упоминания: сохраняются меткой, выводятся как @Имя', async t => {
  const { dataDir, direction } = await withPeople(t);
  await ok(dataDir, 'event', direction, 'Обсудил с @Олег Смирнов формат');
  const shown = parsed<{ direction: Direction }>(await ok(dataDir, 'dir', 'show', direction, '--json')).direction;
  assert.equal(shown.events.at(-1)?.text, 'Обсудил с @Олег Смирнов формат');
  const stored = (await new Store(dataDir).read()).directions[0].events.at(-1)?.text ?? '';
  assert.match(stored, /^Обсудил с @\[Олег Смирнов\]\([0-9a-z]+\) формат$/);
  const failed = await runCli(['event', direction, '@Олегу сказал'], { dataDir });
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /Олег Смирнов/);
  await ok(dataDir, 'event', direction, 'обновил @angular/core');
});

test('--from и --waiting: с @ — коллега, без @ — строка', async t => {
  const { dataDir, direction, marina } = await withPeople(t);
  await ok(dataDir, 'todo', 'add', 'проверить статус', '--from', '@Олег Смирнов');
  await ok(dataDir, 'todo', 'add', 'позвонить', '--from', 'Олега');
  await ok(dataDir, 'dir', 'status', direction, 'wait', '--waiting', '@Марина Соколова');
  const state = await new Store(dataDir).read();
  assert.match(state.todos.find(t => t.text === 'проверить статус')?.requestedBy ?? '', /^@\[Олег Смирнов\]/);
  assert.equal(state.todos.find(t => t.text === 'позвонить')?.requestedBy, 'Олега');
  assert.equal(state.directions[0].waitingFor, `@[Марина Соколова](${marina})`);
  assert.match(await ok(dataDir, 'state'), /жду: @Марина Соколова/);
  await ok(dataDir, 'dir', 'status', direction, 'wait', '--waiting', 'девопсы');
  assert.equal((await new Store(dataDir).read()).directions[0].waitingFor, 'девопсы');
});

test('заметки: упоминание в теле', async t => {
  const { dataDir } = await withPeople(t);
  const note = await ok(dataDir, 'note', 'add', 'Кто тестирует оплату', '--body', '@Марина Соколова — оплата');
  assert.match(await ok(dataDir, 'note', 'show', note), /@Марина Соколова — оплата/);
  assert.match((await new Store(dataDir).read()).notes[0].body, /^@\[Марина Соколова\]/);
});

test('созвон: запись с расшифровкой, показ, дело со ссылкой', async t => {
  const { dataDir, oleg, marina, direction } = await withPeople(t);
  const file = path.join(dataDir, 'transcript.txt');
  await writeFile(file, 'Олег: привет\nМарина: ок\n');
  const id = await ok(dataDir, 'call', 'add', '--with', 'Олег Смирнов', '--with', marina, '--at', '2026-12-01 15:00', '--duration', '34', '--dir', direction, '--summary', 'формат статуса', '--outcome', '@Олег Смирнов отдаёт status', '--transcript', file);
  const call = parsed<Call>(await ok(dataDir, 'call', 'show', id, '--transcript', '--json'));
  assert.deepEqual(call.participantIds, [oleg, marina]);
  assert.equal(call.startedAt, new Date(2026, 11, 1, 15, 0).toISOString());
  assert.equal(call.durationMin, 34);
  assert.equal(call.transcript, 'Олег: привет\nМарина: ок');
  assert.deepEqual(call.outcomes, ['@Олег Смирнов отдаёт status']);
  const short = await ok(dataDir, 'call', 'show', id);
  assert.doesNotMatch(short, /Марина: ок/);
  assert.match(short, /Расшифровка: \d+ знаков/);
  assert.match(await ok(dataDir, 'call', 'show', id, '--transcript'), /Марина: ок/);
  const todo = await ok(dataDir, 'todo', 'add', 'сделать экран ошибки', '--from', '@Олег Смирнов', '--call', id);
  assert.equal((await new Store(dataDir).read()).todos.find(t => t.id === todo)?.callId, id);
  const removed = await runCli(['colleague', 'rm', 'Олег Смирнов'], { dataDir });
  assert.equal(removed.code, 1);
  assert.match(removed.stderr, /в архив/);
  await ok(dataDir, 'call', 'rm', id);
  assert.deepEqual((await new Store(dataDir).read()).calls, []);
});

test('договорённость и карточка коллеги с историей', async t => {
  const { dataDir, oleg } = await withPeople(t);
  const [id, echo] = (await ok(dataDir, 'agreement', 'add', '409 показываем как «повторите позже»', '--with', 'Олег Смирнов', '--date', '2026-11-28', '--link', 'chat.example.com/m/1')).split('\n');
  assert.equal(echo, '2026-11-28 · с @Олег Смирнов: 409 показываем как «повторите позже» · https://chat.example.com/m/1');
  const withDir = await ok(dataDir, 'agreement', 'add', 'карта — в два этапа', '--with', 'Олег Смирнов', '--with', 'Марина Соколова', '--date', '2026-11-29', '--dir', 'карт');
  assert.match(withDir, /^[0-9a-z]+\n2026-11-29 · с @Олег Смирнов, @Марина Соколова · Карта пунктов: карта — в два этапа$/);
  await ok(dataDir, 'agreement', 'rm', withDir.split('\n')[0]);
  const card = await ok(dataDir, 'colleague', 'show', 'олег');
  assert.match(card, /^Олег Смирнов\nid: /);
  assert.match(card, /Зоны: бэк: платежи/);
  assert.match(card, /2026-11-28 · договорённость · 409 показываем/);
  const { colleague, history } = parsed<{ colleague: Colleague; history: ColleagueHistoryEntry[] }>(await ok(dataDir, 'colleague', 'show', oleg, '--json'));
  assert.equal(colleague.id, oleg);
  assert.deepEqual(history.map(e => e.id), [id]);
  await ok(dataDir, 'agreement', 'rm', id);
  assert.deepEqual(parsed<WorklogState>(await ok(dataDir, 'state', '--json')).agreements, []);
  const missing = await runCli(['agreement', 'add', 'x'], { dataDir });
  assert.match(missing.stderr, /--with/);
});

test('call transcribe: путь к тексту, без настроек — понятная ошибка', async t => {
  const dataDir = await tempDir(t);
  const video = path.join(dataDir, 'call.mov');
  await writeFile(video, '');
  const config = { whisperBin: '/opt/whisper', model: '/m.bin', lang: 'ru', ffmpegBin: 'ffmpeg', tmpDir: dataDir };
  const done = await runCli(['call', 'transcribe', video], {
    dataDir,
    transcribe: config,
    transcribeRun: async (_bin, args) => {
      if (args.includes('-osrt')) await writeFile(`${args[args.indexOf('-of') + 1]}.srt`, '1\n00:00:01,000 --> 00:00:02,000\nпривет\n');
    },
  });
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /^Расшифровка: .*transcript\.txt\n$/);
  const off = await runCli(['call', 'transcribe', video], { dataDir, transcribe: { ...config, whisperBin: undefined } });
  assert.equal(off.code, 1);
  assert.match(off.stderr, /Расшифровка не подключена/);
});

test('colleague rm только по id или полному имени', async t => {
  const { dataDir } = await withPeople(t);
  const partial = await runCli(['colleague', 'rm', 'Марин'], { dataDir });
  assert.equal(partial.code, 1);
  assert.match(partial.stderr, /полное имя или id/);
  await ok(dataDir, 'colleague', 'rm', 'марина соколова');
});

test('colleague edit: день рождения месяцем, ссылка на переписку, прочитано до', async t => {
  const { dataDir, marina } = await withPeople(t);
  await ok(dataDir, 'colleague', 'edit', marina, '--birthday', '10');
  assert.match(await ok(dataDir, 'colleague', 'show', marina), /^День рождения: в октябре$/m);
  assert.match(await ok(dataDir, 'colleague', 'list', '--search', 'QA'), /· ДР в октябре$/);
  await ok(dataDir, 'colleague', 'edit', marina, '--archive');
  assert.match(await ok(dataDir, 'colleague', 'show', marina), /^День рождения: в октябре$/m);
  await ok(dataDir, 'colleague', 'edit', marina, '--unarchive');
  await ok(dataDir, 'colleague', 'edit', marina, '--birthday', '3');
  assert.equal((await new Store(dataDir).read()).colleagues.find(c => c.id === marina)?.birthday, '03');
  assert.match(await ok(dataDir, 'colleague', 'show', marina), /^День рождения: в марте$/m);
  assert.equal(parsed<Colleague[]>(await ok(dataDir, 'colleague', 'list', '--json')).find(c => c.id === marina)?.birthday, '03');
  const bad = await runCli(['colleague', 'edit', marina, '--birthday', '13'], { dataDir });
  assert.equal(bad.code, 1);
  const added = await ok(dataDir, 'colleague', 'add', 'Яна Орлова', '--birthday', '7');
  assert.equal((await new Store(dataDir).read()).colleagues.find(c => c.id === added)?.birthday, '07');

  await ok(dataDir, 'colleague', 'edit', marina, '--chat', 'https://chat.example.com/direct/olegs');
  assert.match(await ok(dataDir, 'colleague', 'show', marina), /^Переписка: https:\/\/chat\.example\.com\/direct\/olegs$/m);
  const readAt = new Date(2026, 11, 3, 10, 5);
  await new Store(dataDir).updateColleague(marina, { chatReadAt: readAt.toISOString() });
  assert.match(await ok(dataDir, 'colleague', 'show', marina), /^Переписка: https:\/\/chat\.example\.com\/direct\/olegs \(прочитано до 2026-12-03 10:05\)$/m);
  const http = await runCli(['colleague', 'edit', marina, '--chat', 'http://chat.example.com/x'], { dataDir });
  assert.equal(http.code, 1);
  assert.match(http.stderr, /https-ссылка/);
  await ok(dataDir, 'colleague', 'edit', marina, '--no-chat');
  assert.doesNotMatch(await ok(dataDir, 'colleague', 'show', marina), /Переписка/);
  const both = await runCli(['colleague', 'edit', marina, '--chat', 'https://chat.example.com/x', '--no-chat'], { dataDir });
  assert.equal(both.code, 1);
});

test('colleague edit --note-append: дописывает строкой', async t => {
  const { dataDir, marina } = await withPeople(t);
  await ok(dataDir, 'colleague', 'edit', marina, '--note-append', 'первая');
  assert.equal((await new Store(dataDir).read()).colleagues.find(c => c.id === marina)?.note, 'первая');
  await ok(dataDir, 'colleague', 'edit', marina, '--note-append', 'вторая');
  assert.equal((await new Store(dataDir).read()).colleagues.find(c => c.id === marina)?.note, 'первая\nвторая');
  for (const other of [['--note', 'x'], ['--no-note']]) {
    const failed = await runCli(['colleague', 'edit', marina, '--note-append', 'третья', ...other], { dataDir });
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /Нельзя одновременно --note-append и --note\/--no-note/);
  }
});

test('colleague edit --area-add: дописывает области к списку, повторы пропускает; с --area и --no-areas — ошибка', async t => {
  const { dataDir } = await withPeople(t);
  await ok(dataDir, 'colleague', 'edit', 'Олег Смирнов', '--area-add', 'бэк: выплаты', '--area-add', 'бэк: платежи');
  const shown = parsed<{ colleague: Colleague }>(await ok(dataDir, 'colleague', 'show', 'Олег Смирнов', '--json'));
  assert.deepEqual(shown.colleague.areas, ['бэк: платежи', 'бэк: выплаты']);
  for (const other of [['--area', 'x'], ['--no-areas']]) {
    const result = await runCli(['colleague', 'edit', 'Олег Смирнов', '--area-add', 'y', ...other], { dataDir });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Нельзя одновременно --area-add и --area\/--no-areas/);
  }
});

test('agreement list: все строкой, фильтры по коллеге, направлению и тексту; agreement edit меняет и печатает строку', async t => {
  const { dataDir } = await withPeople(t);
  const first = (await ok(dataDir, 'agreement', 'add', '409 показываем как «повторите позже»', '--with', 'Олег Смирнов', '--date', '2026-11-28')).split('\n')[0];
  const second = (await ok(dataDir, 'agreement', 'add', 'карта — в два этапа', '--with', 'Марина Соколова', '--date', '2026-11-29', '--dir', 'карт', '--link', 'https://chat.example.com/m/2')).split('\n')[0];
  assert.equal(
    await ok(dataDir, 'agreement', 'list'),
    [`${second}  2026-11-29 · с @Марина Соколова · Карта пунктов: карта — в два этапа · https://chat.example.com/m/2`, `${first}  2026-11-28 · с @Олег Смирнов: 409 показываем как «повторите позже»`].join('\n'),
  );
  assert.match(await ok(dataDir, 'agreement', 'list', '--with', 'олег'), new RegExp(`^${first} `));
  assert.match(await ok(dataDir, 'agreement', 'list', '--dir', 'карт'), new RegExp(`^${second} `));
  assert.match(await ok(dataDir, 'agreement', 'list', '--search', '409'), new RegExp(`^${first} `));
  assert.equal(await ok(dataDir, 'agreement', 'list', '--search', 'нет такого'), 'Договорённостей нет');
  assert.equal(parsed<unknown[]>(await ok(dataDir, 'agreement', 'list', '--json')).length, 2);
  const edited = await ok(dataDir, 'agreement', 'edit', second, '--text', 'карта — в три этапа', '--with', 'Марина Соколова', '--with', 'Олег Смирнов', '--no-dir', '--no-link', '--date', '2026-11-30');
  assert.equal(edited, `${second}  2026-11-30 · с @Марина Соколова, @Олег Смирнов: карта — в три этапа`);
  const both = await runCli(['agreement', 'edit', second, '--dir', 'карт', '--no-dir'], { dataDir });
  assert.equal(both.code, 1);
});
