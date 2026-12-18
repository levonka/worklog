import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Direction, QuickLinkGroup, Todo } from '../shared/model.ts';
import { EMPTY_STATE, localDate } from '../shared/model.ts';
import { DataError } from './fs-utils.ts';
import type { NewDirectionInput } from './store.ts';
import { Store, ValidationError } from './store.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';

async function tempDataDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function direction(id: string): Direction {
  return {
    id,
    title: `Направление ${id}`,
    status: 'waiting',
    waitingFor: 'девопсы',
    tickets: [{ key: 'APP-7301', platform: 'App', url: 'https://jira.example.com/browse/APP-7301' }],
    links: [{ title: 'MR', url: 'https://git.example.com/x/-/merge_requests/1', kind: 'mr' }],
    events: [{ id: 'e1', at: '2026-11-05T10:00:00.000Z', text: 'Начал', source: 'manual', kind: 'note' }],
    order: 0,
    createdAt: '2026-11-05T10:00:00.000Z',
    updatedAt: '2026-11-05T10:00:00.000Z',
  };
}

function todo(id: string): Todo {
  return { id, text: `Дело ${id}`, done: false, createdAt: '2026-11-05T10:00:00.000Z' };
}

function linkGroup(id: string): QuickLinkGroup {
  return { id, title: 'Стенды', links: [{ title: 'dev', url: 'https://dev.shop.example.com' }] };
}

test('read on missing data dir returns EMPTY_STATE', async t => {
  const dataDir = path.join(await tempDataDir(t), 'data');
  assert.deepEqual(await new Store(dataDir, { profile: TEST_PROFILE }).read(), EMPTY_STATE);
});

test('mutate persists direction, todos and link groups', async t => {
  const dataDir = await tempDataDir(t);
  const result = await new Store(dataDir, { profile: TEST_PROFILE }).mutate(s => {
    s.directions.push(direction('d1'));
    s.todos.push(todo('t1'), todo('t2'));
    s.linkGroups.push(linkGroup('g1'));
    return 'done';
  });

  assert.equal(result, 'done');
  assert.deepEqual(await new Store(dataDir, { profile: TEST_PROFILE }).read(), {
    directions: [direction('d1')],
    todos: [todo('t1'), todo('t2')],
    repeats: [],
    linkGroups: [linkGroup('g1')],
    notes: [],
    runs: [],
    colleagues: [],
    calls: [],
    agreements: [],
  });
  const text = await readFile(path.join(dataDir, 'directions', 'd1.json'), 'utf8');
  assert.equal(text, `${JSON.stringify(direction('d1'), null, 2)}\n`);
});

test('concurrent mutations from two Store instances both persist', async t => {
  const dataDir = await tempDataDir(t);
  const stores = [new Store(dataDir, { profile: TEST_PROFILE }), new Store(dataDir, { profile: TEST_PROFILE })];
  const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);

  await Promise.all(ids.map((id, i) => stores[i % 2].mutate(s => void s.todos.push(todo(id)))));

  const { todos } = await new Store(dataDir, { profile: TEST_PROFILE }).read();
  assert.equal(todos.length, 20);
  assert.deepEqual(new Set(todos.map(item => item.id)), new Set(ids));
});

test('corrupt direction file raises error naming the file and is not overwritten', async t => {
  const dataDir = await tempDataDir(t);
  const file = path.join(dataDir, 'directions', 'x.json');
  await mkdir(path.dirname(file));
  await writeFile(file, '{');
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const corrupt = { message: /^Повреждён файл данных: .*directions\/x\.json$/ };

  await assert.rejects(store.read(), corrupt);
  await assert.rejects(
    store.mutate(s => void s.directions.push(direction('d1'))),
    corrupt,
  );

  assert.equal(await readFile(file, 'utf8'), '{');
  await assert.rejects(access(path.join(dataDir, 'directions', 'd1.json')), { code: 'ENOENT' });
  await assert.rejects(access(path.join(dataDir, '.lock')), { code: 'ENOENT' });
});

test('dropDailies removes the dailies and the daily draft of earlier versions', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  await store.addTodo({ text: 'Дело' });
  await mkdir(path.join(dataDir, 'dailies'));
  await writeFile(path.join(dataDir, 'dailies', 'd1.json'), '{"id":"d1"}');
  await writeFile(path.join(dataDir, 'daily-draft.json'), '{}');

  await store.dropDailies();
  await store.dropDailies();

  await assert.rejects(access(path.join(dataDir, 'dailies')), { code: 'ENOENT' });
  await assert.rejects(access(path.join(dataDir, 'daily-draft.json')), { code: 'ENOENT' });
  assert.equal((await store.read()).todos.length, 1);
});

test('deleting a direction removes its file', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  await store.mutate(s => void s.directions.push(direction('d1'), direction('d2')));

  await store.mutate(s => {
    s.directions = s.directions.filter(d => d.id !== 'd1');
  });

  await assert.rejects(access(path.join(dataDir, 'directions', 'd1.json')), { code: 'ENOENT' });
  assert.deepEqual((await store.read()).directions.map(d => d.id), ['d2']);
});

test('mutate rewrites only changed files', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const directionFile = path.join(dataDir, 'directions', 'd1.json');
  await store.mutate(s => void s.directions.push(direction('d1')));
  await assert.rejects(access(path.join(dataDir, 'todos.json')), { code: 'ENOENT' });
  await assert.rejects(access(path.join(dataDir, 'links.json')), { code: 'ENOENT' });

  const past = new Date('2020-01-01T00:00:00Z');
  await utimes(directionFile, past, past);
  await store.mutate(s => void s.todos.push(todo('t1')));

  assert.equal((await stat(directionFile)).mtimeMs, past.getTime());
  assert.deepEqual((await store.read()).todos, [todo('t1')]);
});

test('mutate waits while another process holds the lock', async t => {
  const dataDir = await tempDataDir(t);
  const lockDir = path.join(dataDir, '.lock');
  await mkdir(lockDir);
  let settled = false;
  const pending = new Store(dataDir, { profile: TEST_PROFILE }).mutate(s => void s.todos.push(todo('t1'))).finally(() => {
    settled = true;
  });

  await sleep(150);
  assert.equal(settled, false);
  await rm(lockDir, { recursive: true });
  await pending;

  assert.deepEqual((await new Store(dataDir, { profile: TEST_PROFILE }).read()).todos, [todo('t1')]);
});

test('lock older than 10 s is treated as abandoned', async t => {
  const dataDir = await tempDataDir(t);
  const lockDir = path.join(dataDir, '.lock');
  await mkdir(lockDir);
  const past = new Date(Date.now() - 11_000);
  await utimes(lockDir, past, past);

  await new Store(dataDir, { profile: TEST_PROFILE }).mutate(s => void s.todos.push(todo('t1')));

  assert.deepEqual((await new Store(dataDir, { profile: TEST_PROFILE }).read()).todos, [todo('t1')]);
  await assert.rejects(access(lockDir), { code: 'ENOENT' });
});

test('mutate refuses two directions with one id and writes nothing', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  await store.mutate(s => void s.directions.push(direction('d1')));
  const file = path.join(dataDir, 'directions', 'd1.json');
  const before = await readFile(file, 'utf8');

  await assert.rejects(
    store.mutate(s => {
      s.directions.push({ ...direction('d1'), title: 'Дубль' });
      s.todos.push(todo('t1'));
    }),
    { message: /d1/ },
  );

  assert.equal(await readFile(file, 'utf8'), before);
  await assert.rejects(access(path.join(dataDir, 'todos.json')), { code: 'ENOENT' });
});

test('mutate rejects an async fn before writing', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  await store.mutate(s => void s.todos.push(todo('t1')));
  const file = path.join(dataDir, 'todos.json');
  const before = await readFile(file, 'utf8');

  await assert.rejects(
    // @ts-expect-error mutate takes only a synchronous fn
    store.mutate(async s => {
      s.todos.push(todo('t2'));
      await sleep(1);
      s.todos.push(todo('t3'));
    }),
    { message: /синхронной/ },
  );

  assert.equal(await readFile(file, 'utf8'), before);
  await assert.rejects(access(path.join(dataDir, '.lock')), { code: 'ENOENT' });
});

test('read rejects a direction file of the wrong shape', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  await writeFile(path.join(dataDir, 'directions', 'x.json'), JSON.stringify({ id: 'x', title: 'Без полей' }));

  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), DataError);
});

test('read accepts a direction with doneAt and rejects a non-string doneAt', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  const file = path.join(dataDir, 'directions', 'd1.json');
  await writeFile(file, JSON.stringify({ ...direction('d1'), status: 'done', doneAt: '2026-10-30T09:00:00.000Z' }));
  assert.equal((await new Store(dataDir, { profile: TEST_PROFILE }).read()).directions[0].doneAt, '2026-10-30T09:00:00.000Z');

  await writeFile(file, JSON.stringify({ ...direction('d1'), status: 'done', doneAt: 5 }));
  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), DataError);
});

