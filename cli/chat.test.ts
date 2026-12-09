import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Colleague } from '../shared/model.ts';
import type { ChatFetch } from '../server/chat.ts';
import { runCli } from './commands.ts';
import type { Env } from './commands.ts';

const ORIGIN = 'https://chat.example.com';
const ROOM_ID = 'AbCdEfGhIjKlMnOpQ';
const T1 = new Date(2026, 11, 1, 10, 0).toISOString();
const T2 = new Date(2026, 11, 2, 11, 30).toISOString();
const T3 = new Date(2026, 11, 3, 9, 15).toISOString();

const msg = (id: string, ts: string): Record<string, unknown> => ({ _id: id, rid: ROOM_ID, msg: `текст ${id}`, ts, u: { _id: 'u1', username: 'olegs', name: 'Олег Смирнов' } });
const ALL = [msg('m3', T3), msg('m2', T2), msg('m1', T1)];

type Seen = { url: string; headers: Record<string, string> };

function fakeChat(messages: Record<string, unknown>[] = ALL, pageSize = 100, thread: Record<string, unknown>[] = []): { fetch: ChatFetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetch: ChatFetch = async (url, init) => {
    seen.push({ url, headers: init.headers });
    const parsed = new URL(url);
    const params = parsed.searchParams;
    let body: unknown = { success: false };
    let status = 404;
    if (parsed.pathname === '/api/v1/im.messages') {
      const offset = Number(params.get('offset'));
      status = 200;
      body = { success: true, messages: messages.slice(offset, offset + pageSize), count: pageSize, offset, total: messages.length };
    } else if (parsed.pathname === '/api/v1/chat.getMessage') {
      const found = [...messages, ...thread].find(m => m._id === params.get('msgId'));
      if (found !== undefined) {
        status = 200;
        body = { success: true, message: found };
      }
    } else if (parsed.pathname === '/api/v1/chat.getThreadMessages') {
      const offset = Number(params.get('offset'));
      const replies = thread.filter(m => m.tmid === params.get('tmid'));
      status = 200;
      body = { success: true, messages: replies.slice(offset, offset + pageSize), count: pageSize, offset, total: replies.length };
    } else if (parsed.pathname === '/api/v1/users.autocomplete') {
      const term = JSON.parse(params.get('selector') ?? '{}').term;
      const all = [{ username: 'smirnov_ol', name: 'Смирнов Олег' }, { username: 'belova_ab', name: 'Белова Анна' }, { username: 'belova_ak', name: 'Белова Алла' }];
      status = 200;
      body = { success: true, items: all.filter(u => u.name.toLowerCase().includes(String(term).toLowerCase())) };
    } else if (parsed.pathname === '/api/v1/users.info' && params.get('username') === 'left_ab') {
      status = 200;
      body = { success: true, user: { name: 'Анна Белова', username: 'left_ab', active: false } };
    } else if (parsed.pathname === '/api/v1/users.info' && params.get('username') === 'smirnov_ol') {
      status = 200;
      body = { success: true, user: { name: 'Смирнов Олег', username: 'smirnov_ol' } };
    } else if (parsed.pathname === '/api/v1/users.info' && params.get('username') === 'olegs') {
      status = 200;
      body = { success: true, user: { name: 'Олег Смирнов', username: 'olegs', customFields: { title: 'Бэкенд', department: 'Платежи' } } };
    }
    return { status, text: async () => JSON.stringify(body) };
  };
  return { fetch, seen };
}

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-cli-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function envOf(dataDir: string, chatFetch: ChatFetch): Env {
  return { dataDir, transcribe: { whisperBin: undefined, model: undefined, lang: 'ru', ffmpegBin: 'ffmpeg', tmpDir: dataDir }, chatFetch, chatToken: async () => 'chatusr.secret', chatOrigin: ORIGIN, chatUser: 'uid1', chatProgress: () => {} };
}

async function ok(env: Env, ...args: string[]): Promise<string> {
  const result = await runCli(args, env);
  assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function colleagueOf(text: string): Colleague {
  return JSON.parse(text).colleague;
}

const LINK = `${ORIGIN}/direct/olegs`;

test('chat history: не подключено — подсказка на каждом из трёх условий', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  for (const off of [{ chatOrigin: null }, { chatUser: null }, { chatUser: '' }, { chatToken: async () => null }, { chatToken: async () => '' }]) {
    const result = await runCli(['chat', 'history', LINK], { ...env, ...off });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Чат не подключён: на странице «Интеграции» в Worklog укажите адрес чата, свой user id и персональный токен \(аватар → Учетная запись → Токены для личного доступа\)/);
  }
});

