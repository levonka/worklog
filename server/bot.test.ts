import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { BotEntry, BotSettings, ChatDirect } from '../shared/model.ts';
import { BOT_CANCELLED_TEXT, botFailureText, botPendingText } from '../shared/model.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';
import type { BotAgentResult } from './bot-agent.ts';
import type { BotCopy, QuestionBranch } from './bot-code.ts';
import type { BotChat, BotDeps } from './bot.ts';
import { createBot, withoutFolders } from './bot.ts';
import type { ChatMessage } from './chat.ts';
import type { ChatRealtimeOptions } from './chat-realtime.ts';

const ORIGIN = 'https://chat.example.com';
const CHAT: BotChat = { space: { origin: ORIGIN, userId: 'me1', token: 'chatusr.secret' }, fetch: async () => ({ status: 500, text: async () => '' }) };
const ROOM = 'roomIvanov';

const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i += 1) await new Promise(resolve => setImmediate(resolve));
};

interface RunCall {
  prompt: string;
  cwd: string;
  diffDir: string | null;
  model: string;
  signal: AbortSignal;
  session: { id: string; resume: boolean };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
}

function harness(t: TestContext, over: Partial<BotDeps> = {}) {
  const clock = { now: new Date('2026-12-14T12:00:00Z') };
  const settings: BotSettings = { on: true, people: ['ivanov_aa'], trigger: 'бот', model: 'haiku', effort: null, limit: 20, prefix: '🤖 П:' };
  const realtimes: { opts: ChatRealtimeOptions; closed: boolean }[] = [];
  const posts: { roomId: string; text: string; tmid: string }[] = [];
  const runs: RunCall[] = [];
  const entries: BotEntry[] = [];
  const finds: { texts: readonly string[]; keys: readonly string[] }[] = [];
  const prepared: (string | null)[] = [];
  const histories: { roomId: string; since: string }[] = [];
  const routes: { prompt: string; model: string }[] = [];
  /** every message posted, placeholders included; `posts` is what the chat shows after edits and deletes */
  const sent: { roomId: string; text: string; tmid: string }[] = [];
  const updates: { roomId: string; msgId: string; text: string }[] = [];
  const removes: string[] = [];
  const shownById = new Map<string, { roomId: string; text: string; tmid: string }>();
  let cleaned = 0;
  let changes = 0;
  let ids = 0;
  const fake = {
    agent: async (_call: RunCall): Promise<BotAgentResult> => ({ ok: true, text: 'ответ' }),
    find: async (): Promise<QuestionBranch> => ({ branch: null, missingKey: null }),
    prepare: async (branch: string | null): Promise<BotCopy> => (branch === null ? { folder: '/code-bot', ref: 'dev', diffFile: null, diffDir: null } : { folder: `/code-bot-${branch}`, ref: branch, diffFile: `/code-bot-diffs/${branch}.diff`, diffDir: '/code-bot-diffs' }),
    thread: async (_id: string): Promise<ChatMessage[]> => [],
    history: async (): Promise<ChatMessage[]> => [],
    post: async (): Promise<string> => `sent${sent.length}`,
    update: async (): Promise<void> => undefined,
    remove: async (): Promise<void> => undefined,
    style: async (): Promise<string> => '',
    route: async (_prompt: string): Promise<string | null> => '{"kind":"code","key":null}',
    directions: [{ name: 'Карта пунктов выдачи', keys: ['APP-1'] }],
    directs: [{ roomId: ROOM, login: 'ivanov_aa', messages: 3 }, { roomId: 'roomOther', login: 'petrova_bb', messages: 1 }] satisfies ChatDirect[],
  };
  const deps: BotDeps = {
    settings: () => settings,
    chat: async () => CHAT,
    realtime: opts => {
      const record = { opts, closed: false };
      realtimes.push(record);
      return {
        close: () => {
          record.closed = true;
        },
      };
    },
    directs: async () => fake.directs,
    thread: async (_chat, id) => fake.thread(id),
    history: async (_chat, roomId, since) => {
      histories.push({ roomId, since });
      return fake.history();
    },
    code: {
      base: 'dev',
      find: async (texts, keys) => {
        finds.push({ texts, keys });
        return fake.find();
      },
      prepare: async branch => {
        prepared.push(branch);
        return fake.prepare(branch);
      },
      clean: async () => {
        cleaned += 1;
      },
    },
    runAgent: async call => {
      runs.push(call);
      return fake.agent(call);
    },
    post: async (_chat, message) => {
      const shown = { ...message };
      posts.push(shown);
      sent.push(message);
      const id = await fake.post();
      shownById.set(id, shown);
      return id;
    },
    update: async (_chat, message) => {
      updates.push(message);
      await fake.update();
      const shown = shownById.get(message.msgId);
      if (shown !== undefined) shown.text = message.text;
    },
    remove: async (_chat, message) => {
      removes.push(message.msgId);
      await fake.remove();
      const shown = shownById.get(message.msgId);
      if (shown !== undefined) posts.splice(posts.indexOf(shown), 1);
    },
    log: {
      read: async () => [...entries],
      save: async entry => {
        const at = entries.findIndex(e => e.id === entry.id);
        if (at >= 0) entries.splice(at, 1);
        entries.unshift(entry);
      },
    },
    style: async () => fake.style(),
    route: async ({ prompt, model }) => {
      routes.push({ prompt, model });
      return fake.route(prompt);
    },
    directions: async () => fake.directions,
    newId: () => {
      ids += 1;
      return `s${ids}`;
    },
    profile: TEST_PROFILE,
    claudeBin: '/bin/claude',
    platform: 'mac',
    now: () => clock.now,
    onChange: () => {
      changes += 1;
    },
    ...over,
  };
  const bot = createBot(deps);
  t.after(() => bot.close());
  const live = (): ChatRealtimeOptions => {
    const last = realtimes.at(-1);
    if (last === undefined) throw new Error('нет соединения');
    return last.opts;
  };
  const start = async (): Promise<void> => {
    await bot.sync();
    live().onState({ status: 'live', reconnected: false });
    clock.now = new Date(clock.now.getTime() + 5000);
  };
  let seq = 0;
  const say = (text: string, extra: Record<string, unknown> = {}): string => {
    seq += 1;
    const id = `m${seq}`;
    live().onMessage({ _id: id, rid: ROOM, msg: text, ts: { $date: clock.now.getTime() - 1000 }, u: { _id: 'u2', username: 'ivanov_aa', name: 'Иван Иванов' }, ...extra });
    return id;
  };
  return { bot, deps, clock, settings, realtimes, posts, runs, entries, finds, prepared, histories, routes, sent, updates, removes, fake, live, start, say, cleaned: () => cleaned, changes: () => changes };
}

