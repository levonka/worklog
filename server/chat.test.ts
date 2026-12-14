import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatLines, chatMessageLink, chatOrigin, chatPersonName, chatRoomRef, fetchChatHistory, fetchChatPerson, postChatMessage, updateChatMessage, deleteChatMessage } from './chat.ts';
import type { ChatFetch, ChatMessage } from './chat.ts';

const ORIGIN = 'https://chat.example.com';
const SPACE = { origin: ORIGIN, userId: 'uid1', token: 'chatusr.secret' };
const ROOM_ID = 'AbCdEfGhIjKlMnOpQ';

test('chatOrigin: https-адрес сервера без пути, другое — null', () => {
  assert.equal(chatOrigin(' https://chat.example.com/home '), ORIGIN);
  for (const bad of ['http://chat.example.com', 'chat.example.com', 'https://localhost', '']) assert.equal(chatOrigin(bad), null, bad);
});

test('chatRoomRef: личка, канал, группа своего сервера; имя декодировано', () => {
  assert.deepEqual(chatRoomRef(`${ORIGIN}/direct/${ROOM_ID}?msg=x`, ORIGIN), { path: 'direct', name: ROOM_ID });
  assert.deepEqual(chatRoomRef(`${ORIGIN}/channel/general/thread/abc`, ORIGIN), { path: 'channel', name: 'general' });
  assert.deepEqual(chatRoomRef(`${ORIGIN}/group/%D0%BA%D0%BE%D0%BC%D0%B0%D0%BD%D0%B4%D0%B0`, ORIGIN), { path: 'group', name: 'команда' });
});

test('chatRoomRef: чужой адрес, подделка поддомена, http, неизвестный путь — отказ', () => {
  const bads = [
    'https://other.example.com/direct/anna',
    'https://chat.example.com.evil.example.com/direct/anna',
    'http://chat.example.com/direct/anna',
    'https://chat.example.com/home',
    'https://chat.example.com/direct/',
    'не ссылка',
  ];
  for (const bad of bads) assert.throws(() => chatRoomRef(bad, ORIGIN), /Нужна ссылка на переписку в чате: https:\/\/chat\.example\.com\/direct\/<id>, \/channel\/<имя> или \/group\/<имя>/, bad);
});

test('chatMessageLink: ссылка без query плюс msg', () => {
  assert.equal(chatMessageLink(`${ORIGIN}/direct/${ROOM_ID}?msg=old`, 'm1'), `${ORIGIN}/direct/${ROOM_ID}?msg=m1`);
  assert.equal(chatMessageLink(`${ORIGIN}/channel/general`, 'm1'), `${ORIGIN}/channel/general?msg=m1`);
});

type Answer = { status: number; body: unknown; headers?: Record<string, string> };

function fakeChat(handler: (path: string, params: URLSearchParams) => Answer | undefined): {
  fetch: ChatFetch;
  seen: { url: string; headers: Record<string, string> }[];
} {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetch: ChatFetch = async (url, init) => {
    seen.push({ url, headers: init.headers });
    const parsed = new URL(url);
    const answer = handler(parsed.pathname, parsed.searchParams) ?? { status: 404, body: { success: false } };
    const headers = answer.headers ?? {};
    return { status: answer.status, headers: { get: (name: string) => headers[name.toLowerCase()] ?? null }, text: async () => (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body)) };
  };
  return { fetch, seen };
}

const msg = (id: string, ts: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  _id: id,
  rid: ROOM_ID,
  msg: `текст ${id}`,
  ts,
  u: { _id: 'u1', username: 'anna', name: 'Анна Лебедева' },
  ...extra,
});

/** pages of messages served by offset, newest first, as the server does */
function pagesOf(all: Record<string, unknown>[], size: number): (params: URLSearchParams) => Answer {
  return params => {
    const offset = Number(params.get('offset'));
    return { status: 200, body: { success: true, messages: all.slice(offset, offset + size), count: size, offset, total: all.length } };
  };
}