test('chat history: ссылка — файл со строками и вывод; запросы идут с токеном и user id', async t => {
  const fake = fakeChat();
  const env = envOf(await tempDir(t), fake.fetch);
  const out = await ok(env, 'chat', 'history', LINK);
  const file = /^Переписка: (\S+)$/m.exec(out)?.[1];
  assert.ok(file !== undefined, out);
  assert.ok(file.startsWith(path.join(env.dataDir, 'worklog-chat-')));
  const lines = (await readFile(file, 'utf8')).split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^2026-12-01 10:00 Олег Смирнов \[m1\]: текст m1$/);
  assert.match(lines[2], /^2026-12-03 09:15 Олег Смирнов \[m3\]: текст m3$/);
  assert.equal(lines[3], '');
  assert.match(out, /^Сообщений: 3, с 2026-12-01 по 2026-12-03$/m);
  assert.match(out, new RegExp(`^Ссылка на сообщение: ${LINK}\\?msg=<id>$`, 'm'));
  assert.doesNotMatch(out, /Прочитано до/);
  assert.equal(fake.seen[0].headers['X-Auth-Token'], 'chatusr.secret');
  assert.equal(fake.seen[0].headers['X-User-Id'], 'uid1');
});

test('chat history: на 429 ждёт и повторяет; ожидание и прогресс — в chatProgress, вывод тот же', async t => {
  const base = fakeChat(ALL, 2);
  let limited = true;
  const fetch: ChatFetch = async (url, init) => {
    if (limited && url.includes('im.messages') && url.includes('offset=2')) {
      limited = false;
      return { status: 429, headers: { get: () => null }, text: async () => JSON.stringify({ success: false, error: 'You must wait 3 seconds' }) };
    }
    return base.fetch(url, init);
  };
  const waits: number[] = [];
  const progress: string[] = [];
  const env: Env = { ...envOf(await tempDir(t), fetch), chatSleep: async ms => void waits.push(ms), chatProgress: text => progress.push(text) };
  const out = await ok(env, 'chat', 'history', LINK);
  assert.match(out, /^Сообщений: 3, с 2026-12-01 по 2026-12-03$/m);
  assert.deepEqual(waits, [3000]);
  assert.deepEqual(progress, ['Чат просит подождать 3 с…', 'Прочитано сообщений: 3']);
});

test('chat history --json: file, count, from, to, messageLink', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  const data = JSON.parse(await ok(env, 'chat', 'history', LINK, '--json'));
  assert.equal(data.count, 3);
  assert.equal(data.from, '2026-12-01');
  assert.equal(data.to, '2026-12-03');
  assert.equal(data.messageLink, `${LINK}?msg=<id>`);
  assert.equal(data.readAt, undefined);
  assert.match(await readFile(data.file, 'utf8'), /\[m2\]/);
});

const reply = (id: string, ts: string, tmid: string): Record<string, unknown> => ({ ...msg(id, ts), tmid });
const ROOT = { ...msg('m2', T2), tcount: 2 };
const THREAD = [reply('r2', T3, 'm2'), reply('r1', new Date(2026, 11, 2, 12, 0).toISOString(), 'm2')];
const GROUP = `${ORIGIN}/group/team`;

test('chat history: ссылка на сообщение — только его тред, от корня к ответам; комната целиком не читается', async t => {
  const fake = fakeChat([msg('m3', T3), ROOT, msg('m1', T1)], 1, THREAD);
  const env = envOf(await tempDir(t), fake.fetch);
  for (const id of ['m2', 'r2']) {
    const out = await ok(env, 'chat', 'history', `${GROUP}?msg=${id}`);
    assert.match(out, /^Сообщений: 3, с 2026-12-02 по 2026-12-03$/m);
    assert.match(out, new RegExp(`^Ссылка на сообщение: ${GROUP}\\?msg=<id>$`, 'm'));
    const file = /^Переписка: (\S+)$/m.exec(out)?.[1] ?? '';
    const lines = (await readFile(file, 'utf8')).trim().split('\n');
    assert.deepEqual(
      lines.map(line => /\[(\w+)\]/.exec(line)?.[1]),
      ['m2', 'r1', 'r2'],
    );
    assert.match(lines[0], /^2026-12-02 11:30 Олег Смирнов \[m2\]: текст m2$/);
    assert.match(lines[1], /^2026-12-02 12:00 ↳ Олег Смирнов \[r1\]: текст r1$/);
  }
  assert.deepEqual(fake.seen.filter(s => /\/(groups\.messages|rooms\.info)$/.test(new URL(s.url).pathname)), []);
});

