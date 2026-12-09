import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Agreement, Call, Colleague, Direction, Note, Todo, WorklogState } from './model.ts';
import { TEST_PROFILE } from './test-profile.ts';
import {
  EMPTY_STATE,
  agentPrompt,
  periodDigest,
  templateText,
  BIRTHDAY_MONTHS_IN,
  birthdayMark,
  birthdayMonth,
  colleagueHistory,
  colleagueMatches,
  historyEntriesFor,
  mentionIds,
  mentionSegments,
  parseTodoInput,
  mentionToken,
  parseBirthday,
  parseMentions,
  renderMentions,
  sortColleagues,
  unlinkMentions,
} from './model.ts';

const AT = '2026-11-01T10:00:00.000Z';

function colleague(id: string, name: string, fields: Partial<Colleague> = {}): Colleague {
  return { id, name, areas: [], createdAt: AT, updatedAt: AT, ...fields };
}

const OLEG = colleague('a1', 'Олег');
const OLEG_FULL = colleague('a2', 'Олег Смирнов', { position: 'Бэкенд-разработчик', areas: ['бэк: платежи'] });
const MARINA = colleague('a3', 'Марина Соколова', { position: 'QA', team: 'Платежи', contact: 'marina.s', note: 'лучше после обеда' });
const PEOPLE = [OLEG, OLEG_FULL, MARINA];

test('parseBirthday: день и месяц, с годом или без', () => {
  assert.equal(parseBirthday('03-14'), '03-14');
  assert.equal(parseBirthday('1990-03-14'), '1990-03-14');
  assert.equal(parseBirthday('02-29'), '02-29');
  for (const bad of ['13-01', '02-30', '14.03', '3-14', '']) assert.equal(parseBirthday(bad), null, bad);
});

test('parseBirthday: только месяц — ровно две цифры', () => {
  assert.equal(parseBirthday('03'), '03');
  assert.equal(parseBirthday('10'), '10');
  for (const bad of ['13', '00', '3', '100']) assert.equal(parseBirthday(bad), null, bad);
});

test('birthdayMonth: номер месяца только для ММ', () => {
  assert.equal(birthdayMonth('10'), 10);
  assert.equal(birthdayMonth('01'), 1);
  for (const other of ['03-14', '1990-03-14', '13', '']) assert.equal(birthdayMonth(other), null, other);
  assert.equal(BIRTHDAY_MONTHS_IN.length, 12);
  assert.equal(BIRTHDAY_MONTHS_IN[0], 'в январе');
  assert.equal(BIRTHDAY_MONTHS_IN[11], 'в декабре');
});

test('birthdayMark: месяц без дня не отмечается', () => {
  assert.equal(birthdayMark('12', new Date(2026, 11, 4)), null);
  assert.equal(birthdayMark('10', new Date(2026, 9, 1)), null);
});

test('birthdayMark: в сам день, выходные — в пятницу', () => {
  assert.equal(birthdayMark('12-04', new Date(2026, 11, 4)), 'today');
  assert.equal(birthdayMark('1990-12-04', new Date(2026, 11, 4, 18)), 'today');
  assert.equal(birthdayMark('12-05', new Date(2026, 11, 4)), 'sat');
  assert.equal(birthdayMark('12-06', new Date(2026, 11, 4)), 'sun');
  assert.equal(birthdayMark('12-05', new Date(2026, 11, 5)), 'today');
  assert.equal(birthdayMark('12-05', new Date(2026, 11, 3)), null);
  assert.equal(birthdayMark('12-07', new Date(2026, 11, 4)), null);
  assert.equal(birthdayMark('02-29', new Date(2027, 1, 26)), 'sun');
  assert.equal(birthdayMark('02-29', new Date(2028, 1, 29)), 'today');
  assert.equal(birthdayMark('02-29', new Date(2028, 1, 28)), null);
  assert.equal(birthdayMark(undefined, new Date(2026, 11, 4)), null);
});

test('colleagueMatches: подстрока в любом поле без учёта регистра', () => {
  assert.ok(colleagueMatches(OLEG_FULL, 'БЭК'));
  assert.ok(colleagueMatches(OLEG_FULL, 'бэкенд'));
  assert.ok(colleagueMatches(MARINA, 'платеж'));
  assert.ok(colleagueMatches(MARINA, 'marina'));
  assert.ok(colleagueMatches(MARINA, 'обед'));
  assert.ok(colleagueMatches(MARINA, '  '));
  assert.ok(!colleagueMatches(MARINA, 'дизайн'));
});