test('read accepts a todo with backgroundSince and rejects a non-string one', async t => {
  const dataDir = await tempDataDir(t);
  const file = path.join(dataDir, 'todos.json');
  const todo = { id: 't1', text: 'Ревью', done: false, createdAt: '2026-11-05T10:00:00.000Z' };
  await writeFile(file, JSON.stringify([{ ...todo, backgroundSince: '2026-11-05T11:00:00.000Z' }]));
  assert.equal((await new Store(dataDir, { profile: TEST_PROFILE }).read()).todos[0].backgroundSince, '2026-11-05T11:00:00.000Z');

  await writeFile(file, JSON.stringify([{ ...todo, backgroundSince: 5 }]));
  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), DataError);
});

test('read accepts a ticket with jira and rejects a malformed one', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  const file = path.join(dataDir, 'directions', 'd1.json');
  const at = '2026-11-06T09:00:00.000Z';
  const ticket = { key: 'APP-1', platform: 'App', url: 'https://jira.example.com/browse/APP-1' };
  const event = { id: 'e1', at, text: 'APP-1: Open → In QA', source: 'jira', kind: 'jira-status' };
  await writeFile(file, JSON.stringify({ ...direction('d1'), tickets: [{ ...ticket, jira: { status: 'In QA', segments: ['EU'], at } }], events: [event] }));
  const read = (await new Store(dataDir, { profile: TEST_PROFILE }).read()).directions[0];
  assert.deepEqual(read.tickets[0].jira, { status: 'In QA', segments: ['EU'], at });
  assert.equal(read.events[0].source, 'jira');

  await writeFile(file, JSON.stringify({ ...direction('d1'), tickets: [{ ...ticket, jira: { status: 'In QA', segments: 'EU', at } }] }));
  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), DataError);
});

test('read rejects a direction whose id differs from its file name', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  await writeFile(path.join(dataDir, 'directions', 'x.json'), JSON.stringify(direction('d1')));

  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), { message: /directions\/x\.json$/ });
});

test('a ticket with a platform the profile does not know still reads', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  const old = { ...direction('d1'), tickets: [{ key: 'OLD-1', platform: 'Legacy', url: 'https://old.example.com/browse/OLD-1' }] };
  await writeFile(path.join(dataDir, 'directions', 'd1.json'), JSON.stringify(old));

  const state = await new Store(dataDir, { profile: TEST_PROFILE }).read();
  assert.deepEqual(state.directions[0].tickets, old.tickets);
});

test('addTicket uses the store profile', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const { id } = await store.createDirection({ title: 'Поиск' });
  assert.deepEqual(await store.addTicket(id, 'app-7'), { key: 'APP-7', platform: 'App', url: 'https://jira.example.com/browse/APP-7' });
});

for (const name of ['todos.json', 'links.json']) {
  test(`read rejects a corrupt ${name}`, async t => {
    const dataDir = await tempDataDir(t);
    const file = path.join(dataDir, name);

    await writeFile(file, '[');
    await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), DataError);
    await writeFile(file, JSON.stringify([{ id: 'x' }]));
    await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), { message: new RegExp(`${name.replace('.', '\\.')}$`) });
  });
}

test('notes are Markdown files: create, update, delete, read back', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'US пуши' });
  const note = await store.createNote({
    title: '  Общий origin ',
    body: ' Ключи `app.*` \n',
    directionIds: [dir.id, dir.id],
    files: [{ path: ' libs/x/README.md' }, { path: 'libs/x/README.md' }, { path: 'a.ts', line: 4 }],
    urls: [{ url: 'wiki.test/p', title: ' ' }],
  });
  assert.deepEqual(
    { title: note.title, body: note.body, directionIds: note.directionIds, files: note.files, urls: note.urls },
    { title: 'Общий origin', body: 'Ключи `app.*`', directionIds: [dir.id], files: [{ path: 'libs/x/README.md' }, { path: 'a.ts', line: 4 }], urls: [{ url: 'https://wiki.test/p' }] },
  );
  const file = path.join(dataDir, 'notes', `${note.id}.md`);
  assert.match(await readFile(file, 'utf8'), /^---\ntitle: "Общий origin"\n[\s\S]*\n---\n\nКлючи `app\.\*`\n$/);
  assert.deepEqual((await store.read()).notes, [note]);

  const same = await store.updateNote(note.id, { title: 'Общий origin' });
  assert.equal(same.updatedAt, note.updatedAt);
  await sleep(5);
  const updated = await store.updateNote(note.id, { body: 'Новое', urls: [] });
  assert.equal(updated.body, 'Новое');
  assert.deepEqual(updated.urls, []);
  assert.notEqual(updated.updatedAt, note.updatedAt);

  const checklist = await store.updateNote(note.id, { beforeStage: 'testing' });
  assert.equal(checklist.beforeStage, 'testing');
  assert.equal((await store.updateNote(note.id, { beforeStage: null })).beforeStage, undefined);

  await store.deleteNote(note.id);
  assert.deepEqual((await store.read()).notes, []);
  await assert.rejects(access(file));
});

test('notes refuse unknown directions, unsafe paths and bad lines', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await assert.rejects(store.createNote({ title: ' ' }), /Заголовок/);
  await assert.rejects(store.createNote({ title: 'x', directionIds: ['nope'] }), /не найдено/i);
  await assert.rejects(store.createNote({ title: 'x', files: [{ path: '../x' }] }), /относительным/);
  await assert.rejects(store.createNote({ title: 'x', files: [{ path: 'a.ts', line: 0 }] }), /строки/);
  await assert.rejects(store.updateNote('nope', { title: 'x' }), /Заметка не найдена/);
  assert.deepEqual((await store.read()).notes, []);
});

test('deleting a direction takes it off its notes; a broken note file is a data error', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const a = await store.createDirection({ title: 'A' });
  const b = await store.createDirection({ title: 'B' });
  const note = await store.createNote({ title: 'x', directionIds: [a.id, b.id] });
  await store.deleteDirection(a.id);
  assert.deepEqual((await store.read()).notes[0].directionIds, [b.id]);

  await writeFile(path.join(dataDir, 'notes', `${note.id}.md`), 'не заметка');
  await assert.rejects(store.read(), DataError);
});

test('link descriptions on directions and quick links: add, change, clear', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'КЭДО' });
  const link = await store.addLink(dir.id, { url: 'https://docs.example.com/', title: 'КЭДО', description: ' Кадровый документооборот \n' });
  assert.equal(link.description, 'Кадровый документооборот');
  assert.equal((await store.setLinkDescription(dir.id, link.url, 'Отпуска\nи справки')).description, 'Отпуска\nи справки');
  assert.equal('description' in (await store.setLinkDescription(dir.id, link.url, '  ')), false);
  await assert.rejects(store.setLinkDescription(dir.id, 'https://nope.test/', 'x'), /Ссылка не найдена/);

  const group = await store.addQuickLink('Корпоративное', { title: 'КЭДО', url: 'https://docs.example.com/', description: 'Подписать документы' });
  assert.equal(group.links[0].description, 'Подписать документы');
  assert.equal('description' in (await store.setQuickLinkDescription(group.id, group.links[0].url, null)), false);
  assert.equal((await store.setQuickLinkDescription(group.id, group.links[0].url, 'Логин — корпоративный')).description, 'Логин — корпоративный');
});

test('repeat rules make one todo a day on their days and move an open one forward', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'Почта' });
  const daily = await store.addRepeat({ text: ' Проверить почту ', days: ['sun', 'mon'], directionId: dir.id });
  const monday = await store.addRepeat({ text: 'Встреча', days: ['mon'] });
  assert.equal(daily.text, 'Проверить почту');
  assert.deepEqual(daily.days, ['mon', 'sun']);

  assert.equal(await store.applyRepeats(new Date(2026, 10, 9, 9)), 2);
  assert.equal(await store.applyRepeats(new Date(2026, 10, 9, 18)), 0);
  let todos = (await store.read()).todos;
  assert.deepEqual(todos.map(t => [t.text, t.due, t.repeatId, t.directionId]).sort(), [
    ['Встреча', '2026-11-09', monday.id, undefined],
    ['Проверить почту', '2026-11-09', daily.id, dir.id],
  ]);

  // deleted today: not made again the same day
  await store.deleteTodo(todos.find(t => t.repeatId === monday.id)?.id ?? '');
  assert.equal(await store.applyRepeats(new Date(2026, 10, 9, 20)), 0);

  // Tuesday is no day of either; Sunday moves the open mail todo instead of adding a second one
  assert.equal(await store.applyRepeats(new Date(2026, 10, 10, 9)), 0);
  assert.equal(await store.applyRepeats(new Date(2026, 10, 15, 9)), 1);
  todos = (await store.read()).todos;
  assert.deepEqual(todos.map(t => [t.text, t.due]), [['Проверить почту', '2026-11-15']]);

  // done today, made anew next time
  await store.setTodoDone(todos[0].id, true);
  assert.equal(await store.applyRepeats(new Date(2026, 10, 16, 9)), 2);
  assert.equal((await store.read()).todos.filter(t => !t.done).length, 2);
});