test('включение: соединение только с комнатами разрешённых собеседников', async t => {
  const h = harness(t);
  await h.start();
  assert.deepEqual(h.live().roomIds, [ROOM]);
  assert.equal(h.live().origin, ORIGIN);
  assert.equal(h.live().token, 'chatusr.secret');
  assert.equal(h.bot.state().status, 'live');
});

test('выключен или чего-то не хватает — соединения нет, причина в состоянии', async t => {
  const cases: [Partial<BotDeps>, Partial<BotSettings>, string | null][] = [
    [{}, { on: false }, null],
    [{ claudeBin: null }, {}, 'Нужен Claude Code'],
    [{ chat: async () => null }, {}, 'Rocket.Chat не подключён'],
    [{ code: null }, {}, 'Нужны папка проекта и ветка в профиле'],
  ];
  for (const [over, change, error] of cases) {
    const h = harness(t, over);
    Object.assign(h.settings, change);
    await h.bot.sync();
    assert.equal(h.realtimes.length, 0);
    assert.deepEqual(h.bot.state(), { status: 'off', error, queue: 0, busy: false });
  }
});

test('успех: ответ в тред к вопросу с пометкой, запись журнала', async t => {
  const h = harness(t);
  await h.start();
  const id = h.say('бот, где экран входа?');
  await settle();
  assert.equal(h.runs.length, 1);
  assert.equal(h.runs[0]?.cwd, '/code-bot');
  assert.equal(h.runs[0]?.model, 'haiku');
  assert.ok(h.runs[0]?.prompt.includes('<question>\nгде экран входа?\n</question>'));
  assert.deepEqual(h.posts, [{ roomId: ROOM, text: '🤖 П:\nответ', tmid: id }]);
  assert.equal(h.entries.length, 1);
  assert.deepEqual(h.entries[0], { id, at: new Date(h.clock.now.getTime() - 1000).toISOString(), login: 'ivanov_aa', name: 'Иван Иванов', question: 'где экран входа?', link: `${ORIGIN}/direct/${ROOM}?msg=${id}`, branch: null, thread: id, session: 's1', answer: 'ответ', answeredAt: h.clock.now.toISOString() });
  assert.equal(h.cleaned(), 1);
  assert.ok(h.changes() > 0);
});