test('sortColleagues: дни рождения, потом по имени, архивные в конце', () => {
  const today = new Date(2026, 11, 4);
  const birthday = colleague('b', 'Яна', { birthday: '12-04' });
  const archived = colleague('c', 'Андрей', { archivedAt: AT, birthday: '12-04' });
  const sorted = sortColleagues([MARINA, archived, OLEG_FULL, birthday], today);
  assert.deepEqual(sorted.map(c => c.name), ['Яна', 'Марина Соколова', 'Олег Смирнов', 'Андрей']);
});

test('parseMentions: полное имя, самое длинное совпадение, id', () => {
  assert.deepEqual(parseMentions('спросил @Олег Смирнов про 409', PEOPLE), { text: 'спросил @[Олег Смирнов](a2) про 409' });
  assert.deepEqual(parseMentions('@олег смирнов', PEOPLE), { text: '@[Олег Смирнов](a2)' });
  assert.deepEqual(parseMentions('@Олег, привет', PEOPLE), { text: '@[Олег](a1), привет' });
  assert.deepEqual(parseMentions('@a3 ок', PEOPLE), { text: '@[Марина Соколова](a3) ок' });
  assert.deepEqual(parseMentions('(@Марина Соколова)', PEOPLE), { text: '(@[Марина Соколова](a3))' });
});

test('parseMentions: адреса и одиночный @ остаются текстом', () => {
  for (const text of ['почта oleg@example.com', 'итог: @', 'email@[x]', 'a @ b']) assert.deepEqual(parseMentions(text, PEOPLE), { text });
});

test('parseMentions: имя, непохожее ни на кого, остаётся текстом', () => {
  assert.deepEqual(parseMentions('@Волков подтвердил', PEOPLE), { text: '@Волков подтвердил' });
});

test('parseMentions: сохранённые метки проходят как есть', () => {
  const stored = 'с @[Олег Смирнов](a2) и @[Ушедший](zz9)';
  assert.deepEqual(parseMentions(stored, PEOPLE), { text: stored });
  const typed = 'с @[Олег Смирнов](a2) и @Марина Соколова';
  const parsed = parseMentions(typed, PEOPLE);
  assert.ok('text' in parsed);
  assert.deepEqual(parseMentions(renderMentions(parsed.text, PEOPLE, 'at'), PEOPLE), parsed);
});

test('renderMentions: текущее имя, а у пропавшего — имя из метки', () => {
  const renamed = [OLEG, { ...OLEG_FULL, name: 'Олег Смирнов-Волков' }, MARINA];
  const text = 'обсудил с @[Олег Смирнов](a2) и @[Ушедший](zz9)';
  assert.equal(renderMentions(text, renamed, 'plain'), 'обсудил с Олег Смирнов-Волков и Ушедший');
  assert.equal(renderMentions(text, renamed, 'at'), 'обсудил с @Олег Смирнов-Волков и @Ушедший');
});

test('mentionIds и unlinkMentions', () => {
  const text = `${mentionToken(OLEG_FULL)} и ${mentionToken(MARINA)}, снова ${mentionToken(OLEG_FULL)}`;
  assert.deepEqual(mentionIds(text), ['a2', 'a3']);
  assert.equal(unlinkMentions(text, OLEG_FULL), `Олег Смирнов и ${mentionToken(MARINA)}, снова Олег Смирнов`);
});

function direction(id: string, fields: Partial<Direction> = {}): Direction {
  return { id, title: `Направление ${id}`, status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT, ...fields };
}