test('todos carry a link and a time, which can be changed and removed', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const todo = await store.addTodo({ text: 'Звонок', url: ' meet.example.com/f416 ', time: '9.05' });
  assert.equal(todo.url, 'https://meet.example.com/f416');
  assert.equal(todo.time, '09:05');
  assert.equal((await store.updateTodo(todo.id, { time: '12:00' })).time, '12:00');
  const cleared = await store.updateTodo(todo.id, { url: null, time: null });
  assert.equal('url' in cleared || 'time' in cleared, false);
  await assert.rejects(store.addTodo({ text: 'x', time: '25:00' }), /Время/);
  await assert.rejects(store.updateTodo(todo.id, { url: '  ' }), /Ссылка/);
});

test('a todo keeps a note of several lines; an empty one or null removes it', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const todo = await store.addTodo({ text: 'Завести задачу на бэк' });
  assert.equal((await store.updateTodo(todo.id, { note: '  строка 1\nстрока 2  ' })).note, 'строка 1\nстрока 2');
  assert.equal('note' in (await store.updateTodo(todo.id, { note: '' })), false);
  await store.updateTodo(todo.id, { note: 'снова' });
  assert.equal('note' in (await store.updateTodo(todo.id, { note: null })), false);
});

test('a repeat rule gives its link and time to the todos it makes; editing it updates its open todo', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const rule = await store.addRepeat({ text: 'Платформенный звонок', days: ['mon'], url: 'meet.example.com/f416', time: '12.00' });
  assert.equal(rule.url, 'https://meet.example.com/f416');
  assert.equal(rule.time, '12:00');
  await store.applyRepeats(new Date(2026, 10, 9, 9));
  const [made] = (await store.read()).todos;
  assert.deepEqual([made.url, made.time], ['https://meet.example.com/f416', '12:00']);

  await store.setTodoDone(made.id, true);
  await store.applyRepeats(new Date(2026, 10, 16, 9));
  const edited = await store.updateRepeat(rule.id, { url: 'mail.example.com', time: null });
  assert.equal(edited.url, 'https://mail.example.com');
  assert.equal('time' in edited, false);
  const todos = (await store.read()).todos;
  const open = todos.find(t => !t.done);
  const done = todos.find(t => t.done);
  assert.deepEqual([open?.url, open?.time], ['https://mail.example.com', undefined]);
  assert.deepEqual([done?.url, done?.time], ['https://meet.example.com/f416', '12:00']);
  await assert.rejects(store.updateRepeat('nope', { time: null }), /Повтор не найден/);
  await assert.rejects(store.updateRepeat(rule.id, { time: '7' }), /Время/);
});

test('editing an open todo of a rule changes the rule too; the due date, a done todo and a lost rule stay apart', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'Созвоны' });
  const rule = await store.addRepeat({ text: 'Дейлик', days: ['mon'], time: '11:30', url: 'meet.example.com/a' });
  await store.applyRepeats(new Date(2026, 10, 9, 9));
  const [made] = (await store.read()).todos;

  await store.updateTodo(made.id, { text: 'Дейлик команды', directionId: dir.id, requestedBy: 'Ани', time: '12:00', url: null, note: 'повестка в треде', due: '2026-11-10' });
  let [changed] = (await store.read()).repeats;
  assert.deepEqual(
    [changed.text, changed.directionId, changed.requestedBy, changed.time, changed.url, changed.note, changed.days],
    ['Дейлик команды', dir.id, 'Ани', '12:00', undefined, 'повестка в треде', ['mon']],
  );
  assert.equal((await store.read()).todos[0].due, '2026-11-10');

  await store.setTodoDone(made.id, true);
  await store.updateTodo(made.id, { text: 'Дейлик, был' });
  [changed] = (await store.read()).repeats;
  assert.equal(changed.text, 'Дейлик команды');

  await store.removeRepeat(rule.id);
  const orphan = await store.addTodo({ text: 'Сирота' });
  await store.mutate(s => {
    const todo = s.todos.find(t => t.id === orphan.id);
    if (todo !== undefined) todo.repeatId = 'gone';
  });
  assert.equal((await store.updateTodo(orphan.id, { text: 'Сирота 2' })).text, 'Сирота 2');
});

test('setTodoRepeat makes a rule of a todo, changes its days and removes it', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'Почта' });
  const todo = await store.addTodo({ text: 'Разобрать почту', directionId: dir.id, requestedBy: 'Олега', url: 'mail.example.com', time: '10:00' });
  await store.updateTodo(todo.id, { note: 'сначала входящие' });
  // a Monday
  const now = new Date(2026, 10, 9, 9);

  const repeated = await store.setTodoRepeat(todo.id, ['fri', 'mon', 'wed'], now);
  const [rule] = (await store.read()).repeats;
  assert.equal(repeated.repeatId, rule.id);
  assert.deepEqual(
    [rule.text, rule.directionId, rule.requestedBy, rule.url, rule.time, rule.note, rule.days, rule.lastOn],
    ['Разобрать почту', dir.id, 'Олега', 'https://mail.example.com', '10:00', 'сначала входящие', ['mon', 'wed', 'fri'], '2026-11-09'],
  );
  // this todo is today's: no second one today
  assert.equal(await store.applyRepeats(now), 0);
  assert.equal((await store.read()).todos.length, 1);

  await store.setTodoRepeat(todo.id, ['sat'], now);
  assert.deepEqual((await store.read()).repeats.map(r => [r.id, r.days]), [[rule.id, ['sat']]]);

  const plain = await store.setTodoRepeat(todo.id, null, now);
  assert.equal('repeatId' in plain, false);
  assert.deepEqual((await store.read()).repeats, []);

  await assert.rejects(store.setTodoRepeat(todo.id, [], now), /дни/);
  await store.setTodoDone(todo.id, true);
  await assert.rejects(store.setTodoRepeat(todo.id, ['mon'], now), /Выполненное дело/);
  await assert.rejects(store.setTodoRepeat('nope', ['mon'], now), /не найдено/);
});

test('focus lives in focus.json: started, advanced once, refused when it does not fit', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  assert.equal('focus' in (await store.read()), false);
  const todo = await store.addTodo({ text: 'Завести задачу на бэк' });
  const started = await store.changeFocus('start', todo.id, new Date(2026, 10, 30, 10, 0));
  assert.equal(started.current?.phase, 'focus');
  assert.deepEqual((await store.read()).focus, started);

  const onBreak = new Date(2026, 10, 30, 10, 26);
  assert.deepEqual((await store.advanceFocus(onBreak)).counts, { [todo.id]: 1 });
  const file = path.join(dataDir, 'focus.json');
  const written = (await stat(file)).mtimeMs;
  await sleep(20);
  await store.advanceFocus(new Date(2026, 10, 30, 10, 27));
  assert.equal((await stat(file)).mtimeMs, written);

  await assert.rejects(store.changeFocus('pause', undefined, onBreak), /Сейчас нельзя/);
  await assert.rejects(store.changeFocus('start', 'nope', onBreak), /не найдено/);
  await store.setTodoDone(todo.id, true);
  await assert.rejects(store.changeFocus('start', todo.id, onBreak), /выполнено/);
});

test('a focus.json with an end that is no date is broken data', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'focus.json'), JSON.stringify({ current: { todoId: 't1', phase: 'focus', round: 1, endsAt: 'soon' }, counts: {}, day: '2026-11-30', today: 0 }));
  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read(), DataError);
});

test('removing a repeat rule keeps its todos as ordinary ones; deleting a direction unbinds its rules', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'Почта' });
  const rule = await store.addRepeat({ text: 'Проверить почту', days: ['mon'], directionId: dir.id, requestedBy: 'Олега' });
  await store.applyRepeats(new Date(2026, 10, 9, 9));
  await store.deleteDirection(dir.id);
  assert.equal('directionId' in (await store.read()).repeats[0], false);

  await store.removeRepeat(rule.id);
  const state = await store.read();
  assert.deepEqual(state.repeats, []);
  assert.equal('repeatId' in state.todos[0], false);
  await assert.rejects(access(path.join(dataDir, 'repeats.json')));
  await assert.rejects(store.removeRepeat(rule.id), /Повтор не найден/);
  await assert.rejects(store.addRepeat({ text: 'x', days: [] }), /дни/);
  await assert.rejects(store.addRepeat({ text: 'x', days: ['mon'], directionId: 'nope' }), /Направление не найдено/);
});

// --- Jira ---

const JIRA_AT = '2026-11-06T09:00:00.000Z';
const JIRA_LATER = '2026-11-06T09:05:00.000Z';

const MR_12 = { url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'APP-1 Поиск' };