test('chat history: сообщение без треда — одно оно; --since отсекает старое; нет сообщения — ошибка', async t => {
  const fake = fakeChat([msg('m3', T3), ROOT, msg('m1', T1)], 100, THREAD);
  const env = envOf(await tempDir(t), fake.fetch);
  assert.match(await ok(env, 'chat', 'history', `${GROUP}?msg=m1`), /^Сообщений: 1, с 2026-12-01 по 2026-12-01$/m);
  assert.ok(fake.seen.every(s => !s.url.includes('getThreadMessages')));
  const fresh = await ok(env, 'chat', 'history', `${GROUP}?msg=r1`, '--since', '2026-12-03', '--json');
  assert.equal(JSON.parse(fresh).count, 1);
  const missing = await runCli(['chat', 'history', `${GROUP}?msg=nope`], env);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /В чате не найдено: nope/);
});

test('chat history --since: с начала дня; не дата и чужая ссылка — ошибка', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  assert.match(await ok(env, 'chat', 'history', LINK, '--since', '2026-12-02'), /^Сообщений: 2, с 2026-12-02 по 2026-12-03$/m);
  const bad = await runCli(['chat', 'history', LINK, '--since', 'вчера'], env);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--since: нужна дата YYYY-MM-DD/);
  const nonDate = await runCli(['chat', 'history', LINK, '--since', '2026-13-45'], env);
  assert.match(nonDate.stderr, /--since: нужна дата YYYY-MM-DD/);
  const foreign = await runCli(['chat', 'history', 'https://other.example.com/direct/olegs'], env);
  assert.equal(foreign.code, 1);
  assert.match(foreign.stderr, /Нужна ссылка на переписку в чате: https:\/\/chat\.example\.com/);
});

test('chat history: коллега без ссылки на переписку — подсказка', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов');
  const result = await runCli(['chat', 'history', 'Олег Смирнов'], env);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /У Олег Смирнов нет ссылки на переписку: colleague edit <ref> --chat <ссылка> или --from-chat <логин>/);
});

test('chat history: коллега читается с отметки; --mark-read ставит отметку последнему сообщению', async t => {
  const fake = fakeChat(ALL, 2);
  const env = envOf(await tempDir(t), fake.fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--chat', LINK);
  const first = await ok(env, 'chat', 'history', 'Олег Смирнов', '--since', '2026-12-02', '--mark-read');
  assert.match(first, /^Сообщений: 2, с 2026-12-02 по 2026-12-03$/m);
  assert.match(first, /^Прочитано до: 2026-12-03 09:15$/m);
  assert.equal(colleagueOf(await ok(env, 'colleague', 'show', 'Олег Смирнов', '--json')).chatReadAt, T3);
  fake.seen.length = 0;
  assert.equal(await ok(env, 'chat', 'history', 'Олег Смирнов'), 'Новых сообщений нет');
  assert.equal(fake.seen.filter(r => r.url.includes('im.messages')).length, 1);
});

test('chat history: отметка коллеги — строго после неё; --since главнее отметки', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--chat', LINK);
  await ok(env, 'chat', 'history', 'Олег Смирнов', '--since', '2026-12-01', '--mark-read');
  const next = JSON.parse(await ok(env, 'chat', 'history', 'Олег Смирнов', '--json'));
  assert.equal(next.count, 0);
  assert.equal(next.file, null);
  const explicit = JSON.parse(await ok(env, 'chat', 'history', 'Олег Смирнов', '--since', '2026-12-02', '--json'));
  assert.equal(explicit.count, 2);
});