const THREE = [msg('m3', '2026-12-03T10:00:00.000Z'), msg('m2', '2026-12-02T10:00:00.000Z'), msg('m1', '2026-12-01T10:00:00.000Z')];

test('fetchChatHistory: личка по id комнаты, две страницы, старые первыми, заголовки и адрес', async () => {
  const { fetch, seen } = fakeChat((path, params) => {
    if (path === '/api/v1/rooms.info' && params.get('roomId') === ROOM_ID) return { status: 200, body: { success: true, room: { _id: ROOM_ID, t: 'd' } } };
    if (path === '/api/v1/im.messages' && params.get('roomId') === ROOM_ID) return pagesOf(THREE, 2)(params);
    return undefined;
  });
  const history = await fetchChatHistory({ path: 'direct', name: ROOM_ID }, SPACE, fetch);
  assert.deepEqual(history.map(m => m.id), ['m1', 'm2', 'm3']);
  const pages = seen.filter(r => r.url.includes('im.messages'));
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.map(r => new URL(r.url).searchParams.get('offset')), ['0', '2']);
  assert.equal(new URL(pages[0]!.url).searchParams.get('count'), '100');
  assert.equal(new URL(pages[0]!.url).searchParams.get('sort'), '{"ts":-1}');
  assert.ok(seen.every(r => r.url.startsWith(`${ORIGIN}/api/v1/`)));
  assert.ok(seen.every(r => r.headers['X-Auth-Token'] === SPACE.token && r.headers['X-User-Id'] === 'uid1' && r.headers.Accept === 'application/json'));
});

test('fetchChatHistory: канал и группа — комната по имени, тип из room.t', async () => {
  for (const [path, t, endpoint] of [['channel', 'c', 'channels'], ['group', 'p', 'groups']] as const) {
    const { fetch, seen } = fakeChat((p, params) => {
      if (p === '/api/v1/rooms.info' && params.get('roomName') === 'team') return { status: 200, body: { success: true, room: { _id: 'R9', t, name: 'team' } } };
      if (p === `/api/v1/${endpoint}.messages` && params.get('roomId') === 'R9') return pagesOf(THREE, 100)(params);
      return undefined;
    });
    const history = await fetchChatHistory({ path, name: 'team' }, SPACE, fetch);
    assert.equal(history.length, 3, path);
    assert.equal(seen.length, 2, path);
  }
});

test('fetchChatHistory: личка по логину — im.messages?username=, комната не запрашивается', async () => {
  const { fetch, seen } = fakeChat((path, params) => (path === '/api/v1/im.messages' && params.get('username') === 'anna.l' ? pagesOf(THREE, 100)(params) : undefined));
  const history = await fetchChatHistory({ path: 'direct', name: 'anna.l' }, SPACE, fetch);
  assert.equal(history.length, 3);
  assert.ok(seen.every(r => !r.url.includes('rooms.info')));
});