test('игнор: свой, чужой логин, системное, правка, без вызова, старое, до включения', async t => {
  const h = harness(t);
  await h.start();
  const now = h.clock.now.getTime();
  h.say('бот, свой', { u: { _id: 'me1', username: 'me' } });
  h.say('бот, чужой', { u: { _id: 'u3', username: 'petrova_bb' } });
  h.say('бот, системное', { t: 'uj' });
  h.say('бот, правка', { editedAt: { $date: now } });
  h.say('просто вопрос');
  h.say('бот, старое', { ts: { $date: now - 11 * 60_000 } });
  await settle();
  assert.equal(h.runs.length, 0);
  assert.equal(h.posts.length, 0);
});

test('до включения бота — не отвечает, даже если свежее', async t => {
  const h = harness(t);
  await h.start();
  h.say('бот, раньше включения', { ts: { $date: h.clock.now.getTime() - 60_000 } });
  await settle();
  assert.equal(h.runs.length, 0);
});

test('правка и реакция: тот же id после ответа — ни запуска, ни сообщения', async t => {
  const h = harness(t);
  await h.start();
  const id = h.say('бот, где?');
  await settle();
  h.live().onMessage({ _id: id, rid: ROOM, msg: 'бот, где?', ts: { $date: h.clock.now.getTime() - 1000 }, u: { _id: 'u2', username: 'ivanov_aa' }, reactions: { ':+1:': { usernames: ['me'] } } });
  h.live().onMessage({ _id: id, rid: ROOM, msg: 'бот, где же?', ts: { $date: h.clock.now.getTime() - 1000 }, u: { _id: 'u2', username: 'ivanov_aa' }, editedAt: { $date: h.clock.now.getTime() } });
  await settle();
  assert.equal(h.runs.length, 1);
  assert.equal(h.posts.length, 1);
});

test('уже отвеченные по журналу при старте не обрабатываются', async t => {
  const h = harness(t);
  h.entries.push({ id: 'm1', at: h.clock.now.toISOString(), login: 'ivanov_aa', question: 'q', link: 'l', branch: null, answer: 'a' });
  await h.start();
  h.say('бот, где?');
  await settle();
  assert.equal(h.runs.length, 0);
});

test('тред: прошлые сообщения уходят в промпт и в поиск ветки, ответ — в тот же тред', async t => {
  const h = harness(t);
  h.fake.thread = async id => [
    { id: 'root', at: '2026-12-14T11:00:00.000Z', author: 'Иван Иванов', login: 'ivanov_aa', text: 'по APP-12 вопрос', quotes: [], files: [], reply: false },
    { id, at: '2026-12-14T11:59:59.000Z', author: 'Иван Иванов', login: 'ivanov_aa', text: 'бот, что там?', quotes: [], files: [], reply: true },
  ];
  await h.start();
  const id = h.say('бот, что там?', { tmid: 'root' });
  await settle();
  const threadPart = h.runs[0]?.prompt.split('<thread>')[1]?.split('</thread>')[0] ?? '';
  assert.ok(threadPart.includes('[root]: по APP-12 вопрос'));
  assert.ok(!threadPart.includes(`[${id}]`));
  assert.deepEqual(h.finds[0]?.keys, ['APP-12']);
  assert.ok(h.finds[0]?.texts.includes('по APP-12 вопрос'));
  assert.equal(h.posts[0]?.tmid, 'root');
});

test('ветка: копия ветки, разница через --add-dir, ветка в журнале', async t => {
  const h = harness(t);
  h.fake.find = async () => ({ branch: 'feature/APP-2_x', missingKey: null });
  await h.start();
  h.say('бот, по APP-2 что поменяли?');
  await settle();
  assert.deepEqual(h.prepared, ['feature/APP-2_x']);
  assert.equal(h.runs[0]?.cwd, '/code-bot-feature/APP-2_x');
  assert.equal(h.runs[0]?.diffDir, '/code-bot-diffs');
  assert.ok(h.runs[0]?.prompt.includes('Начни ответ со строки «Ветка: feature/APP-2_x»'));
  assert.equal(h.entries[0]?.branch, 'feature/APP-2_x');
});