test('chat history --mark-read: отметка при выводе json; пустой результат её не двигает; со ссылкой — ошибка', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--chat', LINK);
  const marked = JSON.parse(await ok(env, 'chat', 'history', 'Олег Смирнов', '--mark-read', '--json'));
  assert.equal(marked.readAt, T3);
  const empty = await ok(env, 'chat', 'history', 'Олег Смирнов', '--mark-read');
  assert.equal(empty, 'Новых сообщений нет');
  assert.equal(colleagueOf(await ok(env, 'colleague', 'show', 'Олег Смирнов', '--json')).chatReadAt, T3);
  const withLink = await runCli(['chat', 'history', LINK, '--mark-read'], env);
  assert.equal(withLink.code, 1);
  assert.match(withLink.stderr, /--mark-read — только для коллеги/);
});

test('colleague add --from-chat: имя, должность, отдел и личка из профиля в чате', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  const id = await ok(env, 'colleague', 'add', '--from-chat', 'olegs');
  assert.match(id, /^[0-9a-z]+$/);
  const colleague = colleagueOf(await ok(env, 'colleague', 'show', id, '--json'));
  assert.equal(colleague.name, 'Олег Смирнов');
  assert.equal(colleague.position, 'Бэкенд');
  assert.equal(colleague.team, 'Платежи');
  assert.equal(colleague.chat, `${ORIGIN}/direct/olegs`);
});

test('colleague add --from-chat: имя и флаги главнее чата; без чата имя обязательно; не подключено — подсказка', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  const id = await ok(env, 'colleague', 'add', 'Олежка', '--from-chat', 'olegs', '--position', 'Тимлид');
  const colleague = colleagueOf(await ok(env, 'colleague', 'show', id, '--json'));
  assert.deepEqual([colleague.name, colleague.position, colleague.team], ['Олежка', 'Тимлид', 'Платежи']);
  const noName = await runCli(['colleague', 'add'], env);
  assert.equal(noName.code, 1);
  assert.match(noName.stderr, /Использование: worklog colleague add/);
  const off = await runCli(['colleague', 'add', '--from-chat', 'olegs'], { ...env, chatOrigin: null });
  assert.match(off.stderr, /Чат не подключён/);
  const missing = await runCli(['colleague', 'add', '--from-chat', 'ghost'], env);
  assert.match(missing.stderr, /В чате не найдено: ghost/);
});

test('colleague edit --from-chat: заполняет только пустое, заданное и флаги не перетирает', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--position', 'Аналитик');
  const edited = await ok(env, 'colleague', 'edit', 'Олег Смирнов', '--from-chat', 'olegs');
  assert.match(edited, /^Изменено: /);
  let colleague = colleagueOf(await ok(env, 'colleague', 'show', 'Олег Смирнов', '--json'));
  assert.deepEqual([colleague.name, colleague.position, colleague.team, colleague.chat], ['Олег Смирнов', 'Аналитик', 'Платежи', `${ORIGIN}/direct/olegs`]);
  await ok(env, 'colleague', 'edit', 'Олег Смирнов', '--no-team', '--no-chat', '--from-chat', 'olegs');
  colleague = colleagueOf(await ok(env, 'colleague', 'show', 'Олег Смирнов', '--json'));
  assert.deepEqual([colleague.team, colleague.chat], [undefined, undefined]);
  await ok(env, 'colleague', 'edit', 'Олег Смирнов', '--team', 'Склад', '--chat', `${ORIGIN}/direct/other`, '--from-chat', 'olegs');
  colleague = colleagueOf(await ok(env, 'colleague', 'show', 'Олег Смирнов', '--json'));
  assert.deepEqual([colleague.team, colleague.chat], ['Склад', `${ORIGIN}/direct/other`]);
});

const im = (id: string, logins: string[], uids: string[], msgs: number, lm?: string): Record<string, unknown> => ({ _id: id, t: 'd', usernames: logins, uids, usersCount: logins.length, msgs, ...(lm === undefined ? {} : { lm }) });
const IMS = [
  im('uid1uid2', ['me', 'olegs'], ['uid1', 'uid2'], 3, T3),
  im('room-empty', ['me', 'empty'], ['uid1', 'uid3'], 0),
  im('room-vera', ['me', 'vera.k'], ['uid4', 'uid1'], 12, T2),
  im('room-self', ['me'], ['uid1'], 5, T1),
  im('room-bot', ['rocket.bot', 'me'], ['bot1', 'uid1'], 50, T1),
];