test('fetchChatHistory: системные пропущены, цитата, файл, ответ в треде, имя автора', async () => {
  const all = [
    msg('m4', '2026-12-03T12:00:00.000Z', { t: 'uj', msg: '' }),
    msg('m3', '2026-12-03T11:00:00.000Z', { tmid: 'm1', msg: 'в треде', u: { _id: 'u2', username: 'oleg' } }),
    msg('m2', '2026-12-03T10:00:00.000Z', {
      msg: `[ ](${ORIGIN}/direct/${ROOM_ID}?msg=m1) да,   согласен\nи ещё\n\nстрока`,
      attachments: [{ message_link: `${ORIGIN}/direct/${ROOM_ID}?msg=m1`, author_name: 'Олег', author_icon: '/avatar/oleg', ts: '2026-12-03T09:00:00.000Z', text: 'пришли\nотчёт' }],
    }),
    msg('m1', '2026-12-03T09:00:00.000Z', {
      msg: '',
      file: { name: 'report.pdf' },
      attachments: [{ title: 'report.pdf', title_link: '/file-upload/x/report.pdf', type: 'file' }],
    }),
    msg('m0', '2026-12-03T08:00:00.000Z', { msg: 'смотри', attachments: [{ title: 'scheme.png', type: 'file' }] }),
  ];
  const { fetch } = fakeChat((path, params) => (path === '/api/v1/im.messages' ? pagesOf(all, 100)(params) : undefined));
  const history = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch);
  assert.deepEqual(history, [
    { id: 'm0', at: '2026-12-03T08:00:00.000Z', author: 'Анна Лебедева', login: 'anna', text: 'смотри', quotes: [], files: ['scheme.png'], reply: false },
    { id: 'm1', at: '2026-12-03T09:00:00.000Z', author: 'Анна Лебедева', login: 'anna', text: '', quotes: [], files: ['report.pdf'], reply: false },
    {
      id: 'm2',
      at: '2026-12-03T10:00:00.000Z',
      author: 'Анна Лебедева',
      login: 'anna',
      text: 'да, согласен / и ещё / строка',
      quotes: [{ author: 'Олег', text: 'пришли / отчёт', id: 'm1', login: 'oleg', at: '2026-12-03T09:00:00.000Z' }],
      files: [],
      reply: false,
    },
    { id: 'm3', at: '2026-12-03T11:00:00.000Z', author: 'oleg', login: 'oleg', text: 'в треде', quotes: [], files: [], reply: true, tmid: 'm1' },
  ]);
});

test('fetchChatHistory: since отрезает старое и останавливает листание', async () => {
  const day = (d: number, h: number): string => new Date(2026, 11, d, h, 0, 0).toISOString();
  const all = [msg('m5', day(5, 12)), msg('m4', day(4, 12)), msg('m3', day(3, 12)), msg('m2', day(2, 12)), msg('m1', day(1, 12))];
  const { fetch, seen } = fakeChat((path, params) => (path === '/api/v1/im.messages' ? pagesOf(all, 2)(params) : undefined));
  const history = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, '2026-12-04');
  assert.deepEqual(history.map(m => m.id), ['m4', 'm5']);
  assert.equal(seen.length, 2);
  const mark = new Date(2026, 11, 3, 18, 30);
  const after = async (since: string): Promise<string[]> => {
    const { fetch: again } = fakeChat((path, params) => (path === '/api/v1/im.messages' ? pagesOf(all, 2)(params) : undefined));
    return (await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, again, since)).map(m => m.id);
  };
  assert.deepEqual(await after(mark.toISOString()), ['m4', 'm5']);
  assert.deepEqual(await after(new Date(2026, 11, 4, 12, 0).toISOString()), ['m5']);
  assert.deepEqual(await after(new Date(2026, 11, 3, 12, 0).toISOString()), ['m4', 'm5']);
});

const NO_PROGRESS = (): void => {};

function sleeper(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return { sleep: async ms => void waits.push(ms), waits };
}

test('fetchChatHistory: 429 — ждёт X-RateLimit-Reset и повторяет тот же запрос, пишет в onProgress', async () => {
  const now = Date.now();
  let limited = true;
  const { fetch, seen } = fakeChat((path, params) => {
    if (path !== '/api/v1/im.messages') return undefined;
    if (limited) {
      limited = false;
      return { status: 429, body: { success: false, error: 'Error, too many requests. Please slow down. You must wait 30 seconds before trying this endpoint again.' }, headers: { 'x-ratelimit-reset': String(now + 20_000) } };
    }
    return pagesOf(THREE, 100)(params);
  });
  const { sleep, waits } = sleeper();
  const progress: string[] = [];
  const history = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, undefined, { sleep, onProgress: text => progress.push(text) });
  assert.equal(history.length, 3);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]!.url, seen[1]!.url);
  assert.equal(waits.length, 1);
  assert.ok(waits[0]! > 15_000 && waits[0]! <= 21_000, String(waits[0]));
  assert.ok(progress.some(text => /^Чат просит подождать \d+ с/.test(text)), progress.join('|'));
});

