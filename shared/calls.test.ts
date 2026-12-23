import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Call, CallPromise, Colleague } from './model.ts';
import {
  callMatches,
  callWordsSnippet,
  foldText,
  queryWords,
  callSeries,
  callTitle,
  promisesOf,
  transcriptLineAt,
  transcriptParagraphs,
  talkTranscript,
  formatTranscript,
  transcriptSnippet,
  transcriptLines,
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

  test('заголовок: название, иначе участники и гости', () => {
    assert.equal(callTitle({ title: 'Планёрка', participantIds: ['a1'], guests: [] }, [OLEG]), 'Планёрка');
    assert.equal(callTitle({ participantIds: ['a1'], guests: ['Пётр'] }, [OLEG]), 'Олег Смирнов, Пётр');
    assert.equal(callTitle({ participantIds: [], guests: [] }, [OLEG]), 'Созвон');
  });

  test('серия: соседи по времени среди созвонов с тем же названием', () => {
    const a = call({ id: 'a', title: 'Планёрка', startedAt: '2026-11-01T10:00:00.000Z' });
    const b = call({ id: 'b', title: ' планёрка ', startedAt: '2026-11-08T10:00:00.000Z' });
    const c = call({ id: 'c', title: 'ПЛАНЁРКА', startedAt: '2026-11-15T10:00:00.000Z' });
    const other = call({ id: 'o', title: 'Другое', startedAt: '2026-11-09T10:00:00.000Z' });
    const series = callSeries([c, other, a, b], b);
    assert.deepEqual([series.prev?.id, series.next?.id, series.size], ['a', 'c', 3]);
    assert.deepEqual(callSeries([a, b], call({ id: 'n' })), { prev: null, next: null, size: 1 });
  });

  test('строки расшифровки и строка по таймкоду', () => {
    assert.deepEqual(transcriptLines('[00:00:01] а\n\nбез времени\n[01:02:03] б'), [{ at: 1, text: 'а' }, { text: 'без времени' }, { at: 3723, text: 'б' }]);
    const lines = [{ at: 0, text: 'x' }, { at: 2519, text: 'y' }, { at: 3723, text: 'z' }];
    assert.equal(transcriptLineAt(lines, 3000), 1);
    assert.equal(transcriptLineAt(lines, 99999), 2);
    assert.equal(transcriptLineAt([{ text: 'a' }, { text: 'b' }], 100), -1);
    assert.equal(transcriptLineAt([], 100), -1);
  });

  test('обещания коллеги: из всех созвонов, старые сверху', () => {
    const late = call({ id: 'late', startedAt: '2026-11-20T10:00:00.000Z', promises: [{ id: 'p2', colleagueId: 'a1', text: 'позже' }] });
    const early = call({ id: 'early', startedAt: '2026-11-10T10:00:00.000Z', promises: [{ id: 'p1', colleagueId: 'a1', text: 'раньше' }, { id: 'p3', guest: 'Пётр', text: 'гость' }, { id: 'p4', colleagueId: 'a2', text: 'чужое' }] });
    assert.deepEqual(promisesOf([late, early], 'a1').map(p => [p.callId, p.promise.id, p.at]), [['early', 'p1', early.startedAt], ['late', 'p2', late.startedAt]]);
  });

  test('замена обещаний: упоминание переименованного коллеги в тексте не снимает «выполнено»', () => {
    const old: CallPromise[] = [{ id: 'p1', guest: 'Анна', text: 'отдать схему @[Олег Смирнов](a1)', doneAt: AT }];
    const merged = mergePromises(old, [{ guest: 'Анна', text: 'отдать схему @[Олег Смирнов-Лебедев](a1)' }], () => 'new');
    assert.deepEqual(merged, [{ id: 'p1', guest: 'Анна', text: 'отдать схему @[Олег Смирнов-Лебедев](a1)', doneAt: AT }]);
  });

  test('поиск по созвону: автор обещания, которого нет среди участников', () => {
    const promised = call({ participantIds: ['a2'], guests: [], promises: [{ id: 'p1', colleagueId: 'a1', text: 'схема' }, { id: 'p2', guest: 'Анна', text: 'макет' }] });
    assert.equal(callMatches(promised, 'олег', [OLEG, MARINA]), true);
    assert.equal(callMatches(promised, 'анна', [OLEG, MARINA]), true);
  });

  test('фрагмент расшифровки: без таймкодов, по ним не ищет', () => {
    const transcript = '[00:01:00] про ёлки\n[00:01:05] и склад';
    assert.equal(transcriptSnippet(transcript, 'ёлки и'), 'про ёлки и склад');
    assert.equal(transcriptSnippet(transcript, '00:01'), null);
  });

  test('абзацы расшифровки: обрывки склеиваются до конца предложения, пауза и длина начинают новый', () => {
    assert.deepEqual(transcriptParagraphs([{ at: 1, text: 'Ну, то есть,' }, { at: 2, text: 'есть понимание.' }, { at: 3, text: 'Дальше' }]), [{ at: 1, text: 'Ну, то есть, есть понимание. Дальше' }]);
    const long = 'а'.repeat(260);
    assert.deepEqual(transcriptParagraphs([{ at: 1, text: `${long}.` }, { at: 2, text: 'Новая мысль' }]).map(p => p.at), [1, 2]);
    assert.deepEqual(transcriptParagraphs([{ at: 1, text: long }, { at: 2, text: 'и дальше' }]).map(p => p.at), [1]);
    const words = Array.from({ length: 30 }, (_, i) => ({ at: i, text: 'слово '.repeat(5).trim() }));
    assert.ok(transcriptParagraphs(words).length > 1);
    assert.ok(transcriptParagraphs(words).every(p => p.text.length <= 600 + 30));
    assert.deepEqual(transcriptParagraphs([{ at: 1, text: 'до паузы' }, { at: 12, text: 'после' }]).map(p => p.at), [1, 12]);
    const said = 'с'.repeat(150);
    assert.deepEqual(transcriptParagraphs([{ at: 0, text: said }, { at: 19, text: 'продолжение' }]).map(p => p.at), [0]);
    assert.deepEqual(transcriptParagraphs([{ text: 'просто' }, { text: 'текст' }]), [{ text: 'просто' }, { text: 'текст' }]);
  });

  test('транскрипция Толка: реплики с именами в формат Worklog, другое — null', () => {
    const talk = ['Транскрипция записи "Планёрка" 1 декабря 2026 г', '00:00:02\tОлег Смирнов\tНачнём со схемы.', '01:02:03\tМарина Соколова\tТесты: перепишу.', ''].join('\n');
    assert.equal(talkTranscript(talk), '[00:00:02] Олег Смирнов: Начнём со схемы.\n[01:02:03] Марина Соколова: Тесты: перепишу.');
    assert.equal(talkTranscript('[00:00:01] привет'), null);
    assert.equal(talkTranscript('просто текст'), null);
  });

  test('строки расшифровки: имя говорящего из двух-трёх слов с большой буквы', () => {
    assert.deepEqual(transcriptLines('[00:00:02] Олег Смирнов: Начнём.\n[00:00:05] Вот: так\n[00:00:07] Олег: статус'), [
      { at: 2, speaker: 'Олег Смирнов', text: 'Начнём.' },
      { at: 5, text: 'Вот: так' },
      { at: 7, text: 'Олег: статус' },
    ]);
    assert.equal(formatTranscript([{ at: 2, speaker: 'Олег Смирнов', text: 'Начнём.' }]), '[00:00:02] Олег Смирнов: Начнём.');
  });

  test('абзацы: у каждого говорящего свои', () => {
    const lines = [
      { at: 1, speaker: 'Олег Смирнов', text: 'Начнём' },
      { at: 2, speaker: 'Олег Смирнов', text: 'со схемы' },
      { at: 3, speaker: 'Марина Соколова', text: 'Да' },
    ];
    assert.deepEqual(transcriptParagraphs(lines), [
      { at: 1, speaker: 'Олег Смирнов', text: 'Начнём со схемы' },
      { at: 3, speaker: 'Марина Соколова', text: 'Да' },
    ]);
  });

  test('поиск по созвону: таймкоды расшифровки не ищутся, имя говорящего ищется', () => {
    const talk = call({ guests: ['Пётр'], transcript: '[00:12:10] Олег Смирнов: про склад' });
    assert.equal(callMatches(talk, '12:10', [OLEG, MARINA]), false);
    assert.equal(callMatches(talk, '00:', [OLEG, MARINA]), false);
    assert.equal(callMatches(talk, 'олег смирнов', [OLEG, MARINA]), true);
    assert.equal(callMatches(talk, 'склад', [OLEG, MARINA]), true);
  });
});


describe('поиск палитры по созвонам', () => {
  const talk = call({ title: 'Планёрка', participantIds: ['a1'], summary: 'Обсудили склад', transcript: '[00:00:01] Олег: гирлянды висят\n[00:00:09] Марина: а ёлки ещё нет' });

  test('слова: без регистра, «ё» равна «е», длина текста прежняя', () => {
    assert.deepEqual(queryWords('  Ёлки  и Склад '), ['елки', 'и', 'склад']);
    assert.equal(foldText('ЁЛКИ').length, 4);
  });

  test('одно слово в названии, другое в расшифровке — кусок вокруг него', () => {
    assert.match(callWordsSnippet(talk, 'планерка елки', [OLEG]) ?? '', /ёлки ещё нет/);
  });

  test('все слова есть в самом созвоне — куска нет: созвон находит окно', () => {
    assert.equal(callWordsSnippet(talk, 'планёрка склад', [OLEG]), null);
  });

  test('одного слова нет нигде или запрос пуст — не найден', () => {
    assert.equal(callWordsSnippet(talk, 'ёлки самовар', [OLEG]), null);
    assert.equal(callWordsSnippet(talk, ' ', [OLEG]), null);
  });
});