function fakeDirects(ims: Record<string, unknown>[], pageSize: number): { fetch: ChatFetch; seen: string[] } {
  const seen: string[] = [];
  const fetch: ChatFetch = async url => {
    seen.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v1/me') return { status: 200, text: async () => JSON.stringify({ success: true, _id: 'uid1', username: 'me' }) };
    if (parsed.pathname !== '/api/v1/im.list') return { status: 404, text: async () => '{"success":false}' };
    const offset = Number(parsed.searchParams.get('offset'));
    return { status: 200, text: async () => JSON.stringify({ success: true, ims: ims.slice(offset, offset + pageSize), offset, count: pageSize, total: ims.length }) };
  };
  return { fetch, seen };
}

test('chat list: личные переписки с сообщениями, новые сверху; коллега по ссылке — с отметкой «новые»', async t => {
  const directs = fakeDirects(IMS, 2);
  const messages = fakeChat();
  const fetch: ChatFetch = async (url, init) => (/\/(im\.list|me)\b/.test(url) ? directs.fetch(url, init) : messages.fetch(url, init));
  const env = envOf(await tempDir(t), fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--chat', `${ORIGIN}/direct/olegs`);
  await ok(env, 'colleague', 'add', 'Вера Котова', '--chat', `${ORIGIN}/direct/room-vera`);
  const data = JSON.parse(await ok(env, 'chat', 'list', '--json'));
  assert.equal(directs.seen.filter(url => url.includes('/im.list')).length, 3);
  assert.deepEqual(
    data.map((d: Record<string, unknown>) => [d.login, d.messages, d.lastAt, d.colleague, d.unread, d.link]),
    [
      ['olegs', 3, T3, 'Олег Смирнов', true, `${ORIGIN}/direct/uid1uid2`],
      ['vera.k', 12, T2, 'Вера Котова', true, `${ORIGIN}/direct/room-vera`],
    ],
  );
  await ok(env, 'chat', 'history', 'Олег Смирнов', '--mark-read');
  const out = await ok(env, 'chat', 'list');
  assert.match(out, /^2026-12-03 {2}olegs {2}3 сообщ\. {2}@Олег Смирнов$/m);
  assert.match(out, /^2026-12-02 {2}vera\.k {2}12 сообщ\. {2}@Вера Котова, есть непрочитанное$/m);
});

test('chat list: человек без карточки — подсказка с логином; не подключено — ошибка', async t => {
  const env = envOf(await tempDir(t), fakeDirects(IMS, 100).fetch);
  const out = await ok(env, 'chat', 'list');
  assert.match(out, /^2026-12-03 {2}olegs {2}3 сообщ\. {2}нет карточки$/m);
  assert.match(out, /^2026-12-02 {2}vera\.k {2}12 сообщ\. {2}нет карточки$/m);
  assert.doesNotMatch(out, /empty|room-self|rocket\.bot/);
  const off = await runCli(['chat', 'list'], { ...env, chatOrigin: null });
  assert.match(off.stderr, /Чат не подключён/);
});

test('colleague add --from-chat: «Фамилия Имя» из чата записывается как «Имя Фамилия»', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  const id = await ok(env, 'colleague', 'add', '--from-chat', 'smirnov_ol');
  assert.equal(colleagueOf(await ok(env, 'colleague', 'show', id, '--json')).name, 'Олег Смирнов');
});

test('colleague add|edit --from-chat: аккаунт в чате отключён — карточка в архиве, об этом сказано', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  const added = await ok(env, 'colleague', 'add', '--from-chat', 'left_ab');
  const [id, said] = added.split('\n');
  assert.equal(said, 'Аккаунт в чате отключён — коллега в архиве');
  assert.ok(colleagueOf(await ok(env, 'colleague', 'show', id, '--json')).archivedAt);
  await ok(env, 'colleague', 'add', 'Борис Белов');
  const edited = await ok(env, 'colleague', 'edit', 'Борис Белов', '--from-chat', 'left_ab');
  assert.match(edited, /^Изменено: .*в архиве\nАккаунт в чате отключён — коллега в архиве$/);
  const active = await ok(env, 'colleague', 'edit', 'Борис Белов', '--from-chat', 'olegs', '--unarchive');
  assert.doesNotMatch(active, /отключён/);
  assert.equal(colleagueOf(await ok(env, 'colleague', 'show', 'Борис Белов', '--json')).archivedAt, undefined);
});