test('fetchChatHistory: 429 без заголовка — секунды из текста ошибки, иначе минута; одно ожидание не длиннее 70 с', async () => {
  const waitFor = async (answer: Answer): Promise<number> => {
    let limited = true;
    const { fetch } = fakeChat((path, params) => {
      if (limited) {
        limited = false;
        return answer;
      }
      return path === '/api/v1/im.messages' ? pagesOf(THREE, 100)(params) : undefined;
    });
    const { sleep, waits } = sleeper();
    await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, undefined, { sleep, onProgress: NO_PROGRESS });
    return waits[0]!;
  };
  assert.equal(await waitFor({ status: 429, body: { success: false, error: 'You must wait 7 seconds before trying again' } }), 7000);
  assert.equal(await waitFor({ status: 429, body: 'slow down' }), 60_000);
  assert.equal(await waitFor({ status: 429, body: {}, headers: { 'x-ratelimit-reset': String(Date.now() + 600_000) } }), 70_000);
  assert.equal(await waitFor({ status: 429, body: { error: 'wait 900 seconds' } }), 70_000);
});

test('fetchChatHistory: пять 429 подряд — ошибка «подождать», запросов ровно пять', async () => {
  const { fetch, seen } = fakeChat(() => ({ status: 429, body: { success: false, error: 'wait 1 seconds' } }));
  const { sleep, waits } = sleeper();
  await assert.rejects(
    fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, undefined, { sleep, onProgress: NO_PROGRESS }),
    /Чат просит подождать: слишком много запросов подряд, повторите через минуту/,
  );
  assert.equal(seen.length, 5);
  assert.equal(waits.length, 4);
});

test('fetchChatHistory: счётчик 429 сбрасывается после успешного ответа', async () => {
  let pageCalls = 0;
  const { fetch } = fakeChat((path, params) => {
    if (path !== '/api/v1/im.messages') return undefined;
    pageCalls += 1;
    if (pageCalls % 3 !== 0) return { status: 429, body: { error: 'wait 1 seconds' } };
    return pagesOf(THREE, 1)(params);
  });
  const { sleep } = sleeper();
  const history = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, undefined, { sleep, onProgress: NO_PROGRESS });
  assert.equal(history.length, 3);
});

test('fetchChatHistory: сообщение, пришедшее на двух страницах, учтено один раз; onProgress — после каждой страницы со второй', async () => {
  const pages: Record<string, unknown>[][] = [[THREE[0]!, THREE[1]!], [THREE[1]!, THREE[2]!]];
  const { fetch } = fakeChat((path, params) => {
    if (path !== '/api/v1/im.messages') return undefined;
    const offset = Number(params.get('offset'));
    return { status: 200, body: { success: true, messages: pages[offset / 2] ?? [], total: 4 } };
  });
  const progress: string[] = [];
  const history = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, undefined, { sleep: async () => {}, onProgress: text => progress.push(text) });
  assert.deepEqual(history.map(m => m.id), ['m1', 'm2', 'm3']);
  assert.deepEqual(progress, ['Прочитано сообщений: 3']);
});

test('fetchChatHistory: страница с success:false не 429 — «Чат ответил непонятно», не «не найдено»', async () => {
  const { fetch } = fakeChat(path => (path === '/api/v1/rooms.info' ? { status: 200, body: { success: true, room: { _id: ROOM_ID, t: 'd' } } } : { status: 400, body: { success: false, error: 'error-invalid-params' } }));
  await assert.rejects(fetchChatHistory({ path: 'direct', name: ROOM_ID }, SPACE, fetch), /Чат ответил непонятно \(400\)/);
  const second = fakeChat((path, params) => (path === '/api/v1/im.messages' && params.get('offset') === '0' ? pagesOf(THREE, 2)(params) : { status: 400, body: { success: false } }));
  await assert.rejects(fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, second.fetch), /Чат ответил непонятно \(400\)/);
});