test('applyJiraLinks добавляет MR из Jira и отмечает тикет', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1', 'APP-2'] });

  assert.equal(await store.applyJiraLinks(new Map([['APP-1', [MR_12]], ['APP-2', []]]), JIRA_AT), 1);

  const saved = (await store.read()).directions.find(d => d.id === dir.id);
  assert.deepEqual(saved?.links, [{ title: 'MR !12', url: MR_12.url, kind: 'mr', description: 'APP-1 Поиск' }]);
  assert.deepEqual(saved?.tickets.map(ticket => ticket.linksCheckedAt), [JIRA_AT, JIRA_AT]);
});

test('applyJiraLinks: MR без заголовка - без описания; повтор не дублирует и не пишет файлы', async t => {
  const dataDir = await tempDataDir(t);
  await new Store(dataDir, { profile: TEST_PROFILE }).createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  const bare = { url: 'https://git.example.com/team/app/-/merge_requests/3', title: '' };
  await new Store(dataDir, { profile: TEST_PROFILE }).applyJiraLinks(new Map([['APP-1', [bare]]]), JIRA_AT);
  let commits = 0;
  const store = new Store(dataDir, { onCommit: () => commits++, profile: TEST_PROFILE });

  assert.equal(await store.applyJiraLinks(new Map([['APP-1', [bare]]]), JIRA_LATER), 0);

  const saved = (await store.read()).directions[0];
  assert.deepEqual(saved.links, [{ title: 'MR !3', url: bare.url, kind: 'mr' }]);
  assert.equal(saved.tickets[0].linksCheckedAt, JIRA_AT);
  assert.equal(commits, 0);
});

test('applyJiraLinks: тот же MR с хвостом адреса уже есть - не добавляется', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  await store.addLink(dir.id, { url: `${MR_12.url}/diffs`, title: 'MR !12', kind: 'mr' });

  assert.equal(await store.applyJiraLinks(new Map([['APP-1', [MR_12]]]), JIRA_AT), 0);
  assert.equal((await store.read()).directions[0].links.length, 1);
});

test('applyJiraLinks: тикет двух направлений - MR в обоих; закрытое и пример не трогаются', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const first = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  const second = await store.createDirection({ title: 'Карта', ticketKeys: ['APP-1'] });
  const done = await store.createDirection({ title: 'Готово', status: 'done', ticketKeys: ['APP-1'] });

  assert.equal(await store.applyJiraLinks(new Map([['APP-1', [MR_12]]]), JIRA_AT), 2);

  const state = await store.read();
  for (const id of [first.id, second.id]) assert.equal(state.directions.find(d => d.id === id)?.links.length, 1);
  const closed = state.directions.find(d => d.id === done.id);
  assert.deepEqual(closed?.links, []);
  assert.equal(closed?.tickets[0].linksCheckedAt, undefined);
});

test('тикет, заведённый без профиля, сохраняет отметку ссылок, когда профиль появился', async t => {
  const dataDir = await tempDataDir(t);
  const bare = new Store(dataDir, { profile: null });
  await bare.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  await bare.applyJiraLinks(new Map([['APP-1', []]]), JIRA_AT);

  await new Store(dataDir, { profile: TEST_PROFILE }).applyJira([{ key: 'APP-1', status: 'Open', segments: [] }], JIRA_LATER);

  const ticket = (await new Store(dataDir, { profile: TEST_PROFILE }).read()).directions[0].tickets[0];
  assert.notEqual(ticket.url, '');
  assert.equal(ticket.linksCheckedAt, JIRA_AT);
});

test('applyJira stores the first status without an event', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });

  assert.equal(await store.applyJira([{ key: 'APP-1', status: 'Open', segments: ['EU'] }], JIRA_AT), 1);

  const saved = (await store.read()).directions.find(d => d.id === dir.id);
  assert.deepEqual(saved?.tickets[0].jira, { status: 'Open', segments: ['EU'], at: JIRA_AT });
  assert.deepEqual(saved?.events, []);
});

test('applyJira writes an event when the status changes', async t => {
  const dataDir = await tempDataDir(t);
  const dir = await new Store(dataDir, { profile: TEST_PROFILE }).createDirection({ title: 'SEO', ticketKeys: ['WEB-4410'] });
  await new Store(dataDir, { profile: TEST_PROFILE }).applyJira([{ key: 'WEB-4410', status: 'In Review', segments: ['EU'] }], JIRA_AT);

  // a fresh store, as after a restart: the old status comes from the file
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  await store.applyJira([{ key: 'WEB-4410', status: 'In QA', segments: ['EU'] }], JIRA_LATER);

  const saved = (await store.read()).directions.find(d => d.id === dir.id);
  const last = saved?.events.at(-1);
  assert.equal(last?.text, 'WEB-4410: In Review → In QA');
  assert.equal(last?.source, 'jira');
  assert.equal(last?.kind, 'jira-status');
  assert.equal(last?.at, JIRA_LATER);
  assert.equal(saved?.tickets[0].jira?.at, JIRA_LATER);
});

test('applyJira changes segments without an event', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: ['EU'] }], JIRA_AT);

  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: ['EU', 'US'] }], JIRA_LATER);

  const saved = (await store.read()).directions.find(d => d.id === dir.id);
  assert.deepEqual(saved?.tickets[0].jira, { status: 'Open', segments: ['EU', 'US'], at: JIRA_LATER });
  assert.deepEqual(saved?.events, []);
});

test('applyJira: сменились только подзадачи - тикет обновлён без события', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [] }], JIRA_AT);
  const bug = { key: 'APP-2', summary: 'Кнопка', type: 'Bug', status: 'Open', done: false };

  assert.equal(await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [], subtasks: [bug] }], JIRA_LATER), 1);
  assert.equal(await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [], subtasks: [bug] }], JIRA_LATER), 0);

  const saved = (await store.read()).directions[0];
  assert.deepEqual(saved.tickets[0].jira, { status: 'Open', segments: [], at: JIRA_LATER, subtasks: [bug] });
  assert.deepEqual(saved.events, []);
});

test('applyJira leaves files untouched when nothing changed', async t => {
  const dataDir = await tempDataDir(t);
  await new Store(dataDir, { profile: TEST_PROFILE }).createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  await new Store(dataDir, { profile: TEST_PROFILE }).applyJira([{ key: 'APP-1', status: 'Open', segments: ['EU'] }], JIRA_AT);
  let commits = 0;
  const store = new Store(dataDir, { onCommit: () => commits++, profile: TEST_PROFILE });

  assert.equal(await store.applyJira([{ key: 'APP-1', status: 'Open', segments: ['EU'] }], JIRA_LATER), 0);

  assert.equal(commits, 0);
  assert.equal((await store.read()).directions[0].tickets[0].jira?.at, JIRA_AT);
});

test('applyJira skips done directions and keys Jira did not return', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Готово', status: 'done', ticketKeys: ['APP-1'] });
  await store.createDirection({ title: 'Опечатка', ticketKeys: ['APP-404'] });

  assert.equal(await store.applyJira([{ key: 'APP-1', status: 'Closed', segments: [] }], JIRA_AT), 0);

  for (const dir of (await store.read()).directions) assert.equal(dir.tickets[0].jira, undefined);
});

test('applyJira does not touch updatedAt', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [] }], JIRA_AT);
  await store.applyJira([{ key: 'APP-1', status: 'In QA', segments: [] }], JIRA_LATER);

  assert.equal((await store.read()).directions[0].updatedAt, dir.updatedAt);
});

test('applyJira updates every direction holding the key', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Первое', ticketKeys: ['APP-1'] });
  await store.createDirection({ title: 'Второе', ticketKeys: ['APP-1'] });
  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [] }], JIRA_AT);

  assert.equal(await store.applyJira([{ key: 'APP-1', status: 'In QA', segments: [] }], JIRA_LATER), 2);

  for (const dir of (await store.read()).directions) assert.deepEqual(dir.events.map(e => e.text), ['Статус: Тестирование', 'APP-1: Open → In QA']);
});

// --- merge requests ---

const MR_3015 = 'https://git.example.com/team/app/-/merge_requests/3015';

test('applyMergeRequests adds the MR of each branch once, the child ones with their tail, without an event', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301', 'WEB-4410'] });
  const base = 'feature/APP-7301_WEB-4410';
  const found = new Map([[dir.id, [{ name: base, mr: 3015 }, { name: `${base}_aliases`, mr: 3016 }, { name: `${base}_imports`, mr: null }]]]);

  assert.equal(await store.applyMergeRequests(found), 2);
  assert.equal(await store.applyMergeRequests(found), 0);

  const saved = (await store.read()).directions[0];
  assert.deepEqual(saved.links, [
    { title: 'MR !3015', url: MR_3015, kind: 'mr' },
    { title: 'MR !3016 _aliases', url: 'https://git.example.com/team/app/-/merge_requests/3016', kind: 'mr' },
  ]);
  assert.deepEqual(saved.events, []);
  assert.equal(saved.updatedAt, dir.updatedAt);
});

