import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Colleague, Note } from './model.ts';
import { noteStale, noteVerifiedAt } from './model.ts';

const NOW = new Date('2026-12-09T12:00:00.000Z');
const note = (fields: Partial<Note> = {}): Note => ({ id: 'n1', title: 'Т', body: '', directionIds: [], files: [], urls: [], createdAt: '2026-11-01T09:00:00.000Z', updatedAt: '2026-11-01T09:00:00.000Z', ...fields });
const person = (id: string, archivedAt?: string): Colleague => ({ id, name: `Имя ${id}`, areas: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...(archivedAt === undefined ? {} : { archivedAt }) });

test('noteVerifiedAt: отметка «проверено», иначе дата создания', () => {
  assert.equal(noteVerifiedAt(note()), '2026-11-01T09:00:00.000Z');
  assert.equal(noteVerifiedAt(note({ verifiedAt: '2026-12-01T09:00:00.000Z' })), '2026-12-01T09:00:00.000Z');
});

test('noteStale: свежая — null; старше 180 дней — «давно»; упомянутый коллега ушёл после проверки — его имя', () => {
  const people = [person('a1'), person('a2', '2026-11-20T00:00:00.000Z')];
  assert.equal(noteStale(note({ body: 'с @[Имя a1](a1)' }), people, NOW), null);
  assert.deepEqual(noteStale(note({ createdAt: '2026-06-01T09:00:00.000Z' }), people, NOW), { old: true, archived: [] });
  assert.deepEqual(noteStale(note({ body: 'спросить @[Имя a2](a2)' }), people, NOW), { old: false, archived: ['Имя a2'] });
  assert.equal(noteStale(note({ body: 'спросить @[Имя a2](a2)', verifiedAt: '2026-11-25T00:00:00.000Z' }), people, NOW), null);
  assert.equal(noteStale(note({ createdAt: '2026-06-01T09:00:00.000Z', verifiedAt: '2026-12-01T00:00:00.000Z' }), people, NOW), null);
});