test('fetchChatHistory: личка по неверному логину — «В чате не найдено: логин»', async () => {
  const { fetch } = fakeChat(() => ({ status: 400, body: { success: false, error: 'error-room-not-found' } }));
  await assert.rejects(fetchChatHistory({ path: 'direct', name: 'nobody' }, SPACE, fetch), /В чате не найдено: nobody/);
});

test('fetchChatHistory: ожидание не короче секунды — прошедший, пустой и кривой X-RateLimit-Reset', async () => {
  for (const reset of [String(Date.now() - 5000), '', 'скоро']) {
    let limited = true;
    const { fetch } = fakeChat((path, params) => {
      if (path !== '/api/v1/im.messages') return undefined;
      if (limited) {
        limited = false;
        return { status: 429, body: {}, headers: { 'x-ratelimit-reset': reset } };
      }
      return pagesOf(THREE, 100)(params);
    });
    const { sleep, waits } = sleeper();
    await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch, undefined, { sleep, onProgress: NO_PROGRESS });
    assert.ok(waits[0]! >= 1000, `${reset}: ${waits[0]}`);
  }
});

test('fetchChatHistory: 403 — нет доступа к переписке, а не плохой токен; 401 — токен', async () => {
  const room = fakeChat(() => ({ status: 403, body: { success: false } }));
  const error = await fetchChatHistory({ path: 'channel', name: 'secret' }, SPACE, room.fetch).catch((e: unknown) => e);
  assert.ok(error instanceof Error);
  assert.equal(error.message, 'Нет доступа к этой переписке в чате: secret');
  const page = fakeChat(() => ({ status: 403, body: { success: false } }));
  await assert.rejects(fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, page.fetch), /^Error: Нет доступа к этой переписке в чате: anna$/);
  const person = fakeChat(() => ({ status: 403, body: { success: false } }));
  await assert.rejects(fetchChatPerson('olegs', SPACE, person.fetch), /^Error: Нет доступа к профилю в чате: olegs$/);
  const bad = fakeChat(() => ({ status: 401, body: { success: false } }));
  await assert.rejects(fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, bad.fetch), /Чат не принял токен/);
});

test('fetchChatHistory: токен не принят — понятный текст без токена; нет комнаты — не найдено', async () => {
  const refused = fakeChat(() => ({ status: 401, body: { success: false } }));
  const error = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, refused.fetch).catch((e: unknown) => e);
  assert.ok(error instanceof Error);
  assert.match(error.message, /Чат не принял токен: создайте новый \(аватар → Учетная запись → Токены для личного доступа\) и сохраните его на странице «Интеграции»/);
  assert.ok(!error.message.includes(SPACE.token));
  const missing = fakeChat(() => ({ status: 400, body: { success: false, error: 'error-room-not-found' } }));
  await assert.rejects(fetchChatHistory({ path: 'channel', name: 'nowhere' }, SPACE, missing.fetch), /В чате не найдено: nowhere/);
  const odd = fakeChat(() => ({ status: 500, body: 'oops' }));
  await assert.rejects(fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, odd.fetch), /Чат ответил непонятно \(500\)/);
});

test('fetchChatPerson: имя, должность и отдел из customFields без учёта регистра', async () => {
  const { fetch, seen } = fakeChat((path, params) => {
    if (path === '/api/v1/users.info' && params.get('username') === 'anna.l') {
      return { status: 200, body: { success: true, user: { name: 'Анна Лебедева', username: 'anna.l', customFields: { JobTitle: 'Бэкенд', Department: 'Платежи' } } } };
    }
    return undefined;
  });
  assert.deepEqual(await fetchChatPerson('anna.l', SPACE, fetch), { username: 'anna.l', name: 'Анна Лебедева', position: 'Бэкенд', team: 'Платежи' });
  assert.ok(seen.every(r => r.url.startsWith(`${ORIGIN}/api/v1/`)));
});