test('colleagueHistory: всё, где есть человек, новое сверху', () => {
  const m = mentionToken(MARINA);
  const call: Call = { id: 'k1', startedAt: '2026-11-20T12:00:00.000Z', participantIds: ['a2', 'a3'], guests: [], directionIds: ['d1'], attended: true, summary: `формат статуса с ${mentionToken(OLEG_FULL)}`, forMe: [], topics: [], promises: [], outcomes: [], open: [], next: [], frames: [], transcript: '', createdAt: AT, updatedAt: AT };
  const agreement: Agreement = { id: 'g1', date: '2026-11-18', text: '409 как «повторите позже»', participantIds: ['a3'], createdAt: AT };
  const otherCall: Call = { ...call, id: 'k2', participantIds: ['a2'] };
  const todos: Todo[] = [
    { id: 't1', text: `проверить с ${m}`, done: false, createdAt: '2026-11-15T09:00:00.000Z' },
    { id: 't2', text: 'прислать макет', requestedBy: m, directionId: 'd1', done: true, createdAt: '2026-11-14T09:00:00.000Z' },
    { id: 't3', text: `пример с ${m}`, directionId: 'ex', done: false, createdAt: '2026-11-25T09:00:00.000Z' },
  ];
  const note: Note = { id: 'n1', title: 'Кто тестирует оплату', body: `${m} — оплата`, directionIds: [], files: [], urls: [], createdAt: AT, updatedAt: '2026-11-10T09:00:00.000Z' };
  const state: WorklogState = {
    ...EMPTY_STATE,
    colleagues: PEOPLE,
    calls: [call, otherCall],
    agreements: [agreement],
    todos,
    notes: [note],
    directions: [
      direction('d1', { events: [{ id: 'e1', at: '2026-11-16T09:00:00.000Z', text: `${m} подтвердила баг`, source: 'manual', kind: 'note' }] }),
      direction('d2', { status: 'waiting', waitingFor: m, updatedAt: '2026-11-12T09:00:00.000Z' }),
      direction('ex', { example: true, waitingFor: m, updatedAt: '2026-11-30T09:00:00.000Z' }),
    ],
  };
  const history = colleagueHistory(state, 'a3');
  assert.deepEqual(
    history.map(e => [e.kind, e.id]),
    [['call', 'k1'], ['agreement', 'g1'], ['event', 'e1'], ['todo', 't1'], ['todo', 't2'], ['direction', 'd2'], ['note', 'n1']],
  );
  assert.equal(history[0].text, 'формат статуса с Олег Смирнов');
  assert.equal(history[0].directionId, 'd1');
  assert.equal(history[2].text, 'Марина Соколова подтвердила баг');
  assert.equal(history[4].done, true);
  assert.deepEqual(historyEntriesFor(history, 'tasks').map(e => e.kind), ['event', 'todo', 'todo', 'direction']);
  assert.deepEqual(historyEntriesFor(history, 'calls').map(e => e.id), ['k1']);
  assert.deepEqual(historyEntriesFor(history, 'agreements').map(e => e.id), ['g1']);
  assert.deepEqual(historyEntriesFor(history, 'notes').map(e => e.id), ['n1']);
  assert.equal(historyEntriesFor(history, 'all').length, history.length);
});