test('сбои: код не готов — no-code; агент не успел — timeout; отправка упала — failed и ошибка без токена', async t => {
  const h = harness(t);
  h.fake.prepare = async () => {
    throw new Error('fatal: /Users/someone/secret');
  };
  await h.start();
  h.say('бот, раз');
  await settle();
  assert.equal(h.runs.length, 0);
  assert.equal(h.posts[0]?.text, botFailureText('no-code', 20));
  assert.equal(h.entries[0]?.failure, 'no-code');

  const h2 = harness(t);
  h2.fake.agent = async () => ({ ok: false, failure: 'timeout' });
  await h2.start();
  h2.say('бот, два');
  await settle();
  assert.equal(h2.posts[0]?.text, botFailureText('timeout', 20));
  assert.equal(h2.entries[0]?.failure, 'timeout');

  const h3 = harness(t);
  h3.fake.post = async () => {
    throw new Error('Чат ответил непонятно (500)');
  };
  await h3.start();
  h3.say('бот, три');
  await settle();
  assert.equal(h3.entries[0]?.unsent, true);
  assert.equal(h3.entries[0]?.answer, 'ответ');
  assert.equal(h3.entries[0]?.answeredAt, undefined);
  assert.equal(h3.bot.state().error, 'Чат ответил непонятно (500)');
});

test('лимит: сверх лимита — без агента, фраза про лимит', async t => {
  const h = harness(t);
  h.settings.limit = 2;
  await h.start();
  h.say('бот, 1');
  h.say('бот, 2');
  h.say('бот, 3');
  await settle();
  assert.equal(h.runs.length, 2);
  assert.equal(h.posts[2]?.text, botFailureText('limit', 2));
  assert.equal(h.entries[0]?.failure, 'limit');
});

test('очередь: второй вопрос ждёт первый, оба отвечены в своих тредах', async t => {
  const h = harness(t);
  const first = deferred<BotAgentResult>();
  let calls = 0;
  h.fake.agent = async () => {
    calls += 1;
    return calls === 1 ? first.promise : { ok: true, text: 'второй' };
  };
  await h.start();
  const a = h.say('бот, первый');
  const b = h.say('бот, второй');
  await settle();
  assert.equal(h.runs.length, 1);
  assert.deepEqual(h.bot.state(), { status: 'live', error: null, queue: 1, busy: true });
  first.resolve({ ok: true, text: 'первый' });
  await settle();
  assert.equal(h.runs.length, 2);
  assert.deepEqual(
    h.posts.map(p => [p.tmid, p.text]),
    [
      [a, '🤖 П:\nпервый'],
      [b, '🤖 П:\nвторой'],
    ],
  );
  assert.equal(h.bot.state().queue, 0);
});

test('переподключение: добор с последнего увиденного, без повторных ответов', async t => {
  const h = harness(t);
  await h.start();
  const answered = h.say('бот, до обрыва');
  await settle();
  const missedAt = new Date(h.clock.now.getTime() - 500).toISOString();
  h.fake.history = async () => [
    { id: answered, at: new Date(h.clock.now.getTime() - 1000).toISOString(), author: 'Иван Иванов', login: 'ivanov_aa', text: 'бот, до обрыва', quotes: [], files: [], reply: false },
    { id: 'missed', at: missedAt, author: 'Иван Иванов', login: 'ivanov_aa', text: 'бот, пока не было связи', quotes: [], files: [], reply: false },
    { id: 'mine', at: missedAt, author: 'Я', login: 'me', mine: true, text: 'бот, мой', quotes: [], files: [], reply: false },
  ];
  h.live().onState({ status: 'connecting' });
  h.live().onState({ status: 'live', reconnected: true });
  await settle();
  assert.deepEqual(h.histories.at(-1), { roomId: ROOM, since: new Date(h.clock.now.getTime() - 1000).toISOString() });
  assert.deepEqual(
    h.posts.map(p => p.tmid),
    [answered, 'missed'],
  );
});

test('выключение во время ответа: запуск отменён, очередь пуста, заглушка — «ответ отменён»', async t => {
  const h = harness(t);
  const hang = deferred<BotAgentResult>();
  h.fake.agent = async () => hang.promise;
  await h.start();
  h.say('бот, долгий');
  h.say('бот, в очереди');
  await settle();
  h.settings.on = false;
  await h.bot.sync();
  assert.equal(h.runs[0]?.signal.aborted, true);
  assert.equal(h.realtimes[0]?.closed, true);
  hang.resolve({ ok: true, text: 'поздно' });
  await settle();
  assert.deepEqual(h.posts.map(p => p.text), [BOT_CANCELLED_TEXT]);
  assert.equal(h.runs.length, 1);
  assert.deepEqual(h.bot.state(), { status: 'off', error: null, queue: 0, busy: false });
});