test('fetchChatPerson: без имени и полей — логин, поля пропущены; пустые значения не берутся; не найден', async () => {
  const bare = fakeChat(() => ({ status: 200, body: { success: true, user: { username: 'oleg' } } }));
  assert.deepEqual(await fetchChatPerson('oleg', SPACE, bare.fetch), { username: 'oleg', name: 'oleg' });
  const blanks = fakeChat(() => ({ status: 200, body: { success: true, user: { name: 'Олег', username: 'oleg', customFields: { title: '  ', Position: 'Аналитик', team: 3 } } } }));
  assert.deepEqual(await fetchChatPerson('oleg', SPACE, blanks.fetch), { username: 'oleg', name: 'Олег', position: 'Аналитик' });
  const missing = fakeChat(() => ({ status: 200, body: { success: false, error: 'User not found' } }));
  await assert.rejects(fetchChatPerson('ghost', SPACE, missing.fetch), /В чате не найдено: ghost/);
  const refused = fakeChat(() => ({ status: 401, body: {} }));
  await assert.rejects(fetchChatPerson('oleg', SPACE, refused.fetch), /Чат не принял токен/);
});

test('chatLines: цитаты строками перед сообщением, с id цитируемого, файлы в конце, ответ со стрелкой', () => {
  const at = new Date(2026, 11, 3, 9, 5, 0);
  const stamp = '2026-12-03 09:05';
  const messages: ChatMessage[] = [
    { id: 'm1', at: at.toISOString(), author: 'Анна', text: 'привет', quotes: [], files: [], reply: false },
    {
      id: 'm2',
      at: at.toISOString(),
      author: 'Олег',
      text: 'да',
      quotes: [{ author: 'Анна', text: 'пришли отчёт', id: 'q1', at: at.toISOString() }, { author: 'Мария', text: 'и схему' }],
      files: ['report.pdf', 'scheme.png'],
      reply: true,
    },
  ];
  assert.equal(
    chatLines(messages),
    [`${stamp} Анна [m1]: привет`, `  > ${stamp} Анна [q1]: пришли отчёт`, '  > Мария: и схему', `${stamp} ↳ Олег [m2]: да [файл: report.pdf] [файл: scheme.png]`].join('\n'),
  );
  assert.equal(chatLines([]), '');
});

test('chatPersonName: «Фамилия Имя», где фамилия — начало логина, становится «Имя Фамилия»', () => {
  const swapped = [
    ['Смирнов Олег', 'smirnov_ol'],
    ['Пёстрова Нина', 'pyostrova_nk'],
    ['Сухарев Илья', 'sukharev_ia'],
    ['Хоботов Лев', 'hobotov_lm'],
    ['Звонский Пётр', 'zvonskij_pa'],
    ['Лесовский Иван', 'lesovskii_ia'],
    ['Беловский Глеб', 'belovskiy_gs'],
    ['Воробьёва Ольга', 'vorobyova_oa'],
    ['Цветков Антон', 'tsvetkov_ap'],
    ['Ясенев Олег', 'yasenev_ok'],
    ['Котова Вера', 'kotova.vs'],
  ];
  for (const [name, login] of swapped) assert.equal(chatPersonName(name, login), name.split(' ').reverse().join(' '), login);
  const kept = [
    ['Олег Смирнов', 'smirnov_ol'],
    ['Олег Смирнов', 'olegs'],
    ['Деж. инженер', 'dej_engineer'],
    ['Смирнов Олег Ильич', 'smirnov_oi'],
    ['Смирнов', 'smirnov'],
    ['Смирнов Олег', 'smirnov_o'],
    ['Анна Лебедева', 'anna.l'],
  ];
  for (const [name, login] of kept) assert.equal(chatPersonName(name, login), name, login);
});

