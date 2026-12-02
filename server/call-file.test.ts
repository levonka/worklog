import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Call } from '../shared/model.ts';
import { parseCall, serializeCall } from './call-file.ts';

const CALL: Call = {
  id: 'k1',
  startedAt: '2026-12-01T12:00:00.000Z',
  durationMin: 34,
  participantIds: ['a2', 'a3'],
  directionId: 'd1',
  summary: 'формат статуса',
  outcomes: ['бэк отдаёт status', 'ошибки 409 — «повторите позже»'],
  transcript: 'Олег: привет\n---\n\nМарина: ок',
  createdAt: '2026-12-01T13:00:00.000Z',
  updatedAt: '2026-12-01T13:00:00.000Z',
};

test('файл созвона читается тем же созвоном', () => {
  assert.deepEqual(parseCall('k1', serializeCall(CALL)), CALL);
});

test('созвон без расшифровки, длительности и направления', () => {
  const bare: Call = { id: 'k2', startedAt: CALL.startedAt, participantIds: ['a2'], summary: '', outcomes: [], transcript: '', createdAt: CALL.createdAt, updatedAt: CALL.updatedAt };
  assert.deepEqual(parseCall('k2', serializeCall(bare)), bare);
});

test('чужой текст — не созвон', () => {
  assert.equal(parseCall('x', 'просто текст'), null);
  assert.equal(parseCall('x', '---\ntitle: "заметка"\n---\n\nтело'), null);
});
