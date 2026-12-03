import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CallFrame } from '../shared/model.ts';
import { Store } from './store.ts';

const AT = '2026-12-01T12:00:00Z';

async function tempStore(t: TestContext): Promise<{ store: Store; dir: string }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-calls-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { store: new Store(dir), dir };
}

test('addCall: гость без коллег, никого — ошибка, направления по порядку', async t => {
  const { store } = await tempStore(t);
  const guestOnly = await store.addCall({ startedAt: AT, participantIds: [], guests: [' Пётр ', '', 'Пётр'] });
  assert.deepEqual(guestOnly.guests, ['Пётр']);
  await assert.rejects(store.addCall({ startedAt: AT, participantIds: [] }), /Участники: никого нет/);
  const map = await store.createDirection({ title: 'Карта' });
  const promo = await store.createDirection({ title: 'Промокоды' });
  const both = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'], directionIds: [promo.id, map.id, promo.id] });
  assert.deepEqual(both.directionIds, [promo.id, map.id]);
  await assert.rejects(store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'], directionIds: ['nope'] }), /не найдено/i);
});

test('updateCall: обещания сохраняют «выполнено», название снимается, «был» убирает прочитано', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const call = await store.addCall({ startedAt: AT, participantIds: [oleg.id], title: 'Планёрка', attended: false, promises: [{ colleagueId: oleg.id, text: 'схема' }] });
  const done = await store.setCallPromiseDone(call.id, call.promises[0].id, true);
  assert.ok(done.promises[0].doneAt !== undefined);
  const replaced = await store.updateCall(call.id, { promises: [{ colleagueId: oleg.id, text: 'схема' }, { guest: 'Пётр', text: 'макет' }] });
  assert.equal(replaced.promises[0].id, call.promises[0].id);
  assert.ok(replaced.promises[0].doneAt !== undefined);
  assert.equal(replaced.promises[1].doneAt, undefined);
  const read = await store.setCallRead(call.id, true);
  assert.ok(read.readAt !== undefined);
  const untitled = await store.updateCall(call.id, { title: null, attended: true });
  assert.equal(untitled.title, undefined);
  assert.equal(untitled.readAt, undefined);
});

test('setCallRead и setCallPromiseDone: снятие и ошибки', async t => {
  const { store } = await tempStore(t);
  const absent = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'], attended: false, promises: [{ guest: 'Пётр', text: 'макет' }] });
  await store.setCallRead(absent.id, true);
  assert.equal((await store.setCallRead(absent.id, false)).readAt, undefined);
  const promiseId = absent.promises[0].id;
  await store.setCallPromiseDone(absent.id, promiseId, true);
  assert.equal((await store.setCallPromiseDone(absent.id, promiseId, false)).promises[0].doneAt, undefined);
  await assert.rejects(store.setCallPromiseDone(absent.id, 'nope', true), /Обещание не найдено/);
  const attended = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'] });
  await assert.rejects(store.setCallRead(attended.id, true), /всегда прочитан/);
});

test('кадры: файл должен лежать в папке созвона, не больше 8', async t => {
  const { store } = await tempStore(t);
  const call = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'] });
  const frame = (file: string): CallFrame => ({ file, caption: 'схема' });
  await assert.rejects(store.updateCall(call.id, { frames: [frame('nope.jpg')] }), /Нет файла кадра: nope\.jpg/);
  const dir = store.callFramesDir(call.id);
  await mkdir(dir, { recursive: true });
  const files = Array.from({ length: 9 }, (_, i) => `f${i}.jpg`);
  for (const file of files) await writeFile(path.join(dir, file), 'x');
  const saved = await store.updateCall(call.id, { frames: [frame('f0.jpg')] });
  assert.deepEqual(saved.frames, [frame('f0.jpg')]);
  await assert.rejects(store.updateCall(call.id, { frames: files.map(frame) }), /Кадров больше 8/);
});

test('удаление направления вычёркивает его из созвона', async t => {
  const { store } = await tempStore(t);
  const map = await store.createDirection({ title: 'Карта' });
  const promo = await store.createDirection({ title: 'Промокоды' });
  const call = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'], directionIds: [map.id, promo.id] });
  await store.deleteDirection(promo.id);
  assert.deepEqual((await store.read()).calls.find(c => c.id === call.id)?.directionIds, [map.id]);
});