test('fetchChatHistory и chatLines: реакции с логинами — в конце строки сообщения', async () => {
  const all = [msg('m1', '2026-12-03T09:00:00.000Z', { msg: 'так и делаем?', reactions: { ':+1:': { usernames: ['oleg', 'anna'] }, ':eyes:': { usernames: [] } } })];
  const { fetch } = fakeChat((path, params) => (path === '/api/v1/im.messages' ? pagesOf(all, 100)(params) : undefined));
  const [message] = await fetchChatHistory({ path: 'direct', name: 'anna' }, SPACE, fetch);
  assert.deepEqual(message.reactions, [{ emoji: ':+1:', by: ['oleg', 'anna'] }]);
  assert.match(chatLines([message]), /\[m1\]: так и делаем\? \[реакция :\+1: oleg, anna\]$/);
});

test('postChatMessage: POST chat.sendMessage с токеном, JSON-телом и тредом; id отправленного', async () => {
  const seen: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
  const fetch: ChatFetch = async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers, body: init.body });
    return { status: 200, text: async () => JSON.stringify({ success: true, message: { _id: 'm2' } }) };
  };
  assert.equal(await postChatMessage(SPACE, fetch, { roomId: 'r1', text: 'текст', tmid: 'm1' }), 'm2');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.url, `${ORIGIN}/api/v1/chat.sendMessage`);
  assert.equal(seen[0]?.method, 'POST');
  assert.equal(seen[0]?.headers['X-Auth-Token'], 'chatusr.secret');
  assert.equal(seen[0]?.headers['X-User-Id'], 'uid1');
  assert.equal(seen[0]?.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(seen[0]?.body ?? ''), { message: { rid: 'r1', msg: 'текст', tmid: 'm1' } });
});

test('postChatMessage: 401 — просьба создать новый токен; 429 — ожидание и повтор', async () => {
  const refused: ChatFetch = async () => ({ status: 401, text: async () => '{}' });
  await assert.rejects(postChatMessage(SPACE, refused, { roomId: 'r1', text: 't', tmid: 'm1' }), /Чат не принял токен/);
  let calls = 0;
  const waits: number[] = [];
  const busy: ChatFetch = async () => {
    calls += 1;
    return calls === 1 ? { status: 429, text: async () => JSON.stringify({ success: false, error: 'wait 3 seconds' }) } : { status: 200, text: async () => JSON.stringify({ success: true, message: { _id: 'm3' } }) };
  };
  assert.equal(await postChatMessage(SPACE, busy, { roomId: 'r1', text: 't', tmid: 'm1' }, { sleep: async ms => void waits.push(ms) }), 'm3');
  assert.deepEqual(waits, [3000]);
});

test('updateChatMessage и deleteChatMessage: POST chat.update и chat.delete со своим токеном; отказ чата — ошибка', async () => {
  const seen: { url: string; body?: string }[] = [];
  const fetch: ChatFetch = async (url, init) => {
    seen.push({ url, body: init.body });
    return { status: 200, text: async () => JSON.stringify({ success: true, message: { _id: 'm2' } }) };
  };
  await updateChatMessage(SPACE, fetch, { roomId: 'r1', msgId: 'm2', text: 'готово' });
  await deleteChatMessage(SPACE, fetch, { roomId: 'r1', msgId: 'm2' });
  assert.deepEqual(seen.map(s => [s.url, JSON.parse(s.body ?? '')]), [
    [`${ORIGIN}/api/v1/chat.update`, { roomId: 'r1', msgId: 'm2', text: 'готово' }],
    [`${ORIGIN}/api/v1/chat.delete`, { roomId: 'r1', msgId: 'm2', asUser: true }],
  ]);
  const late: ChatFetch = async () => ({ status: 400, text: async () => JSON.stringify({ success: false, error: 'error-action-not-allowed' }) });
  await assert.rejects(updateChatMessage(SPACE, late, { roomId: 'r1', msgId: 'm2', text: 't' }));
  await assert.rejects(deleteChatMessage(SPACE, late, { roomId: 'r1', msgId: 'm2' }));
});
