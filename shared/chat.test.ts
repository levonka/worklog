import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatDirect, Colleague } from './model.ts';
import { chatUnreadIds, directColleague } from './model.ts';

const ORIGIN = 'https://chat.example.com';
const AT = '2026-12-01T10:00:00.000Z';
const person = (id: string, name: string, extra: Partial<Colleague> = {}): Colleague => ({ id, name, areas: [], createdAt: AT, updatedAt: AT, ...extra });
const OLEG = person('a1', 'Олег Смирнов', { chat: `${ORIGIN}/direct/smirnov_ol`, chatReadAt: '2026-12-03T09:00:00.000Z' });
const VERA = person('a2', 'Вера Котова', { chat: `${ORIGIN}/direct/RoomVeraAbCdEfGhIjK` });
const GONE = person('a3', 'Анна Белова', { chat: `${ORIGIN}/direct/belova_ab`, archivedAt: AT });
const FOREIGN = person('a4', 'Пётр Орлов', { chat: 'https://other.example.com/direct/orlov_pa' });
const PEOPLE = [OLEG, VERA, GONE, FOREIGN];
const direct = (roomId: string, login: string, lastAt?: string): ChatDirect => ({ roomId, login, messages: 3, ...(lastAt === undefined ? {} : { lastAt }) });

test('directColleague: по логину или id комнаты в ссылке своего чата', () => {
  assert.equal(directColleague(direct('r1', 'smirnov_ol'), PEOPLE, ORIGIN)?.id, 'a1');
  assert.equal(directColleague(direct('RoomVeraAbCdEfGhIjK', 'kotova_vs'), PEOPLE, ORIGIN)?.id, 'a2');
  assert.equal(directColleague(direct('r4', 'orlov_pa'), PEOPLE, ORIGIN), undefined);
  assert.equal(directColleague(direct('r5', 'nobody'), PEOPLE, ORIGIN), undefined);
});

test('chatUnreadIds: последнее сообщение после отметки или отметки нет; архив и пустые — нет', () => {
  const directs = [
    direct('r1', 'smirnov_ol', '2026-12-03T09:00:00.000Z'),
    direct('RoomVeraAbCdEfGhIjK', 'kotova_vs', '2026-12-02T09:00:00.000Z'),
    direct('r3', 'belova_ab', '2026-12-05T09:00:00.000Z'),
    direct('r6', 'empty'),
  ];
  assert.deepEqual(chatUnreadIds(directs, PEOPLE, ORIGIN), ['a2']);
  assert.deepEqual(chatUnreadIds([direct('r1', 'smirnov_ol', '2026-12-03T09:00:01.000Z')], PEOPLE, ORIGIN), ['a1']);
  assert.deepEqual(chatUnreadIds(directs, PEOPLE, null), []);
});
