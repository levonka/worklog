import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Call } from '../shared/model.ts';
import { parseCall, serializeCall } from './call-file.ts';
import { serializeFrontMatter } from './note-file.ts';

const AT = '2026-12-01T13:00:00.000Z';

const BARE: Call = {
  id: 'k2',
  startedAt: '2026-12-01T12:00:00.000Z',
  participantIds: ['a2'],
  guests: [],
  directionIds: [],
  attended: true,
  summary: '',
  forMe: [],
  topics: [],
  promises: [],
  outcomes: [],
  open: [],
  next: [],
  frames: [],
  transcript: '',
  createdAt: AT,
  updatedAt: AT,
};

const FULL: Call = {
  ...BARE,
  id: 'k1',
  title: 'Планёрка склада',
  durationMin: 34,
  participantIds: ['a2', 'a3'],
  guests: ['Пётр из подрядчика'],
  directionIds: ['d1', 'd2'],
  attended: false,
  readAt: AT,
  summary: 'формат статуса',
  forMe: ['поменять кэш'],
  topics: [
    { title: 'Статусы', at: 406, text: 'бэк отдаёт status' },
    { title: 'Разное', text: '' },
  ],
  promises: [
    { id: 'p1', colleagueId: 'a2', text: 'схема', doneAt: AT },
    { id: 'p2', guest: 'Пётр из подрядчика', text: 'макет' },
  ],
  outcomes: ['бэк отдаёт status', 'ошибки 409 — «повторите позже»'],
  open: ['кто платит'],
  next: ['бюджет'],
  recording: '/tmp/call.mov',
  frames: [{ file: 'f1.jpg', at: 1470, caption: 'схема старта' }],
  transcript: 'Олег: привет\n---\n\nМарина: ок',
};

test('файл созвона со всеми полями читается тем же созвоном', () => {
  assert.deepEqual(parseCall('k1', serializeCall(FULL)), FULL);
});

test('минимальный созвон: пустые списки и «был» в файл не пишутся', () => {
  const text = serializeCall(BARE);
  for (const key of ['guests', 'directions', 'attended', 'forMe', 'topics', 'promises', 'open', 'next', 'frames']) {
    assert.doesNotMatch(text, new RegExp(`^${key}:`, 'm'), key);
  }
  assert.deepEqual(parseCall('k2', text), BARE);
});

test('старый файл с одним направлением читается в новом виде', () => {
  const old = serializeFrontMatter(
    [
      ['startedAt', BARE.startedAt],
      ['participants', ['a2']],
      ['direction', 'd1'],
      ['summary', 'старое'],
      ['outcomes', ['итог']],
      ['createdAt', AT],
      ['updatedAt', AT],
    ],
    'текст',
  );
  assert.deepEqual(parseCall('k3', old), { ...BARE, id: 'k3', directionIds: ['d1'], summary: 'старое', outcomes: ['итог'], transcript: 'текст' });
});

test('битые новые поля — не созвон', () => {
  assert.equal(parseCall('x', serializeCall({ ...FULL, topics: [] }).replace(/^summary:/m, 'topics: [{"text":"без заголовка"}]\nsummary:')), null);
  assert.equal(parseCall('x', serializeCall({ ...FULL, promises: [] }).replace(/^summary:/m, 'promises: [{"id":"p1"}]\nsummary:')), null);
  assert.equal(parseCall('x', serializeCall({ ...FULL, frames: [] }).replace(/^summary:/m, 'frames: [{"caption":"x"}]\nsummary:')), null);
  assert.equal(parseCall('x', serializeCall(BARE).replace(/^summary:/m, 'attended: "нет"\nsummary:')), null);
});

test('чужой текст — не созвон', () => {
  assert.equal(parseCall('x', 'просто текст'), null);
  assert.equal(parseCall('x', '---\ntitle: "заметка"\n---\n\nтело'), null);
});