test('смена списка собеседников — новое соединение; без изменений — то же', async t => {
  const h = harness(t);
  await h.start();
  await h.bot.sync();
  assert.equal(h.realtimes.length, 1);
  h.settings.people = ['ivanov_aa', 'petrova_bb'];
  await h.bot.sync();
  assert.equal(h.realtimes.length, 2);
  assert.equal(h.realtimes[0]?.closed, true);
  assert.deepEqual(h.live().roomIds, [ROOM, 'roomOther']);
});

test('соединение упало с ошибкой — down с текстом', async t => {
  const h = harness(t);
  await h.start();
  h.live().onState({ status: 'down', error: 'Чат не принял токен' });
  assert.deepEqual(h.bot.state(), { status: 'down', error: 'Чат не принял токен', queue: 0, busy: false });
});

test('чат бросил ошибку при включении — down с текстом, sync не падает', async t => {
  const h = harness(t, {
    chat: async () => {
      throw new Error('Связка ключей недоступна');
    },
  });
  await h.bot.sync();
  assert.deepEqual(h.bot.state(), { status: 'down', error: 'Связка ключей недоступна', queue: 0, busy: false });
});

test('выключение, пока готовится код: агент не запускается, заглушка — «ответ отменён»', async t => {
  const h = harness(t);
  const copy = deferred<BotCopy>();
  h.fake.prepare = async () => copy.promise;
  await h.start();
  h.say('бот, где экран входа?');
  await settle();
  h.settings.on = false;
  await h.bot.sync();
  copy.resolve({ folder: '/code-bot', ref: 'dev', diffFile: null, diffDir: null });
  await settle();
  assert.equal(h.runs.length, 0);
  assert.deepEqual(h.posts.map(p => p.text), [BOT_CANCELLED_TEXT]);
});

test('вопрос с цитатой: вызов после ссылки-цитаты распознаётся', async t => {
  const h = harness(t);
  await h.start();
  h.say(`[ ](${ORIGIN}/direct/${ROOM}?msg=old1) бот, а где кнопка?`);
  await settle();
  assert.equal(h.runs.length, 1);
  assert.match(h.runs[0]?.prompt ?? '', /а где кнопка\?/);
  assert.doesNotMatch(h.runs[0]?.prompt ?? '', /msg=old1/);
});

test('битая дата в сообщении чата — сообщение пропущено, без исключения', async t => {
  const h = harness(t);
  await h.start();
  assert.doesNotThrow(() => h.live().onMessage({ _id: 'bad1', rid: ROOM, msg: 'бот, вопрос', ts: { $date: 1e20 }, u: { _id: 'u2', username: 'ivanov_aa' } }));
  await settle();
  assert.equal(h.runs.length, 0);
});

const fromChat = (over: Partial<ChatMessage> & { id: string; at: string; text: string }): ChatMessage => ({ author: 'Иван Иванов', login: 'ivanov_aa', quotes: [], files: [], reply: false, ...over });

test('первое подключение: добор с момента включения — вопрос, заданный пока шла подписка, отвечен', async t => {
  const h = harness(t);
  await h.bot.sync();
  const asked = new Date(h.clock.now.getTime() + 500).toISOString();
  h.fake.history = async () => [fromChat({ id: 'early', at: asked, text: 'бот, успел?' })];
  h.clock.now = new Date(h.clock.now.getTime() + 2000);
  h.live().onState({ status: 'live', reconnected: false });
  await settle();
  assert.equal(h.histories.length, 1);
  assert.deepEqual(h.posts.map(p => p.tmid), ['early']);
});

test('смена настроек при включённом боте: вопросы в работе и в очереди отвечены в новом соединении', async t => {
  const h = harness(t);
  const hang = deferred<BotAgentResult>();
  let calls = 0;
  h.fake.agent = async () => {
    calls += 1;
    return calls === 1 ? hang.promise : { ok: true, text: 'ответ' };
  };
  await h.start();
  const a = h.say('бот, первый');
  const b = h.say('бот, второй');
  await settle();
  const asked = h.clock.now.getTime() - 1000;
  h.fake.history = async () => [fromChat({ id: a, at: new Date(asked).toISOString(), text: 'бот, первый' }), fromChat({ id: b, at: new Date(asked).toISOString(), text: 'бот, второй' })];
  h.settings.people = ['ivanov_aa', 'petrova_bb'];
  await h.bot.sync();
  hang.resolve({ ok: true, text: 'поздно' });
  h.live().onState({ status: 'live', reconnected: false });
  await settle();
  assert.deepEqual(h.posts.map(p => p.tmid), [a, b]);
  assert.ok(h.posts.every(p => !p.text.includes('поздно') && p.text !== BOT_CANCELLED_TEXT));
  assert.equal(h.removes.length, 1);
});

