import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mentionToken } from '../shared/model.ts';
import { ConflictError, Store, ValidationError } from './store.ts';

async function tempStore(t: TestContext): Promise<{ store: Store; dir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-colleagues-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { store: new Store(dir), dir };
}

test('createColleague: проверяет имя, день рождения и зоны', async t => {
  const { store, dir } = await tempStore(t);
  const oleg = await store.createColleague({ name: ' Олег  Смирнов ', areas: [' бэк ', '', 'бэк', 'платежи'], birthday: '03-14', position: ' Бэкенд ' });
  assert.equal(oleg.name, 'Олег Смирнов');
  assert.deepEqual(oleg.areas, ['бэк', 'платежи']);
  assert.equal(oleg.position, 'Бэкенд');
  assert.equal(oleg.birthday, '03-14');
  assert.equal(oleg.team, undefined);
  await access(path.join(dir, 'colleagues.json'));
  await assert.rejects(store.createColleague({ name: ' ' }), ValidationError);
  await assert.rejects(store.createColleague({ name: 'олег смирнов' }), /уже есть/);
  await assert.rejects(store.createColleague({ name: 'Марина', birthday: '14.03' }), /ММ-ДД/);
  await assert.rejects(store.createColleague({ name: 'Марина [QA]' }), ValidationError);
});

test('updateColleague: архив, снятие полей, updatedAt только при изменении', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов', team: 'Платежи', birthday: '03-14' });
  const same = await store.updateColleague(oleg.id, { team: 'Платежи' });
  assert.equal(same.updatedAt, oleg.updatedAt);
  const archived = await store.updateColleague(oleg.id, { archived: true, team: null, birthday: null });
  assert.ok(archived.archivedAt !== undefined);
  assert.equal(archived.team, undefined);
  assert.equal(archived.birthday, undefined);
  const back = await store.updateColleague(oleg.id, { archived: false });
  assert.equal(back.archivedAt, undefined);
  await store.createColleague({ name: 'Марина Соколова' });
  await assert.rejects(store.updateColleague(oleg.id, { name: 'марина соколова' }), /уже есть/);
});

test('deleteColleague: участника не удалить, иначе метки становятся именем', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const marina = await store.createColleague({ name: 'Марина Соколова' });
  const m = mentionToken(marina);
  const direction = await store.createDirection({ title: 'Карта', status: 'waiting', waitingFor: m });
  await store.addEvent(direction.id, `${m} подтвердила`, 'manual');
  await store.addTodo({ text: `спросить ${m}`, requestedBy: m });
  await store.createNote({ title: 'Оплата', body: `${m} тестирует` });
  await store.addAgreement({ text: 'договорились', participantIds: [oleg.id] });
  const call = await store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [oleg.id], summary: `с ${m}`, outcomes: [`${m} проверит`] });
  await assert.rejects(store.deleteColleague(oleg.id), ConflictError);
  await store.deleteColleague(marina.id);
  const state = await store.read();
  assert.deepEqual(state.colleagues.map(c => c.id), [oleg.id]);
  assert.equal(state.directions[0].waitingFor, 'Марина Соколова');
  assert.equal(state.directions[0].events.at(-1)?.text, 'Марина Соколова подтвердила');
  assert.equal(state.todos[0].text, 'спросить Марина Соколова');
  assert.equal(state.todos[0].requestedBy, 'Марина Соколова');
  assert.equal(state.notes[0].body, 'Марина Соколова тестирует');
  const savedCall = state.calls.find(c => c.id === call.id);
  assert.equal(savedCall?.summary, 'с Марина Соколова');
  assert.deepEqual(savedCall?.outcomes, ['Марина Соколова проверит']);
});

test('addAgreement: участники, дата по умолчанию, направление', async t => {
  const { store, dir } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  await assert.rejects(store.addAgreement({ text: 'x', participantIds: [] }), /никого/);
  await assert.rejects(store.addAgreement({ text: 'x', participantIds: ['nope'] }), /Нет коллеги/);
  await assert.rejects(store.addAgreement({ text: 'x', participantIds: [oleg.id], directionId: 'nope' }), /не найдено/i);
  await assert.rejects(store.addAgreement({ text: 'x', participantIds: [oleg.id], date: '01.12' }), ValidationError);
  const agreement = await store.addAgreement({ text: ' 409 — повторите позже ', participantIds: [oleg.id, oleg.id], url: 'chat.example.com/m/1' });
  assert.equal(agreement.text, '409 — повторите позже');
  assert.deepEqual(agreement.participantIds, [oleg.id]);
  assert.match(agreement.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(agreement.url, 'https://chat.example.com/m/1');
  await access(path.join(dir, 'agreements.json'));
  await store.deleteAgreement(agreement.id);
  assert.deepEqual((await store.read()).agreements, []);
});

test('созвоны: запись в файл, правка, удаление снимает ссылку у дел', async t => {
  const { store, dir } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  await assert.rejects(store.addCall({ startedAt: 'вчера', participantIds: [oleg.id] }), /Время/);
  await assert.rejects(store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [oleg.id], durationMin: 0 }), /Длительность/);
  const call = await store.addCall({ startedAt: '2026-12-01T12:00:00Z', durationMin: 30, participantIds: [oleg.id], outcomes: [' бэк отдаёт status ', ''], transcript: '\n\nОлег: привет\r\n---\nМарина: ок\n\n' });
  assert.deepEqual(call.outcomes, ['бэк отдаёт status']);
  assert.match(await readFile(path.join(dir, 'calls', `${call.id}.md`), 'utf8'), /Олег: привет/);
  assert.deepEqual((await store.read()).calls, [call]);
  await assert.rejects(store.addTodo({ text: 'x', callId: 'nope' }), /Созвон не найден/);
  const todo = await store.addTodo({ text: 'сделать экран ошибки', callId: call.id });
  assert.equal(todo.callId, call.id);
  const edited = await store.updateCall(call.id, { summary: ' формат статуса ' });
  assert.equal(edited.summary, 'формат статуса');
  await store.deleteCall(call.id);
  const state = await store.read();
  assert.deepEqual(state.calls, []);
  assert.equal(state.todos[0].callId, undefined);
});