test('chat history: люди из переписки без карточки — строкой с логинами; свои сообщения и коллеги не в счёт', async t => {
  const quoted = { message_link: `${ORIGIN}/direct/olegs?msg=q1`, author_name: 'Белова Анна', author_icon: '/avatar/belova_ab', text: 'цитата' };
  const messages = [
    { ...msg('m2', T2), attachments: [quoted, { message_link: `${ORIGIN}/direct/olegs?msg=q2`, author_name: 'Я Сам', author_icon: '/avatar/me', text: 'моё' }] },
    { ...msg('m1', T1), u: { _id: 'uid1', username: 'me', name: 'Я Сам' } },
  ];
  const env = envOf(await tempDir(t), fakeChat(messages).fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--chat', LINK);
  const out = await ok(env, 'chat', 'history', 'Олег Смирнов');
  assert.match(out, /^Без карточки: Анна Белова \(belova_ab\) — colleague add --from-chat <логин>$/m);
  const data = JSON.parse(await ok(env, 'chat', 'history', LINK, '--json'));
  assert.deepEqual(data.unknown, [{ login: 'belova_ab', name: 'Анна Белова' }]);
});

test('colleague add --from-chat <имя>: один найденный — его логин; несколько или никого — ошибка с вариантами', async t => {
  const env = envOf(await tempDir(t), fakeChat().fetch);
  const id = await ok(env, 'colleague', 'add', '--from-chat', 'Смирнов');
  const colleague = colleagueOf(await ok(env, 'colleague', 'show', id, '--json'));
  assert.deepEqual([colleague.name, colleague.chat], ['Олег Смирнов', `${ORIGIN}/direct/smirnov_ol`]);
  const many = await runCli(['colleague', 'add', '--from-chat', 'Белова'], env);
  assert.equal(many.code, 1);
  assert.match(many.stderr, /В чате несколько: belova_ab Белова Анна; belova_ak Белова Алла/);
  const none = await runCli(['colleague', 'add', '--from-chat', 'Никтоев'], env);
  assert.match(none.stderr, /В чате не найдено: Никтоев/);
});

test('chat unread: непрочитанные переписки коллег одним файлом; без карточки — логины; --mark-read двигает отметки', async t => {
  const directs = fakeDirects([im('uid1uid2', ['me', 'olegs'], ['uid1', 'uid2'], 3, T3), im('room-vera', ['me', 'vera.k'], ['uid1', 'uid4'], 12, T2)], 100);
  const messages = fakeChat();
  const fetch: ChatFetch = async (url, init) => (/\/(im\.list|me)\b/.test(url) ? directs.fetch(url, init) : messages.fetch(url, init));
  const env = envOf(await tempDir(t), fetch);
  await ok(env, 'colleague', 'add', 'Олег Смирнов', '--chat', LINK);
  const out = await ok(env, 'chat', 'unread', '--mark-read');
  const file = /^Переписки: (\S+)$/m.exec(out)?.[1] ?? '';
  assert.match(out, new RegExp(`^@Олег Смирнов: 3 сообщ\\., с 2026-12-01 по 2026-12-03 · ${LINK}\\?msg=<id>$`, 'm'));
  assert.match(out, /^Без карточки: vera\.k \(12 сообщ\.\) — colleague add --from-chat <логин>$/m);
  assert.match(out, /^Прочитано до: отмечено у 1$/m);
  const text = await readFile(file, 'utf8');
  assert.match(text, new RegExp(`^=== @Олег Смирнов · ${LINK} ===$`, 'm'));
  assert.match(text, /\[m3\]: текст m3/);
  assert.equal(colleagueOf(await ok(env, 'colleague', 'show', 'Олег Смирнов', '--json')).chatReadAt, T3);
  const again = await ok(env, 'chat', 'unread');
  assert.match(again, /^Новых сообщений нет$/m);
  const data = JSON.parse(await ok(env, 'chat', 'unread', '--json'));
  assert.deepEqual(data, { file: null, colleagues: [], unknown: [{ login: 'vera.k', messages: 12 }] });
});