test('ответ в треде, найденный добором: лимит уходит в корень треда', async t => {
  const h = harness(t);
  h.settings.limit = 0;
  await h.start();
  h.fake.history = async () => [fromChat({ id: 'r2', at: new Date(h.clock.now.getTime() - 1000).toISOString(), text: 'бот, ещё', reply: true, tmid: 'root1' })];
  h.fake.thread = async () => {
    throw new Error('нет сети');
  };
  h.live().onState({ status: 'live', reconnected: true });
  await settle();
  assert.deepEqual(h.posts.map(p => [p.tmid, p.text]), [['root1', botFailureText('limit', 0)]]);
});

test('журнал: имя собеседника; в ответе нет абсолютных путей копии', async t => {
  const h = harness(t);
  h.fake.agent = async () => ({ ok: true, text: 'Смотри /code-bot/src/app.ts:12' });
  await h.start();
  h.say('бот, где?');
  await settle();
  assert.equal(h.entries[0]?.name, 'Иван Иванов');
  assert.equal(h.posts[0]?.text, '🤖 П:\nСмотри src/app.ts:12');
});

test('тред с ответом бота: следующие вопросы коллеги без вызова отвечены с контекстом треда', async t => {
  const h = harness(t);
  await h.start();
  const root = h.say('бот, где экран входа?');
  await settle();
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: root, at, text: 'бот, где экран входа?' }), fromChat({ id: 'bot1', at, author: 'Я', login: 'me', mine: true, text: '🤖 П: / на /login', reply: true, tmid: root })];
  const follow = h.say('а кнопка «Забыли пароль» там есть?', { tmid: root });
  await settle();
  assert.equal(h.runs.length, 2);
  assert.match(h.runs[1]?.prompt ?? '', /Забыли пароль/);
  assert.deepEqual(h.posts.map(p => p.tmid), [root, root]);
  assert.equal(h.entries[0]?.id, follow);
});

test('тред: хозяин ответил сам — бот молчит без вызова; вне треда и в треде без бота — тоже', async t => {
  const h = harness(t);
  await h.start();
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: 'root1', at, text: 'бот, где?' }), fromChat({ id: 'bot1', at, login: 'me', mine: true, text: '🤖 П: / тут', reply: true, tmid: 'root1' }), fromChat({ id: 'hand1', at, login: 'me', mine: true, text: 'уточню сам', reply: true, tmid: 'root1' })];
  h.say('а ещё?', { tmid: 'root1' });
  h.say('просто так');
  await settle();
  h.fake.thread = async () => [fromChat({ id: 'root2', at, text: 'привет' })];
  h.say('и тут?', { tmid: 'root2' });
  await settle();
  assert.equal(h.runs.length, 0);
  assert.equal(h.posts.length, 0);
  assert.equal(h.entries.length, 0);
  h.say('бот, а теперь?', { tmid: 'root1' });
  await settle();
  assert.equal(h.runs.length, 1);
});

test('сессия на тред: первый вопрос — новая сессия, продолжение — та же сессия без пересказа треда', async t => {
  const h = harness(t);
  await h.start();
  const root = h.say('бот, где экран входа?');
  await settle();
  assert.deepEqual(h.runs[0]?.session, { id: 's1', resume: false });
  assert.equal(h.entries[0]?.session, 's1');
  assert.equal(h.entries[0]?.thread, root);
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: root, at, text: 'бот, где экран входа?' }), fromChat({ id: 'bot1', at, login: 'me', mine: true, text: '🤖 П: / на /login', reply: true, tmid: root })];
  h.say('а кнопка «Забыли пароль»?', { tmid: root });
  await settle();
  assert.deepEqual(h.runs[1]?.session, { id: 's1', resume: true });
  assert.match(h.runs[1]?.prompt ?? '', /Новое сообщение коллеги/);
  assert.doesNotMatch(h.runs[1]?.prompt ?? '', /<thread>/);
  assert.equal(h.entries[0]?.session, 's1');
});

test('сессия на тред: после ответа бота хозяин написал сам и позвал бота — его сообщение уходит в продолжение', async t => {
  const h = harness(t);
  await h.start();
  const root = h.say('бот, где экран входа?');
  await settle();
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: root, at, text: 'бот, где экран входа?' }), fromChat({ id: 'bot1', at, login: 'me', mine: true, text: '🤖 П: / на /login', reply: true, tmid: root }), fromChat({ id: 'hand1', at, author: 'Я', login: 'me', mine: true, text: 'там ещё кнопка входа по коду', reply: true, tmid: root })];
  h.say('бот, а она где?', { tmid: root });
  await settle();
  assert.equal(h.runs[1]?.session.resume, true);
  assert.match(h.runs[1]?.prompt ?? '', /<thread>[\s\S]*там ещё кнопка входа по коду[\s\S]*<\/thread>/);
});