test('дейлик и поручение агенту: упоминания — простые имена', () => {
  const m = mentionToken(OLEG_FULL);
  const state: WorklogState = {
    ...EMPTY_STATE,
    colleagues: PEOPLE,
    directions: [
      direction('d1', { events: [{ id: 'e1', at: '2026-12-02T09:00:00.000Z', text: `Обсудил с ${m} формат статуса`, source: 'manual', kind: 'note' }] }),
      direction('d2', { status: 'waiting', waitingFor: mentionToken(MARINA) }),
    ],
    todos: [{ id: 't1', text: `спросить ${m}`, requestedBy: mentionToken(MARINA), due: '2026-12-02', directionId: 'd1', done: false, createdAt: AT }],
  };
  const digest = periodDigest(state, '2026-12-01T00:00:00.000Z', null, '2026-12-02');
  assert.equal(digest.groups[0].events[0].text, 'Обсудил с Олег Смирнов формат статуса');
  assert.equal(digest.waiting[0].direction.waitingFor, 'Марина Соколова');
  assert.equal(digest.today.todos[0].requestedBy, 'Марина Соколова');
  const text = templateText(digest);
  assert.match(text, /Олег Смирнов/);
  assert.doesNotMatch(text, /@/);
  const prompt = agentPrompt(state, { template: 'execute', directionId: 'd1', include: ['events', 'todos'], extra: '', branch: 'dev' }, 'r1', TEST_PROFILE);
  assert.match(prompt, /Обсудил с Олег Смирнов/);
  assert.doesNotMatch(prompt, /@\[/);
});

test('parseMentions: @ из кода и адресов — текст, если не похоже на коллегу', () => {
  for (const text of ['используем `@ngrx/signals` и @Input()', 'обновил @angular/core до 22', 'ссылка https://example.com/@user', 'пакет @types/node']) {
    assert.deepEqual(parseMentions(text, PEOPLE), { text }, text);
  }
});

test('parseMentions: склонённое полное имя одного коллеги — метка с написанной формой', () => {
  const people = [...PEOPLE, colleague('a4', 'Анна Козлова')];
  assert.deepEqual(parseMentions('позвонить @Олегу Смирнову', people), { text: 'позвонить @[Олегу Смирнову](a2)' });
  assert.deepEqual(parseMentions('позвонить @Олег Смирнову', people), { text: 'позвонить @[Олег Смирнову](a2)' });
  assert.deepEqual(parseMentions('обсудил с @Анной Козловой формат', people), { text: 'обсудил с @[Анной Козловой](a4) формат' });
});

test('parseMentions: неполное или похожее на нескольких имя — ошибка с кандидатами без совета завести', () => {
  const people = [...PEOPLE, colleague('a4', 'Анна Козлова')];
  for (const text of ['@Анна ок', '@Олегу сказал', '@Анне Орловой']) {
    const result = parseMentions(text, people);
    assert.ok('error' in result, text);
    assert.doesNotMatch(result.error, /colleague add/, text);
  }
  const twins = parseMentions('с @Анной Козловой', [...people, colleague('a5', 'Анна Козлова-Белая'), colleague('a6', 'Анна Козлова')].slice(0, 5));
  assert.deepEqual(twins, { text: 'с @[Анной Козловой](a4)' });
});

test('renderMentions и mentionSegments: склонённая форма остаётся, пока похожа на текущее имя', () => {
  const people = [...PEOPLE, colleague('a4', 'Анна Козлова')];
  const text = 'обсудил с @[Анной Козловой](a4)';
  assert.equal(renderMentions(text, people, 'plain'), 'обсудил с Анной Козловой');
  assert.equal(renderMentions(text, people, 'at'), 'обсудил с @Анной Козловой');
  assert.deepEqual(mentionSegments(text, people).at(-1), { kind: 'mention', id: 'a4', name: 'Анной Козловой', known: true });
  const renamed = [{ ...colleague('a4', 'Анна Белова') }];
  assert.equal(renderMentions(text, renamed, 'plain'), 'обсудил с Анна Белова');
});

test('mentionSegments: текст и плашки без пустых кусков', () => {
  assert.deepEqual(mentionSegments('с @[Олег Смирнов](a2) и @[Ушедший](zz9).', PEOPLE), [
    { kind: 'text', text: 'с ' },
    { kind: 'mention', id: 'a2', name: 'Олег Смирнов', known: true },
    { kind: 'text', text: ' и ' },
    { kind: 'mention', id: 'zz9', name: 'Ушедший', known: false },
    { kind: 'text', text: '.' },
  ]);
  assert.deepEqual(mentionSegments('просто текст', PEOPLE), [{ kind: 'text', text: 'просто текст' }]);
  assert.deepEqual(mentionSegments('', PEOPLE), []);
  assert.deepEqual(mentionSegments('@[Марина Соколова](a3)@[Олег](a1)', PEOPLE).map(s => s.kind), ['mention', 'mention']);
});

test('строка нового дела: «от @Полное Имя» — это «от кого»', () => {
  const parsed = parseTodoInput('проверить статус от @Олег Смирнов', new Date(2026, 11, 2));
  assert.equal(parsed.text, 'проверить статус');
  assert.equal(parsed.fields.requestedBy, '@Олег Смирнов');
});

test('история коллеги: обещания отдельным видом и фильтром', () => {
  const promised: Call = { id: 'k9', startedAt: '2026-11-21T12:00:00.000Z', participantIds: [], guests: ['Пётр'], directionIds: ['d1'], attended: true, summary: '', forMe: [], topics: [], promises: [{ id: 'p1', colleagueId: 'a2', text: 'схема', doneAt: AT }], outcomes: [], open: [], next: [], frames: [], transcript: '', createdAt: AT, updatedAt: AT };
  const state: WorklogState = { ...EMPTY_STATE, calls: [promised] };
  const history = colleagueHistory(state, 'a2');
  assert.deepEqual(history, [{ kind: 'promise', at: promised.startedAt, id: 'p1', directionId: 'd1', text: 'схема', done: true }]);
  assert.deepEqual(historyEntriesFor(history, 'promises').map(e => e.id), ['p1']);
  assert.deepEqual(historyEntriesFor(history, 'calls'), []);
});