test('applyMergeRequests: MR другого репозитория с тем же номером не мешает MR своей ветки', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });
  const other = 'https://git.example.com/team/api/-/merge_requests/3015';
  await store.addLink(dir.id, { url: other, title: 'MR !3015', kind: 'mr' });

  assert.equal(await store.applyMergeRequests(new Map([[dir.id, [{ name: 'feature/APP-7301', mr: 3015 }]]])), 1);
  assert.deepEqual(
    (await store.read()).directions[0].links.map(link => link.url),
    [other, MR_3015],
  );
});

test('applyMergeRequests: MR дочерней ветки, пришедший из Jira, получает хвост ветки в названии', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });
  const child = 'https://git.example.com/team/app/-/merge_requests/3016';
  await store.applyJiraLinks(new Map([['APP-7301', [{ url: child, title: 'APP-7301 Синонимы' }]]]), JIRA_AT);
  await store.addLink(dir.id, { url: MR_3015, title: 'Мой MR', kind: 'mr' });

  const found = new Map([[dir.id, [{ name: 'feature/APP-7301', mr: 3015 }, { name: 'feature/APP-7301_aliases', mr: 3016 }]]]);
  assert.equal(await store.applyMergeRequests(found), 1);

  const links = (await store.read()).directions[0].links;
  assert.deepEqual(
    links.map(link => [link.title, link.description]),
    [['MR !3016 _aliases', 'APP-7301 Синонимы'], ['Мой MR', undefined]],
  );
});

test('applyFoundBranches пишет найденную ветку без события', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });

  assert.equal(await store.applyFoundBranches(new Map([[dir.id, 'APP-7301-seo']])), 1);

  const saved = (await store.read()).directions[0];
  assert.equal(saved.branch, 'APP-7301-seo');
  assert.deepEqual(saved.events, []);
});

test('applyFoundBranches не трогает направление со своей веткой, готовое, пример и без задач проектов профиля', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  assert.equal(await store.seedExample(), true);
  const own = await store.createDirection({ title: 'Своя', ticketKeys: ['APP-1'] });
  assert.equal(await store.applyFoundBranches(new Map([[own.id, 'mine']])), 1);
  const done = await store.createDirection({ title: 'Готово', ticketKeys: ['APP-2'], status: 'done' });
  const other = await store.createDirection({ title: 'Бэк', ticketKeys: ['CRM-3'] });
  const example = (await store.read()).directions.find(item => item.example === true);
  assert.ok(example !== undefined);
  const found = new Map([[own.id, 'APP-1'], [done.id, 'APP-2'], [other.id, 'CRM-3'], [example.id, 'APP-9']]);

  assert.equal(await store.applyFoundBranches(found), 0);
  const saved = (await store.read()).directions;
  assert.equal(saved.find(item => item.id === own.id)?.branch, 'mine');
  assert.ok(saved.every(item => item.id === own.id || item.branch === undefined));
});

test('setDirectionBranch задаёт ветку и сбрасывает её null или пустой строкой', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });

  assert.equal((await store.setDirectionBranch(dir.id, ' APP-7301-seo ')).branch, 'APP-7301-seo');
  assert.equal((await store.setDirectionBranch(dir.id, null)).branch, undefined);
  await store.setDirectionBranch(dir.id, 'APP-7301-seo');
  assert.equal((await store.setDirectionBranch(dir.id, '  ')).branch, undefined);
});

test('setDirectionBranch отказывает некорректному имени', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });

  await assert.rejects(store.setDirectionBranch(dir.id, 'a b'), (error: unknown) => error instanceof ValidationError && error.message === 'Некорректное имя ветки: a b');
});

test('setDirectionBranch отказывает направлению без задач проектов профиля', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'Бэк', ticketKeys: ['CRM-3'] });

  await assert.rejects(store.setDirectionBranch(dir.id, 'CRM-3'), (error: unknown) => error instanceof ValidationError && error.message === 'У направления нет задач App, Web — ветку не задать');
});

test('setDirectionBranch без формата веток в профиле говорит об этом', async t => {
  const { branch: _branch, ...withoutBranch } = TEST_PROFILE;
  const store = new Store(await tempDataDir(t), { profile: withoutBranch });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });

  await assert.rejects(store.setDirectionBranch(dir.id, 'APP-1'), (error: unknown) => error instanceof ValidationError && error.message === 'В профиле нет формата веток');
});

test('файл направления с веткой не строкой не читается', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-1'] });
  const file = path.join(dataDir, 'directions', `${dir.id}.json`);
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), branch: 123 }));

  await assert.rejects(new Store(dataDir, { profile: TEST_PROFILE }).read());
});

test('setDirectionBranch отказывает примеру', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.seedExample();
  const example = (await store.read()).directions.find(item => item.example === true);
  assert.ok(example !== undefined);

  await assert.rejects(store.setDirectionBranch(example.id, 'APP-1'), (error: unknown) => error instanceof ValidationError && error.message === 'В примере ветку не задать');
});

test('applyMergeRequests adds no link without a merge request url', async t => {
  const { gitlab: _gitlab, ...withoutGitlab } = TEST_PROFILE;
  const store = new Store(await tempDataDir(t), { profile: withoutGitlab });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });

  assert.equal(await store.applyMergeRequests(new Map([[dir.id, [{ name: 'feature/APP-7301', mr: 3015 }]]])), 0);
  assert.deepEqual((await store.read()).directions[0].links, []);
});

test('applyMergeRequests keeps a link to the same MR the user added', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const dir = await store.createDirection({ title: 'SEO', ticketKeys: ['APP-7301'] });
  await store.addLink(dir.id, { url: `${MR_3015}/diffs`, title: 'мой MR' });

  assert.equal(await store.applyMergeRequests(new Map([[dir.id, [{ name: 'feature/APP-7301', mr: 3015 }]]])), 0);
  assert.equal((await store.read()).directions[0].links.length, 1);
});

test('applyMergeRequests skips done directions and branches of another direction', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const done = await store.createDirection({ title: 'Готово', status: 'done', ticketKeys: ['APP-1'] });
  const other = await store.createDirection({ title: 'Другое', ticketKeys: ['APP-2'] });

  assert.equal(await store.applyMergeRequests(new Map([[done.id, [{ name: 'feature/APP-1', mr: 1 }]], [other.id, [{ name: 'feature/APP-1', mr: 2 }]]])), 0);
  for (const dir of (await store.read()).directions) assert.deepEqual(dir.links, []);
});

// --- the stage from Jira and marks ---

async function savedDirection(store: Store, id: string): Promise<Direction> {
  const found = (await store.read()).directions.find(d => d.id === id);
  assert.ok(found, id);
  return found;
}

/** a direction whose tickets of the profile projects Jira answered once, at JIRA_AT */
async function ledDirection(store: Store, title: string, issues: [string, string][], input: Partial<NewDirectionInput> = {}): Promise<Direction> {
  const created = await store.createDirection({ title, ticketKeys: issues.map(([key]) => key), ...input });
  await store.applyJira(issues.map(([key, status]) => ({ key, status, segments: [] })), JIRA_AT);
  return savedDirection(store, created.id);
}

test('createDirection stores the stage: the status, or В работе under a mark', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  assert.equal((await store.createDirection({ title: 'A', status: 'testing' })).stage, 'testing');
  assert.equal((await store.createDirection({ title: 'B', status: 'waiting', waitingFor: 'девопсы' })).stage, 'in_progress');
});

test('applyJira takes the stage from the profile project tickets without an event the first time', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const created = await store.createDirection({ title: 'Переезд', status: 'testing', ticketKeys: ['APP-1', 'WEB-2'] });
  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [] }, { key: 'WEB-2', status: 'Open', segments: [] }], JIRA_AT);

  const saved = await savedDirection(store, created.id);
  assert.equal(saved.status, 'in_progress');
  assert.equal(saved.stage, 'in_progress');
  assert.equal(saved.stageFromJira, true);
  assert.deepEqual(saved.events, []);
});

test('applyJira moves a Jira-led direction back with a stage event before the ticket events', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Другое' });
  const led = await ledDirection(store, 'Переезд', [['APP-1', 'In QA']]);
  assert.equal(led.status, 'testing');

  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [] }], JIRA_LATER);

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'in_progress');
  assert.deepEqual(
    saved.events.map(e => [e.text, e.source, e.kind, e.at]),
    [
      ['Статус: В работе', 'jira', 'status', JIRA_LATER],
      ['APP-1: In QA → Open', 'jira', 'jira-status', JIRA_LATER],
    ],
  );
  assert.equal(saved.order, 1);
  assert.equal(saved.updatedAt, led.updatedAt);
});

test('applyJira keeps a mark and moves only the stage', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'US пуши', [['APP-1', 'Open']], { status: 'waiting', waitingFor: 'девопсы' });

  await store.applyJira([{ key: 'APP-1', status: 'In Review', segments: [] }], JIRA_LATER);

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'waiting');
  assert.equal(saved.waitingFor, 'девопсы');
  assert.equal(saved.stage, 'in_review');
  assert.equal(saved.events[0].text, 'Статус: В мерж реквесте');
});