test('сессия на тред: сессия пропала — новая с пересказом треда; другая ветка — новая сессия', async t => {
  const h = harness(t);
  await h.start();
  const root = h.say('бот, где экран входа?');
  await settle();
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: root, at, text: 'бот, где экран входа?' }), fromChat({ id: 'bot1', at, login: 'me', mine: true, text: '🤖 П: / на /login', reply: true, tmid: root })];
  h.fake.agent = async call => (call.session.resume ? { ok: false, failure: 'failed', lost: true } : { ok: true, text: 'заново' });
  h.say('а кнопка?', { tmid: root });
  await settle();
  assert.deepEqual(h.runs.slice(1).map(r => r.session), [{ id: 's1', resume: true }, { id: 's2', resume: false }]);
  assert.match(h.runs[2]?.prompt ?? '', /<thread>[\s\S]*на \/login/);
  assert.deepEqual(h.posts.map(p => p.text), ['🤖 П:\nответ', '🤖 П:\nзаново']);
  assert.equal(h.entries[0]?.session, 's2');
  h.fake.find = async () => ({ branch: 'feature/APP-1_x', missingKey: null });
  h.say('а в APP-1?', { tmid: root });
  await settle();
  assert.deepEqual(h.runs.at(-1)?.session, { id: 's3', resume: false });
});

test('манера хозяина уходит в промпт', async t => {
  const h = harness(t);
  h.fake.style = async () => 'со строчной буквы';
  await h.start();
  h.say('бот, где?');
  await settle();
  assert.match(h.runs[0]?.prompt ?? '', /<style>\nсо строчной буквы\n<\/style>/);
});

test('разбор: не про код — фраза, без кода и агента, лимит не тратится', async t => {
  const h = harness(t);
  h.settings.limit = 1;
  h.fake.route = async () => '{"kind":"other"}';
  await h.start();
  h.say('бот, как дела?');
  await settle();
  assert.equal(h.runs.length, 0);
  assert.equal(h.finds.length, 0);
  assert.deepEqual(h.posts.map(p => p.text), [botFailureText('not-code', 1)]);
  assert.equal(h.entries[0]?.failure, 'not-code');
  h.fake.route = async () => '{"kind":"code","key":null}';
  h.say('бот, где экран входа?');
  await settle();
  assert.equal(h.runs.length, 1);
});

test('разбор: задача из списка — ветка ищется по её ключу; в промпте разбора — направления и вопрос', async t => {
  const h = harness(t);
  h.fake.route = async () => '{"kind":"code","key":"APP-1"}';
  await h.start();
  h.say('бот, а на карте есть кнопка «рядом»?');
  await settle();
  assert.deepEqual(h.finds[0]?.keys, ['APP-1']);
  assert.match(h.routes[0]?.prompt ?? '', /Карта пунктов выдачи: APP-1/);
  assert.match(h.routes[0]?.prompt ?? '', /кнопка «рядом»/);
  assert.equal(h.routes[0]?.model, 'haiku');
  assert.equal(h.runs.length, 1);
});

test('разбор: задача непонятна — переспрашивает; ответ коллеги в треде без вызова идёт по задаче', async t => {
  const h = harness(t);
  h.fake.route = async () => '{"kind":"unclear"}';
  await h.start();
  const root = h.say('бот, дока для тестирования уже есть?');
  await settle();
  assert.deepEqual(h.posts.map(p => [p.tmid, p.text]), [[root, botFailureText('unclear', 20)]]);
  assert.equal(h.runs.length, 0);
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: root, at, text: 'бот, дока для тестирования уже есть?' }), fromChat({ id: 'bot1', at, login: 'me', mine: true, text: botFailureText('unclear', 20), reply: true, tmid: root })];
  h.fake.route = async () => '{"kind":"code","key":"APP-1"}';
  h.say('карта пунктов выдачи', { tmid: root });
  await settle();
  assert.equal(h.runs.length, 1);
  assert.deepEqual(h.finds.at(-1)?.keys, ['APP-1']);
  assert.match(h.runs[0]?.prompt ?? '', /дока для тестирования/);
});