test('папки кадров: удаление созвона их не трогает, чистка при старте убирает лишние', async t => {
  const { store } = await tempStore(t);
  const gone = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'] });
  const kept = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'] });
  for (const call of [gone, kept]) {
    await mkdir(store.callFramesDir(call.id), { recursive: true });
    await writeFile(path.join(store.callFramesDir(call.id), 'f.jpg'), 'x');
  }
  await store.updateCall(kept.id, { frames: [{ file: 'f.jpg', caption: '' }] });
  await writeFile(path.join(store.callFramesDir(kept.id), 'old.jpg'), 'x');
  await writeFile(path.join(store.callFramesDir(kept.id), 'new.jpg'), 'x');
  const hoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(path.join(store.callFramesDir(kept.id), 'old.jpg'), hoursAgo, hoursAgo);
  await store.deleteCall(gone.id);
  await access(path.join(store.callFramesDir(gone.id), 'f.jpg'));
  await store.pruneCallFolders();
  await assert.rejects(access(store.callFramesDir(gone.id)), /ENOENT/);
  await access(path.join(store.callFramesDir(kept.id), 'f.jpg'));
  await assert.rejects(access(path.join(store.callFramesDir(kept.id), 'old.jpg')), /ENOENT/);
  await access(path.join(store.callFramesDir(kept.id), 'new.jpg'));
  assert.equal((await store.read()).calls.length, 1);
});

test('дела: заметка при создании, привязка к созвону правкой', async t => {
  const { store } = await tempStore(t);
  const todo = await store.addTodo({ text: 'прочесть', note: ' контекст ' });
  assert.equal(todo.note, 'контекст');
  await assert.rejects(store.updateTodo(todo.id, { callId: 'nope' }), /Созвон не найден/);
  const call = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'] });
  assert.equal((await store.updateTodo(todo.id, { callId: call.id })).callId, call.id);
  assert.equal((await store.updateTodo(todo.id, { callId: null })).callId, undefined);
});

test('удаление коллеги: обещавший — в архив, упоминания в блоках становятся текстом', async t => {
  const { store } = await tempStore(t);
  const oleg = await store.createColleague({ name: 'Олег Смирнов' });
  const vera = await store.createColleague({ name: 'Вера Козлова' });
  await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'], promises: [{ colleagueId: oleg.id, text: 'схема' }] });
  await assert.rejects(store.deleteColleague(oleg.id), /в архив/);
  const v = `@[Вера Козлова](${vera.id})`;
  const call = await store.addCall({
    startedAt: AT, participantIds: [], guests: ['Пётр'],
    forMe: [`спросить ${v}`], topics: [{ title: `Тема ${v}`, text: `текст ${v}` }], promises: [{ guest: 'Пётр', text: `отдать ${v}` }], open: [`решит ${v}`], next: [`позвать ${v}`],
  });
  await store.deleteColleague(vera.id);
  const after = (await store.read()).calls.find(c => c.id === call.id);
  assert.deepEqual(after?.forMe, ['спросить Вера Козлова']);
  assert.deepEqual(after?.topics, [{ title: 'Тема Вера Козлова', text: 'текст Вера Козлова' }]);
  assert.equal(after?.promises[0].text, 'отдать Вера Козлова');
  assert.deepEqual([after?.open, after?.next], [['решит Вера Козлова'], ['позвать Вера Козлова']]);
});

test('кадр: только своё имя файла, «..» и пути — ошибка', async t => {
  const { store } = await tempStore(t);
  const call = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'] });
  for (const file of ['..', '../x.jpg', 'a/b.jpg', 'X.JPG']) {
    await assert.rejects(store.updateCall(call.id, { frames: [{ file, caption: '' }] }), /Нет файла кадра/, file);
  }
});

test('прочитано и «выполнено» меняют updatedAt, кадры несуществующего созвона — «Созвон не найден»', async t => {
  const { store } = await tempStore(t);
  const absent = await store.addCall({ startedAt: AT, participantIds: [], guests: ['Пётр'], attended: false, promises: [{ guest: 'Пётр', text: 'макет' }] });
  await new Promise(resolve => setTimeout(resolve, 5));
  const read = await store.setCallRead(absent.id, true);
  assert.notEqual(read.updatedAt, absent.updatedAt);
  await new Promise(resolve => setTimeout(resolve, 5));
  const done = await store.setCallPromiseDone(absent.id, absent.promises[0].id, true);
  assert.notEqual(done.updatedAt, read.updatedAt);
  await assert.rejects(store.updateCall('nope', { frames: [{ file: 'abc.jpg', caption: '' }] }), /Созвон не найден/);
});