test('applyJira sends a direction to done when every profile project ticket is closed', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'Тапы', [['APP-1', 'In QA'], ['WEB-2', 'In QA']]);

  await store.applyJira([{ key: 'APP-1', status: 'Closed', segments: [] }, { key: 'WEB-2', status: 'Closed', segments: [] }], JIRA_LATER);

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'done');
  assert.equal(saved.doneAt, JIRA_LATER);
  assert.deepEqual([saved.events[0].text, saved.events[0].source], ['Статус: Готово', 'jira']);
});

test('applyJira does not close a direction while a ticket status is unknown', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'Фильтры', [['APP-1', 'In QA'], ['WEB-2', 'In QA']]);

  await store.applyJira([{ key: 'APP-1', status: 'Closed', segments: [] }, { key: 'WEB-2', status: 'Reopened', segments: [] }], JIRA_LATER);

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'testing');
  assert.equal(saved.stage, 'testing');
});

test('applyJira leaves a direction without profile project tickets alone', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const created = await store.createDirection({ title: 'План', ticketKeys: ['CRM-1'] });

  await store.applyJira([{ key: 'CRM-1', status: 'Closed', segments: [] }], JIRA_AT);

  const saved = await savedDirection(store, created.id);
  assert.equal(saved.status, 'in_progress');
  assert.equal(saved.stageFromJira, undefined);
});

test('applyJira upgrades an old file without stage silently', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  const old: Direction = { ...direction('a'), status: 'testing' };
  delete old.waitingFor;
  old.tickets = old.tickets.map(ticket => ({ ...ticket, jira: { status: 'Open', segments: ['EU'], at: JIRA_AT } }));
  await writeFile(path.join(dataDir, 'directions', 'a.json'), JSON.stringify(old));
  const store = new Store(dataDir, { profile: TEST_PROFILE });

  await store.applyJira([], JIRA_LATER);

  const saved = await savedDirection(store, 'a');
  assert.equal(saved.status, 'in_progress');
  assert.equal(saved.stage, 'in_progress');
  assert.equal(saved.stageFromJira, true);
  assert.deepEqual(saved.events.map(e => e.id), ['e1']);
});

test('applyJira fills a ticket added without a profile once the profile knows it', async t => {
  const dataDir = await tempDataDir(t);
  const created = await new Store(dataDir).createDirection({ title: 'Поиск', ticketKeys: ['APP-1'] });
  const store = new Store(dataDir, { profile: TEST_PROFILE });

  await store.applyJira([{ key: 'APP-1', status: 'In QA', segments: [] }], JIRA_AT);

  const saved = await savedDirection(store, created.id);
  assert.deepEqual([saved.tickets[0].platform, saved.tickets[0].url], ['App', 'https://jira.example.com/browse/APP-1']);
  assert.equal(saved.tickets[0].jira?.status, 'In QA');
  assert.equal(saved.stage, 'testing');
});

test('applyJira keeps the platform and link a ticket was stored with', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'directions'));
  const old: Direction = { ...direction('a'), tickets: [{ key: 'APP-2', platform: 'Legacy', url: 'https://old.example.com/browse/APP-2' }] };
  await writeFile(path.join(dataDir, 'directions', 'a.json'), JSON.stringify(old));
  const store = new Store(dataDir, { profile: TEST_PROFILE });

  await store.applyJira([{ key: 'APP-2', status: 'Open', segments: [] }], JIRA_AT);

  const saved = await savedDirection(store, 'a');
  assert.deepEqual([saved.tickets[0].platform, saved.tickets[0].url], ['Legacy', 'https://old.example.com/browse/APP-2']);
});

test('applyJira restages every direction that holds the key', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const a = await ledDirection(store, 'A', [['APP-1', 'In QA']]);
  const b = await ledDirection(store, 'B', [['APP-1', 'In QA']]);

  await store.applyJira([{ key: 'APP-1', status: 'Open', segments: [] }], JIRA_LATER);

  for (const id of [a.id, b.id]) {
    const saved = await savedDirection(store, id);
    assert.equal(saved.status, 'in_progress', id);
    assert.equal(saved.events.filter(e => e.text === 'Статус: В работе').length, 1, id);
  }
});

test('removeTicket recomputes the stage at once', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'SEO', [['APP-1', 'In QA'], ['WEB-2', 'In Review']]);
  assert.equal(led.status, 'in_review');

  await store.removeTicket(led.id, 'WEB-2');

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'testing');
  assert.deepEqual([saved.events.at(-1)?.text, saved.events.at(-1)?.source], ['Статус: Тестирование', 'jira']);
});

test('setStatus refuses a stage of a Jira-led direction and allows marks and reordering', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'SEO', [['APP-1', 'In Review']]);

  await assert.rejects(
    store.setStatus(led.id, 'testing'),
    (error: unknown) => error instanceof ValidationError && error.message === 'Этап направления «SEO» берётся из Jira (сейчас: В мерж реквесте). Можно поставить пометку: wait, parked',
  );
  assert.equal((await store.setStatus(led.id, 'in_review', { index: 0 })).status, 'in_review');
  const waiting = await store.setStatus(led.id, 'waiting', { waitingFor: 'бэк' });
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.stage, 'in_review');
});

test('clearMark returns a direction to its stage column with a clearing event', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'Пуши', [['APP-1', 'In QA']], { status: 'waiting', waitingFor: 'девопсы' });

  await store.clearMark(led.id);

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'testing');
  assert.equal(saved.waitingFor, undefined);
  const last = saved.events.at(-1);
  assert.deepEqual([last?.text, last?.source, last?.kind], ['Больше не жду: девопсы', 'system', 'status']);
});

test('clearMark of a parked direction whose stage is done sends it to done with two events', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'Карта', [['APP-1', 'Closed']], { status: 'parked' });
  assert.equal(led.status, 'parked');
  assert.equal(led.stage, 'done');

  await store.clearMark(led.id);

  const saved = await savedDirection(store, led.id);
  assert.equal(saved.status, 'done');
  assert.ok(saved.doneAt !== undefined);
  assert.deepEqual(
    saved.events.slice(-2).map(e => [e.text, e.source]),
    [
      ['Вернул из отложенных', 'system'],
      ['Статус: Готово', 'jira'],
    ],
  );
});

test('a done Jira-led direction takes a mark and goes back to done when it is cleared', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const led = await ledDirection(store, 'Тапы', [['APP-1', 'Closed']]);
  assert.equal(led.status, 'done');

  const waiting = await store.setStatus(led.id, 'waiting');
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.stage, 'done');
  assert.equal((await store.clearMark(led.id)).status, 'done');
});

test('setStatus of a manual direction from Жду to its own stage clears the mark', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const created = await store.createDirection({ title: 'Сертификат', status: 'waiting', waitingFor: 'девопсы' });

  const moved = await store.setStatus(created.id, 'in_progress');

  assert.equal(moved.status, 'in_progress');
  assert.equal(moved.waitingFor, undefined);
  assert.equal(moved.events.at(-1)?.text, 'Больше не жду: девопсы');
});

test('setStatus of a manual direction sets its stage and keeps it under a mark', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const created = await store.createDirection({ title: 'Ручное' });

  assert.equal((await store.setStatus(created.id, 'testing')).stage, 'testing');
  const parked = await store.setStatus(created.id, 'parked');
  assert.equal(parked.status, 'parked');
  assert.equal(parked.stage, 'testing');
});

test('setStatus of a manual direction from Жду to its own stage keeps the drop index', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.createDirection({ title: 'Первое' });
  await store.createDirection({ title: 'Второе' });
  const waiting = await store.createDirection({ title: 'Сертификат', status: 'waiting', waitingFor: 'девопсы' });

  const moved = await store.setStatus(waiting.id, 'in_progress', { index: 0 });

  assert.equal(moved.status, 'in_progress');
  assert.equal(moved.order, 0);
});

test('importQuickLinks adds only links whose url is missing anywhere', async t => {
  const dataDir = await tempDataDir(t);
  let commits = 0;
  const store = new Store(dataDir, { onCommit: () => commits++ });
  await store.addQuickLink('Моё', { title: 'Почта (моя)', url: 'https://mail.example.com', description: 'своё описание' });
  await store.addQuickLink('Разработка', { title: 'Jenkins', url: 'https://ci.example.com' });
  commits = 0;

  const groups = [
    { title: 'Каждый день', links: [{ title: 'Почта', url: 'https://mail.example.com', description: 'из профиля' }, { title: 'Мои MR', url: 'git.example.com/jdoe' }] },
    { title: 'Разработка', links: [{ title: 'Swagger', url: 'https://api.example.com/swagger' }] },
  ];
  assert.deepEqual(await store.importQuickLinks(groups), { added: 2, present: 1 });
  assert.equal(commits, 1);
  const linkGroups = (await store.read()).linkGroups;
  assert.deepEqual(
    linkGroups.map(g => ({ title: g.title, links: g.links })),
    [
      { title: 'Моё', links: [{ title: 'Почта (моя)', url: 'https://mail.example.com', description: 'своё описание' }] },
      { title: 'Разработка', links: [{ title: 'Jenkins', url: 'https://ci.example.com' }, { title: 'Swagger', url: 'https://api.example.com/swagger' }] },
      { title: 'Каждый день', links: [{ title: 'Мои MR', url: 'https://git.example.com/jdoe' }] },
    ],
  );

  assert.deepEqual(await store.importQuickLinks(groups), { added: 0, present: 3 });
  assert.equal(commits, 1);
});

