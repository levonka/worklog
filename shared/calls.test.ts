import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Call, CallPromise, Colleague } from './model.ts';
import {
  callMatches,
  callSeriesKey,
  formatPromiseLine,
  formatTimecode,
  formatTopicLine,
  isCallUnread,
  mentionToken,
  mergePromises,
  parsePromiseLine,
  parseTimecode,
  parseTopicLine,
} from './model.ts';

const AT = '2026-11-01T10:00:00.000Z';
const OLEG: Colleague = { id: 'a1', name: 'Олег Смирнов', areas: [], createdAt: AT, updatedAt: AT };
const MARINA: Colleague = { id: 'a2', name: 'Марина Соколова', areas: [], createdAt: AT, updatedAt: AT };

function call(fields: Partial<Call> = {}): Call {
  return {
    id: 'k1',
    startedAt: AT,
    participantIds: [],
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
    ...fields,
  };
}

describe('созвоны', () => {
  test('таймкод: минуты и часы, неверный — null', () => {
    assert.equal(parseTimecode('06:46'), 406);
    assert.equal(parseTimecode('1:24:45'), 5085);
    assert.equal(parseTimecode('00:41:59'), 2519);
    for (const bad of ['[00:41:59]', '7:99', 'abc', '']) assert.equal(parseTimecode(bad), null, bad);
    assert.equal(formatTimecode(406), '06:46');
    assert.equal(formatTimecode(5085), '1:24:45');
  });

  test('строка темы: таймкод и текст необязательны, обратно та же строка', () => {
    assert.deepEqual(parseTopicLine('[06:46] Инициализация — четыре этапа старта'), { title: 'Инициализация', at: 406, text: 'четыре этапа старта' });
    assert.deepEqual(parseTopicLine('Кэш картинок'), { title: 'Кэш картинок', text: '' });
    assert.equal(parseTopicLine('[7:99] X'), null);
    assert.deepEqual(parseTopicLine('[06:46] Склад - остатки'), { title: 'Склад', at: 406, text: 'остатки' });
    assert.deepEqual(parseTopicLine('Склад – остатки'), { title: 'Склад', text: 'остатки' });
    assert.deepEqual(parseTopicLine('Фронт-энд склада'), { title: 'Фронт-энд склада', text: '' });
    assert.equal(parseTopicLine('   '), null);
    for (const line of ['[06:46] Инициализация — четыре этапа старта', 'Кэш картинок']) {
      const topic = parseTopicLine(line);
      assert.ok(topic);
      assert.equal(formatTopicLine(topic), line);
    }
  });

  test('строка обещания: коллега меткой, гость именем', () => {
    assert.deepEqual(parsePromiseLine(`${mentionToken(OLEG)}: схема старта`), { colleagueId: 'a1', text: 'схема старта' });
    assert.deepEqual(parsePromiseLine('Пётр из подрядчика: прислать макет'), { guest: 'Пётр из подрядчика', text: 'прислать макет' });
    assert.equal(parsePromiseLine('Пётр прислать макет'), null);
    assert.equal(parsePromiseLine('Пётр:   '), null);
    const promise: CallPromise = { id: 'p1', colleagueId: 'a1', text: 'схема старта' };
    assert.equal(formatPromiseLine(promise, [OLEG]), `${mentionToken(OLEG)}: схема старта`);
    assert.equal(formatPromiseLine({ id: 'p2', guest: 'Пётр', text: 'макет' }, [OLEG]), 'Пётр: макет');
  });

  test('замена обещаний сохраняет id и «выполнено» у того же обещания', () => {
    const old: CallPromise[] = [
      { id: 'p1', colleagueId: 'a1', text: 'схема', doneAt: AT },
      { id: 'p9', colleagueId: 'a2', text: 'ушло' },
    ];
    const merged = mergePromises(old, [{ colleagueId: 'a1', text: 'схема' }, { guest: 'Пётр', text: 'макет' }], () => 'new');
    assert.deepEqual(merged, [
      { id: 'p1', colleagueId: 'a1', text: 'схема', doneAt: AT },
      { id: 'new', guest: 'Пётр', text: 'макет' },
    ]);
  });

  test('непрочитан только созвон без меня и без отметки', () => {
    assert.equal(isCallUnread({ attended: true }), false);
    assert.equal(isCallUnread({ attended: false }), true);
    assert.equal(isCallUnread({ attended: false, readAt: AT }), false);
  });

  test('серия: название без регистра и пробелов по краям', () => {
    assert.equal(callSeriesKey('  Платформа Web '), callSeriesKey('платформа web'));
    assert.notEqual(callSeriesKey('платформа web'), null);
    assert.equal(callSeriesKey(undefined), null);
    assert.equal(callSeriesKey('  '), null);
  });

  test('поиск по созвону: все блоки, участники и расшифровка', () => {
    const full = call({
      title: 'Планёрка',
      participantIds: ['a2'],
      guests: ['Пётр'],
      summary: 'обзор квартала',
      forMe: ['поменять кэш'],
      topics: [{ title: 'Склад', text: 'остатки' }],
      promises: [{ id: 'p1', colleagueId: 'a2', text: 'прислать отчёт' }],
      outcomes: ['релиз в среду'],
      open: ['кто платит'],
      next: ['бюджет'],
      frames: [{ file: 'f.jpg', caption: 'диаграмма' }],
      transcript: '[00:01:00] про ёлки',
    });
    for (const query of ['планёрка', 'марина', 'пётр', 'КВАРТАЛА', 'кэш', 'склад', 'остатки', 'отчёт', 'среду', 'платит', 'бюджет', 'диаграмма', 'ёлки', '']) {
      assert.equal(callMatches(full, query, [OLEG, MARINA]), true, query);
    }
    assert.equal(callMatches(full, 'олег', [OLEG, MARINA]), false);
  });
});