test('удаление направления оставляет созвоны и договорённости без него', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const direction = await store.createDirection({ title: 'Карта' });
  await store.addCall({ startedAt: '2026-12-01T12:00:00Z', participantIds: [oleg.id], directionIds: [direction.id] });
  await store.addAgreement({ text: 'x', participantIds: [oleg.id], directionId: direction.id });
  await store.deleteDirection(direction.id);
  const state = await store.read();
  assert.deepEqual(state.calls[0].directionIds, []);
  assert.equal(state.agreements[0].directionId, undefined);
});

test('старые данные без новых файлов читаются пустыми списками', async t => {
  const { store } = await tempStore(t);
  const state = await store.read();
  assert.deepEqual([state.colleagues, state.calls, state.agreements], [[], [], []]);
});

test('поручение агенту: название запуска с простыми именами', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const todo = await store.addTodo({ text: `спросить ${mentionToken(oleg)} про статус` });
  const { run } = await store.startRun({ template: 'execute', todoId: todo.id, include: [], extra: '', branch: 'dev' });
  assert.doesNotMatch(run.title, /@\[/);
  assert.match(run.title, /Олег Смирнов/);
});

test('updateColleague: ссылка на переписку — https, снимается null', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const linked = await store.updateColleague(oleg.id, { chat: ' https://chat.example.com/direct/olegs ' });
  assert.equal(linked.chat, 'https://chat.example.com/direct/olegs');
  assert.equal((await store.updateColleague(oleg.id, { chat: null })).chat, undefined);
  for (const bad of ['http://chat.example.com/direct/olegs', 'chat.example.com', 'ftp://chat.example.com']) {
    await assert.rejects(store.updateColleague(oleg.id, { chat: bad }), /Ссылка на переписку — https-ссылка/, bad);
  }
  await assert.rejects(store.createColleague({ name: 'Марина', chat: 'http://chat.example.com/x' }), ValidationError);
  assert.equal((await store.createColleague({ name: 'Яна', chat: 'https://chat.example.com/direct/yana' })).chat, 'https://chat.example.com/direct/yana');
});

test('updateColleague: chatReadAt пишется и снимается, не-дата отклоняется', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const at = '2026-12-03T10:05:00.000Z';
  assert.equal((await store.updateColleague(oleg.id, { chatReadAt: at })).chatReadAt, at);
  assert.equal((await store.read()).colleagues[0].chatReadAt, at);
  assert.equal((await store.updateColleague(oleg.id, { chatReadAt: null })).chatReadAt, undefined);
  await assert.rejects(store.updateColleague(oleg.id, { chatReadAt: 'вчера' }), ValidationError);
});

test('день рождения месяцем: хранится как ММ', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов', birthday: '10' });
  assert.equal(oleg.birthday, '10');
  await assert.rejects(store.updateColleague(oleg.id, { birthday: '3' }), ValidationError);
  await assert.rejects(store.updateColleague(oleg.id, { birthday: '13' }), ValidationError);
});

test('зоны: запятая разделяет зоны — при записи и в старых данных', async t => {
  const { store, dir } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов', areas: ['бэк: платежи, выплаты', 'бэк: платежи'] });
  assert.deepEqual(oleg.areas, ['бэк: платежи', 'выплаты']);
  const at = '2026-12-01T10:00:00.000Z';
  await writeFile(path.join(dir, 'colleagues.json'), JSON.stringify([{ id: 'm1', name: 'Марина Соколова', areas: ['QA: веб, мобильные', 'релизы'], createdAt: at, updatedAt: at }]));
  const [marina] = (await new Store(dir).read()).colleagues;
  assert.deepEqual(marina.areas, ['QA: веб', 'мобильные', 'релизы']);
});

test('updateAgreement: текст, участники, дата, направление и ссылка; пустые участники и чужой id — ошибка', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const marina = await store.createColleague({ name: 'Марина Соколова' });
  const direction = await store.createDirection({ title: 'Карта пунктов' });
  const agreement = await store.addAgreement({ text: 'черновик', participantIds: [oleg.id], date: '2026-11-01', directionId: direction.id, url: 'https://chat.example.com/m/1' });
  const edited = await store.updateAgreement(agreement.id, { text: ' 409 — повторите позже ', participantIds: [oleg.id, marina.id], date: '2026-11-02', directionId: null, url: null });
  assert.deepEqual(
    { text: edited.text, participantIds: edited.participantIds, date: edited.date, directionId: edited.directionId, url: edited.url },
    { text: '409 — повторите позже', participantIds: [oleg.id, marina.id], date: '2026-11-02', directionId: undefined, url: undefined },
  );
  assert.equal((await store.updateAgreement(agreement.id, { url: 'chat.example.com/m/2' })).url, 'https://chat.example.com/m/2');
  await assert.rejects(store.updateAgreement(agreement.id, { participantIds: [] }), ValidationError);
  await assert.rejects(store.updateAgreement('nope', { text: 'x' }), /Договорённость не найдена/);
});