test('a run without agent reads as claude', async t => {
  const dataDir = await tempDataDir(t);
  await mkdir(path.join(dataDir, 'runs'), { recursive: true });
  const run = { id: 'r1', template: 'execute', directionId: 'd1', branch: 'dev', title: 'x', startedAt: '2026-11-09T10:00:00.000Z' };
  await writeFile(path.join(dataDir, 'runs', 'r1.json'), JSON.stringify(run));
  await writeFile(path.join(dataDir, 'runs', 'r2.json'), JSON.stringify({ ...run, id: 'r2', agent: 'codex' }));
  const runs = (await new Store(dataDir).read()).runs;
  assert.deepEqual(runs.map(r => [r.id, r.agent ?? 'claude']).sort(), [['r1', 'claude'], ['r2', 'codex']]);
});

test('releaseJiraStages hands the stage back when the profile has no Jira', async t => {
  const dataDir = await tempDataDir(t);
  const led = new Store(dataDir, { profile: TEST_PROFILE });
  const dir = await led.createDirection({ title: 'Фильтры', ticketKeys: ['APP-1'] });
  await led.applyJira([{ key: 'APP-1', status: 'In QA', segments: [] }], '2026-11-09T10:00:00.000Z');
  assert.equal((await led.read()).directions[0].stageFromJira, true);

  assert.equal(await led.releaseJiraStages(), 0);
  const { jira: _jira, ...noJira } = TEST_PROFILE;
  assert.equal(await new Store(dataDir, { profile: noJira }).releaseJiraStages(), 1);
  const released = (await led.read()).directions.find(d => d.id === dir.id);
  assert.equal(released?.stageFromJira, undefined);
  await new Store(dataDir, { profile: noJira }).setStatus(dir.id, 'done');
});

test('seedExample fills empty data once and never again, even after the example is deleted', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  assert.equal(await store.seedExample(), true);
  const state = await store.read();
  assert.equal(state.directions.length, 1);
  const [example] = state.directions;
  assert.equal(example.example, true);
  assert.deepEqual(state.todos.map(item => item.directionId), [example.id]);
  assert.deepEqual(state.notes.map(note => note.directionIds), [[example.id]]);
  assert.ok(state.onboarding?.exampleCreatedAt);

  assert.equal(await store.seedExample(), false);
  await store.deleteDirection(example.id);
  assert.equal(await store.seedExample(), false);
  assert.deepEqual((await store.read()).directions, []);
});

test('seedExample leaves data with only todos or notes alone', async t => {
  const withTodo = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await withTodo.addTodo({ text: 'Дело' });
  const withNote = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await withNote.createNote({ title: 'Заметка' });

  for (const store of [withTodo, withNote]) {
    assert.equal(await store.seedExample(), false);
    assert.deepEqual((await store.read()).directions, []);
  }
});

test('setOnboarding writes onboarding.json and an empty one is not written', async t => {
  const dir = await tempDataDir(t);
  const store = new Store(dir);
  const closed = await store.setOnboarding({ tourClosed: true, stepsHidden: true });
  assert.match(closed.tourClosedAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(closed.stepsHidden, true);
  assert.deepEqual((await store.read()).onboarding, closed);

  await store.setOnboarding({ tourClosed: false, stepsHidden: false });
  await assert.rejects(access(path.join(dir, 'onboarding.json')));
  assert.equal((await store.read()).onboarding, undefined);
});

test('markTabsRead keeps the first time and survives a reload', async t => {
  const dir = await tempDataDir(t);
  const store = new Store(dir);
  await store.markTabsRead(new Date('2026-11-13T09:00:00.000Z'));
  await store.markTabsRead(new Date('2026-11-14T09:00:00.000Z'));
  assert.equal((await store.read()).onboarding?.tabsReadAt, '2026-11-13T09:00:00.000Z');
  assert.equal((await new Store(dir).read()).onboarding?.tabsReadAt, '2026-11-13T09:00:00.000Z');
});

test('setOnboarding tabsRead keeps the first time and false removes it', async t => {
  const store = new Store(await tempDataDir(t));
  await store.markTabsRead(new Date('2026-11-13T09:00:00.000Z'));
  const again = await store.setOnboarding({ tabsRead: true }, new Date('2026-11-14T09:00:00.000Z'));
  assert.equal(again.tabsReadAt, '2026-11-13T09:00:00.000Z');
  const unread = await store.setOnboarding({ tabsRead: false });
  assert.equal('tabsReadAt' in unread, false);
  const marked = await store.setOnboarding({ tabsRead: true }, new Date('2026-11-15T09:00:00.000Z'));
  assert.equal(marked.tabsReadAt, '2026-11-15T09:00:00.000Z');
  assert.equal((await store.read()).onboarding?.tabsReadAt, '2026-11-15T09:00:00.000Z');
});

test('setOnboarding stepsDone records the first time and false removes it', async t => {
  const store = new Store(await tempDataDir(t));
  await store.setOnboarding({ stepsDone: true }, new Date('2026-11-13T09:00:00.000Z'));
  const again = await store.setOnboarding({ stepsDone: true }, new Date('2026-11-14T09:00:00.000Z'));
  assert.equal(again.stepsDoneAt, '2026-11-13T09:00:00.000Z');
  const undone = await store.setOnboarding({ stepsDone: false });
  assert.equal('stepsDoneAt' in undone, false);
  assert.equal((await store.read()).onboarding?.stepsDoneAt, undefined);
});

test('startRun refuses the example and a todo of the example', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.seedExample();
  const { directions, todos } = await store.read();
  const request = { template: 'question' as const, include: [], extra: 'вопрос', branch: 'dev' };
  await assert.rejects(store.startRun({ ...request, directionId: directions[0].id }), /В примере агент не запускается/);
  await assert.rejects(store.startRun({ ...request, todoId: todos[0].id }), /В примере агент не запускается/);
  assert.deepEqual((await store.read()).runs, []);
});

test('startRun takes tabs only without a direction or a todo', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const own = await store.createDirection({ title: 'Своё' });
  const request = { include: [], extra: '', branch: 'dev' };
  const { run, prompt } = await store.startRun({ ...request, template: 'tabs' });
  assert.equal(run.directionId, undefined);
  assert.equal(run.todoId, undefined);
  assert.match(prompt, /worklog-chrome-tabs/);
  await assert.rejects(store.startRun({ ...request, template: 'tabs', directionId: own.id }), /Это поручение не привязано к направлению/);
  await assert.rejects(store.startRun({ ...request, template: 'execute' }), /Поручение должно быть о направлении или деле/);
  assert.equal((await store.read()).runs.length, 1);
});

test('startRun takes the integration template only with its task and without a direction', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const own = await store.createDirection({ title: 'Своё' });
  const request = { include: [], extra: '', branch: 'dev' };
  await assert.rejects(store.startRun({ ...request, template: 'integration' }), /Не указано, какую интеграцию настроить/);
  await assert.rejects(store.startRun({ ...request, template: 'tabs', integration: 'jira-fix' }), /Интеграция указывается только для её настройки/);
  await assert.rejects(store.startRun({ ...request, template: 'integration', integration: 'jira-fix', directionId: own.id }), /не привязано к направлению/);
  const { run } = await store.startRun({ ...request, template: 'integration', integration: 'transcribe-connect' });
  assert.equal(run.integration, 'transcribe-connect');
  assert.equal(run.title, 'Интеграция · подключи расшифровку созвонов в worklog');
  assert.equal((await store.read()).runs[0].integration, 'transcribe-connect');
});

test('deleting the example deletes its todo and note; deleting an own direction only unlinks them', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.seedExample();
  const own = await store.createDirection({ title: 'Своё' });
  await store.addTodo({ text: 'Своё дело', directionId: own.id });
  await store.createNote({ title: 'Своя заметка', directionIds: [own.id] });
  const example = (await store.read()).directions.find(d => d.example === true);
  assert.ok(example);

  await store.deleteDirection(example.id);
  let state = await store.read();
  assert.deepEqual(state.todos.map(item => item.text), ['Своё дело']);
  assert.deepEqual(state.notes.map(note => note.title), ['Своя заметка']);

  await store.deleteDirection(own.id);
  state = await store.read();
  assert.deepEqual(state.todos.map(item => [item.text, item.directionId]), [['Своё дело', undefined]]);
  assert.deepEqual(state.notes.map(note => note.directionIds), [[]]);
});