test('разбор: не удался — ответ как раньше, по ключам из текста; продолжение треда с сессией — без разбора', async t => {
  const h = harness(t);
  h.fake.route = async () => null;
  await h.start();
  const root = h.say('бот, что в APP-7?');
  await settle();
  assert.deepEqual(h.finds[0]?.keys, ['APP-7']);
  assert.equal(h.runs.length, 1);
  const at = new Date(h.clock.now.getTime() - 2000).toISOString();
  h.fake.thread = async () => [fromChat({ id: root, at, text: 'бот, что в APP-7?' }), fromChat({ id: 'bot1', at, login: 'me', mine: true, text: '🤖 П: / вот', reply: true, tmid: root })];
  const before = h.routes.length;
  h.say('а ещё?', { tmid: root });
  await settle();
  assert.equal(h.routes.length, before);
  assert.equal(h.runs.at(-1)?.session.resume, true);
});

test('заглушка: сначала «ищу ответ» с веткой, потом она правится готовым ответом', async t => {
  const h = harness(t);
  h.fake.find = async () => ({ branch: 'feature/APP-1_map', missingKey: null });
  await h.start();
  const id = h.say('бот, а на карте есть кнопка «рядом»?');
  await settle();
  assert.deepEqual(h.sent.map(p => [p.tmid, p.text]), [[id, botPendingText('feature/APP-1_map')]]);
  assert.match(h.sent[0]?.text ?? '', /^🤖 Ищу ответ в коде ветки feature\/APP-1_map/);
  assert.deepEqual(h.updates, [{ roomId: ROOM, msgId: 'sent1', text: '🤖 П:\nответ' }]);
  assert.deepEqual(h.posts.map(p => p.text), ['🤖 П:\nответ']);
  assert.equal(h.entries[0]?.answer, 'ответ');
});

test('заглушка: без ветки — по базовой; сбой агента и кода тоже правят её', async t => {
  const h = harness(t);
  h.fake.agent = async () => ({ ok: false, failure: 'timeout' });
  await h.start();
  h.say('бот, где экран входа?');
  await settle();
  assert.equal(h.sent[0]?.text, botPendingText('dev'));
  assert.deepEqual(h.posts.map(p => p.text), [botFailureText('timeout', 20)]);

  const h2 = harness(t);
  h2.fake.prepare = async () => {
    throw new Error('git упал');
  };
  await h2.start();
  h2.say('бот, где экран входа?');
  await settle();
  assert.equal(h2.sent.length, 1);
  assert.deepEqual(h2.posts.map(p => p.text), [botFailureText('no-code', 20)]);
});

test('заглушка: чат не дал править — ответ новым сообщением, заглушка удаляется', async t => {
  const h = harness(t);
  h.fake.update = async () => {
    throw new Error('Чат ответил непонятно (400)');
  };
  await h.start();
  const id = h.say('бот, где экран входа?');
  await settle();
  assert.deepEqual(h.removes, ['sent1']);
  assert.deepEqual(h.posts.map(p => [p.tmid, p.text]), [[id, '🤖 П:\nответ']]);
  assert.equal(h.entries[0]?.unsent, undefined);
  assert.equal(h.bot.state().error, null);
});

test('заглушка: не отправилась — ответ всё равно приходит отдельным сообщением', async t => {
  const h = harness(t);
  let calls = 0;
  h.fake.post = async () => {
    calls += 1;
    if (calls === 1) throw new Error('Чат ответил непонятно (500)');
    return 'sent9';
  };
  await h.start();
  h.say('бот, где экран входа?');
  await settle();
  assert.equal(h.updates.length, 0);
  assert.equal(h.sent.at(-1)?.text, '🤖 П:\nответ');
  assert.equal(h.entries[0]?.unsent, undefined);
});

test('withoutFolders: пути копии убираются из ответа; на Windows — и с \\, и с /', () => {
  assert.equal(withoutFolders('см. /tmp/copy/src/a.ts и /tmp/diff/x.diff', ['/tmp/copy', '/tmp/diff'], 'mac'), 'см. src/a.ts и x.diff');
  const copy = 'C:\\Users\\Тест Тестов\\AppData\\Local\\Temp\\worklog-bot-1';
  const text = `см. ${copy}\\src\\a.ts и C:/Users/Тест Тестов/AppData/Local/Temp/worklog-bot-1/src/b.ts`;
  assert.equal(withoutFolders(text, [copy], 'win'), 'см. src\\a.ts и src/b.ts');
  assert.equal(withoutFolders(`${copy}\\a.ts`, [copy], 'mac'), `${copy}\\a.ts`);
});