test('Jira and MR polls leave the fake tickets of the example alone', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.seedExample();
  await store.createDirection({ title: 'Своё', ticketKeys: ['APP-1001'] });

  await store.applyJira([{ key: 'APP-1001', status: 'Closed', segments: [] }], '2026-11-13T10:00:00.000Z');
  const example0 = (await store.read()).directions.find(d => d.example === true);
  assert.ok(example0);
  await store.applyMergeRequests(new Map([[example0.id, [{ name: 'feature/APP-1001_WEB-1002', mr: 7 }]]]));

  const example = (await store.read()).directions.find(d => d.example === true);
  assert.deepEqual(example?.tickets.map(ticket => [ticket.url, ticket.jira]), [['', undefined], ['', undefined]]);
  assert.ok(!example?.links.some(link => link.title === 'MR !7'));
});

test('deleting the example keeps a note that is also about an own direction', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  await store.seedExample();
  const own = await store.createDirection({ title: 'Своё' });
  const example = (await store.read()).directions.find(d => d.example === true);
  assert.ok(example);
  await store.createNote({ title: 'Общая', directionIds: [example.id, own.id] });

  await store.deleteDirection(example.id);

  assert.deepEqual((await store.read()).notes.map(note => [note.title, note.directionIds]), [['Общая', [own.id]]]);
});

test('a todo «в день» keeps its kind, loses it with the due date, and needs a due date', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const todo = await store.addTodo({ text: 'Продлить пропуск', due: '2030-01-07', onDay: true });
  assert.equal(todo.onDay, true);
  assert.equal(todo.liftedOn, undefined);
  assert.equal('onDay' in (await store.updateTodo(todo.id, { onDay: false })), false);
  assert.equal((await store.updateTodo(todo.id, { onDay: true })).onDay, true);
  const cleared = await store.updateTodo(todo.id, { due: null });
  assert.equal('onDay' in cleared, false);
  assert.equal('liftedOn' in cleared, false);
  await assert.rejects(store.updateTodo(todo.id, { onDay: true }), ValidationError);
  await assert.rejects(store.addTodo({ text: 'Без срока', onDay: true }), ValidationError);
});

test('a todo «в день» added for today goes under the open routine, as a lifted one', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const due = localDate(new Date());
  await store.addTodo({ text: 'Обычное' });
  await store.addRepeat({ text: 'Почта', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] });
  await store.applyRepeats();
  assert.equal((await store.addTodo({ text: 'Сегодня', due, onDay: true })).liftedOn, due);
  assert.deepEqual((await store.read()).todos.map(todo => todo.text), ['Почта', 'Сегодня', 'Обычное']);
});

test('applyRepeats lifts a todo «в день» on its day under the routine, once', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  // Monday
  const monday = new Date(2030, 0, 7, 9);
  const day = await store.addTodo({ text: 'Продлить пропуск', due: '2030-01-07', onDay: true });
  await store.addTodo({ text: 'Обычное' });
  const rule = await store.addRepeat({ text: 'Почта', days: ['mon'] });
  assert.equal(await store.applyRepeats(monday), 1);
  let todos = (await store.read()).todos;
  assert.deepEqual(todos.map(todo => todo.text), ['Почта', 'Продлить пропуск', 'Обычное']);
  assert.equal(todos[0].repeatId, rule.id);
  assert.equal(todos[1].liftedOn, '2030-01-07');

  await store.moveTodo(day.id, 2);
  assert.equal(await store.applyRepeats(new Date(2030, 0, 7, 15)), 0);
  todos = (await store.read()).todos;
  assert.deepEqual(todos.map(todo => todo.text), ['Почта', 'Обычное', 'Продлить пропуск']);
});

test('a todo made «в день» for today or earlier by an edit stays where it is', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const today = localDate(new Date());
  const deadline = await store.addTodo({ text: 'Сдать отчёт', due: '2020-01-06' });
  assert.equal((await store.updateTodo(deadline.id, { onDay: true })).liftedOn, '2020-01-06');
  const later = await store.addTodo({ text: 'Продлить пропуск', due: '2099-04-01', onDay: true });
  assert.equal((await store.updateTodo(later.id, { due: today })).liftedOn, today);
  await store.addTodo({ text: 'Обычное' });
  assert.equal(await store.applyRepeats(), 0);
  assert.deepEqual((await store.read()).todos.map(todo => todo.text), ['Обычное', 'Продлить пропуск', 'Сдать отчёт']);
});

test('mergeDirection: всё влитого переезжает в направление, влитое исчезает, в ленте строка об объединении', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  const into = await store.createDirection({ title: 'Карта пунктов', ticketKeys: ['APP-101'] });
  const from = await store.createDirection({ title: 'Ошибки карты', ticketKeys: ['APP-101', 'WEB-102'] });
  const other = await store.createDirection({ title: 'Промокоды' });
  await store.setDirectionBranch(from.id, 'feature/WEB-102-errors');
  await store.addLink(into.id, { url: 'https://example.com/brd', title: 'BRD' });
  await store.addLink(from.id, { url: 'https://example.com/brd', title: 'BRD копия' });
  await store.addLink(from.id, { url: 'https://example.com/figma', title: 'Макет' });
  await store.addEvent(from.id, 'Олег подтвердил баг', 'manual');
  const todo = await store.addTodo({ text: 'Поправить текст ошибки', directionId: from.id });
  const kept = await store.addTodo({ text: 'Чужое дело', directionId: other.id });
  await store.addRepeat({ text: 'Проверить стенд', days: ['mon'], directionId: from.id });
  await store.createNote({ title: 'Ключ карты', directionIds: [from.id, into.id] });
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  await store.addAgreement({ text: 'Тексты ошибок — от дизайна', participantIds: [oleg.id], directionId: from.id });
  await store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [oleg.id], directionIds: [from.id, other.id] });
  await store.startRun({ template: 'execute', directionId: from.id, include: [], extra: '', branch: 'dev' });

  const merged = await store.mergeDirection(from.id, into.id);

  const state = await store.read();
  assert.deepEqual(state.directions.map(d => d.id), [into.id, other.id]);
  assert.equal(merged.title, 'Карта пунктов');
  assert.deepEqual(merged.tickets.map(ticket => ticket.key), ['APP-101', 'WEB-102']);
  assert.deepEqual(merged.links.map(link => link.title), ['BRD', 'Макет']);
  assert.equal(merged.branch, 'feature/WEB-102-errors');
  assert.deepEqual(merged.events.map(event => event.text), ['Олег подтвердил баг', 'Объединено с «Ошибки карты»']);
  assert.equal(state.todos.find(item => item.id === todo.id)?.directionId, into.id);
  assert.equal(state.todos.find(item => item.id === kept.id)?.directionId, other.id);
  assert.equal(state.repeats[0]?.directionId, into.id);
  assert.deepEqual(state.notes[0]?.directionIds, [into.id]);
  assert.equal(state.agreements[0]?.directionId, into.id);
  assert.deepEqual(state.calls[0]?.directionIds, [into.id, other.id]);
  assert.equal(state.runs[0]?.directionId, into.id);
});

test('mergeDirection: тот же MR с другим хвостом адреса не дублируется', async t => {
  const store = new Store(await tempDataDir(t), { profile: TEST_PROFILE });
  const into = await store.createDirection({ title: 'SEO' });
  const from = await store.createDirection({ title: 'Тексты' });
  await store.addLink(into.id, { url: MR_3015, title: 'MR !3015', kind: 'mr' });
  await store.addLink(from.id, { url: `${MR_3015}/diffs`, title: 'MR !3015', kind: 'mr' });
  await store.addLink(from.id, { url: 'https://example.com/page/', title: 'Страница' });
  await store.addLink(into.id, { url: 'https://example.com/page', title: 'Страница' });

  await store.mergeDirection(from.id, into.id);

  assert.deepEqual((await store.read()).directions[0].links.map(link => link.url), [MR_3015, 'https://example.com/page']);
});

test('mergeDirection: своя ветка направления остаётся; с самим собой и с примером не объединяет', async t => {
  const dataDir = await tempDataDir(t);
  const store = new Store(dataDir, { profile: TEST_PROFILE });
  assert.equal(await store.seedExample(), true);
  const into = await store.createDirection({ title: 'Карта пунктов', ticketKeys: ['APP-101'] });
  const from = await store.createDirection({ title: 'Ошибки карты', ticketKeys: ['WEB-102'] });
  await store.setDirectionBranch(into.id, 'feature/APP-101');
  await store.setDirectionBranch(from.id, 'feature/WEB-102');
  assert.equal((await store.mergeDirection(from.id, into.id)).branch, 'feature/APP-101');

  await assert.rejects(store.mergeDirection(into.id, into.id), /с самим собой/);
  await assert.rejects(store.mergeDirection('nope', into.id), /Направление не найдено/);
  const example = (await store.read()).directions.find(d => d.example === true);
  assert.ok(example);
  await assert.rejects(store.mergeDirection(example.id, into.id), /пример/);
  await assert.rejects(store.mergeDirection(into.id, example.id), /пример/);
  assert.equal((await store.read()).directions.length, 2);
});
