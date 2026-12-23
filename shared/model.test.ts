import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Direction, Note, ReleaseManifest, RepeatRule } from './model.ts';
import {
  EMPTY_STATE,
  compareVersions,
  parseReleaseManifest,
  releaseCheckOf,
  chatAppLink,
  isChatRoomId,
  parseUpdateRun,
  updateCheckOf,
  updateFailureText,
  UPDATE_STUCK,
  clampIndex,
  detectLinkKind,
  dueRepeats,
  parseRepeatDays,
  parseTime,
  repeatDayOf,
  repeatLabel,
  moveInList,
  normalizeTicketKey,
  noteLinkLines,
  noteMatches,
  parseNoteLink,
  placeDirection,
  statusFromAlias,
  TERMINALS,
  TERMINALS_BY_PLATFORM,
  terminalFor,
  ticketFromKey,
  ticketKeysIn,
  withScheme,
} from './model.ts';

function direction(id: string, status: Direction['status'], order: number): Direction {
  return { id, title: id, status, tickets: [], links: [], events: [], order, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
}

test('normalizeTicketKey trims and upper-cases valid keys', () => {
  assert.equal(normalizeTicketKey(' app-7301 '), 'APP-7301');
  assert.equal(normalizeTicketKey('WEB-4410'), 'WEB-4410');
});

test('normalizeTicketKey rejects non-keys', () => {
  assert.equal(normalizeTicketKey('SEO'), null);
});

test('detectLinkKind recognises hosts and paths', () => {
  assert.equal(detectLinkKind('https://www.figma.com/design/x', TEST_PROFILE), 'figma');
  assert.equal(detectLinkKind('https://wiki.example.com/pages/viewpage.action?pageId=1', TEST_PROFILE), 'confluence');
  assert.equal(detectLinkKind('https://git.example.com/team/app/-/merge_requests/2741', TEST_PROFILE), 'mr');
  assert.equal(detectLinkKind('https://ci.example.com/job/x', TEST_PROFILE), 'jenkins');
  assert.equal(detectLinkKind('https://git.example.com/team/app/-/tree/feature-x', TEST_PROFILE), 'branch');
  assert.equal(detectLinkKind('https://example.com', TEST_PROFILE), 'other');
});

test('placeDirection moves between statuses and renumbers both', () => {
  const list = [direction('a', 'in_progress', 0), direction('b', 'in_progress', 1), direction('c', 'waiting', 0)];
  const result = placeDirection(list, 'a', 'waiting', 0);
  const byId = (id: string) => result.find(d => d.id === id);
  assert.deepEqual([byId('a')?.status, byId('a')?.order], ['waiting', 0]);
  assert.deepEqual([byId('c')?.status, byId('c')?.order], ['waiting', 1]);
  assert.deepEqual([byId('b')?.status, byId('b')?.order], ['in_progress', 0]);
  assert.equal(list[0].status, 'in_progress');
});

test('moveInList returns a new reordered array', () => {
  const source = ['x', 'y', 'z'];
  assert.deepEqual(moveInList(source, 0, 2), ['y', 'z', 'x']);
  assert.deepEqual(source, ['x', 'y', 'z']);
});

test('statusFromAlias knows aliases and ignores Object.prototype names', () => {
  assert.equal(statusFromAlias('wait'), 'waiting');
  assert.equal(statusFromAlias('awaiting_release'), 'awaiting_release');
  assert.equal(statusFromAlias('mr'), 'in_review');
  assert.equal(statusFromAlias('review'), 'in_review');
  assert.equal(statusFromAlias('constructor'), undefined);
  assert.equal(statusFromAlias('toString'), undefined);
  assert.equal(statusFromAlias('__proto__'), undefined);
});

test('EMPTY_STATE cannot be changed by a consumer', () => {
  assert.throws(() => EMPTY_STATE.directions.push(direction('a', 'in_progress', 0)), TypeError);
  assert.throws(() => {
    EMPTY_STATE.todos = [];
  }, TypeError);
  assert.deepEqual(EMPTY_STATE, { directions: [], todos: [], repeats: [], linkGroups: [], colleagues: [], calls: [], agreements: [], notes: [], runs: [] });
});

test('moveInList with an index outside the list returns an unchanged copy', () => {
  const source = ['x', 'y'];
  for (const from of [-1, 2, 5]) {
    const result = moveInList(source, from, 0);
    assert.deepEqual(result, ['x', 'y']);
    assert.notEqual(result, source);
  }
});

test('clampIndex keeps an index inside a list of the given length', () => {
  assert.equal(clampIndex(-3, 4), 0);
  assert.equal(clampIndex(2, 4), 2);
  assert.equal(clampIndex(9, 4), 3);
  assert.equal(clampIndex(5, 0), 0);
});

test('detectLinkKind looks at the host and path, not at the query', () => {
  assert.equal(detectLinkKind('https://example.com/?from=figma.com', TEST_PROFILE), 'other');
  assert.equal(detectLinkKind('https://example.com/search?q=ci.example', TEST_PROFILE), 'other');
  assert.equal(detectLinkKind('https://example.com/?next=/-/merge_requests/1', TEST_PROFILE), 'other');
  assert.equal(detectLinkKind('https://figma.com.evil.test/x', TEST_PROFILE), 'other');
  assert.equal(detectLinkKind('https://figma.com/file/1', TEST_PROFILE), 'figma');
  assert.equal(detectLinkKind('не адрес', TEST_PROFILE), 'other');
});

test('placeDirection clamps the index and renumbers both columns from zero', () => {
  const list = [direction('a', 'in_progress', 0), direction('b', 'in_progress', 1), direction('c', 'waiting', 0)];
  const result = placeDirection(list, 'a', 'waiting', 99);
  const byId = (id: string) => result.find(d => d.id === id);
  assert.deepEqual([byId('c')?.status, byId('c')?.order], ['waiting', 0]);
  assert.deepEqual([byId('a')?.status, byId('a')?.order], ['waiting', 1]);
  assert.deepEqual([byId('b')?.status, byId('b')?.order], ['in_progress', 0]);
});

test('placeDirection reorders within the same status', () => {
  const list = [direction('a', 'testing', 0), direction('b', 'testing', 1), direction('c', 'testing', 2)];
  const result = placeDirection(list, 'c', 'testing', 0);
  const order = [...result].sort((x, y) => x.order - y.order).map(d => d.id);
  assert.deepEqual(order, ['c', 'a', 'b']);
  assert.ok(result.every(d => d.status === 'testing'));
});

test('placeDirection with an unknown id returns the list itself', () => {
  const list = [direction('a', 'testing', 0)];
  assert.equal(placeDirection(list, 'nope', 'waiting', 0), list);
});

test('withScheme adds https to a bare host and keeps other schemes', () => {
  assert.equal(withScheme('jira.example.com/browse/APP-1'), 'https://jira.example.com/browse/APP-1');
  assert.equal(withScheme('localhost:4200'), 'https://localhost:4200');
  assert.equal(withScheme('http://localhost:4200'), 'http://localhost:4200');
  assert.equal(withScheme('HTTPS://x.test'), 'HTTPS://x.test');
  assert.equal(withScheme('mailto:me@x.test'), 'mailto:me@x.test');
  assert.equal(withScheme('tel:+79990000000'), 'tel:+79990000000');
});

// --- events ---

import type { Todo, WorkEvent, WorklogState } from './model.ts';
import { doneDateOf, statusOfEvent } from './model.ts';

// 5 November 2026 is a Thursday
const at = (day: number, hour: number, minute = 0): Date => new Date(2026, 10, day, hour, minute);
const iso = (day: number, hour: number, minute = 0): string => at(day, hour, minute).toISOString();

function event(id: string, when: string, text: string, kind: WorkEvent['kind'] = 'note'): WorkEvent {
  return { id, at: when, text, source: kind === 'note' ? 'manual' : 'system', kind };
}

function dir(id: string, patch: Partial<Direction> = {}): Direction {
  return { ...direction(id, 'in_progress', 0), ...patch };
}

function todo(id: string, patch: Partial<Todo> = {}): Todo {
  return { id, text: id, done: false, createdAt: iso(1, 9), ...patch };
}

function state(patch: Partial<WorklogState> = {}): WorklogState {
  return { directions: [], todos: [], repeats: [], linkGroups: [], colleagues: [], calls: [], agreements: [], notes: [], runs: [], ...patch };
}

test('statusOfEvent reads status events', () => {
  assert.equal(statusOfEvent(event('e', iso(5, 9), 'Статус: Жду · девопсы', 'status')), 'waiting');
  assert.equal(statusOfEvent(event('e', iso(5, 9), 'Статус: Жду', 'status')), 'waiting');
  assert.equal(statusOfEvent(event('e', iso(5, 9), 'Статус: Ждёт релиза', 'status')), 'awaiting_release');
  assert.equal(statusOfEvent(event('e', iso(5, 9), 'Статус: В мерж реквесте', 'status')), 'in_review');
  assert.equal(statusOfEvent(event('e', iso(5, 9), 'Статус: Жду', 'note')), null);
});

test('doneDateOf prefers doneAt', () => {
  const d = dir('d', { status: 'done', doneAt: '2026-10-30T09:00:00.000Z', events: [event('s', iso(6, 9), 'Статус: Готово', 'status')] });
  assert.equal(doneDateOf(d), '2026-10-30T09:00:00.000Z');
});

test('doneDateOf falls back to the last «Статус: Готово» event, then updatedAt', () => {
  const events = [
    event('a', iso(1, 9), 'Статус: Готово', 'status'),
    event('b', iso(5, 9), 'Статус: Готово', 'status'),
    event('c', iso(6, 9), 'Статус: В работе', 'status'),
    event('n', iso(7, 9), 'Статус: Готово'),
  ];
  assert.equal(doneDateOf(dir('d', { status: 'done', events })), iso(5, 9));
  assert.equal(doneDateOf(dir('d', { status: 'done', updatedAt: iso(3, 12) })), iso(3, 12));
});

test('ticketKeysIn finds keys in titles, query strings and branch names, each once', () => {
  assert.deepEqual(ticketKeysIn('[APP-1774] Переезд · APP-1774, WEB-5296'), ['APP-1774', 'WEB-5296']);
  assert.deepEqual(ticketKeysIn('https://jira.example.com/secure/RapidBoard.jspa?selectedIssue=WEB-5686'), ['WEB-5686']);
  assert.deepEqual(ticketKeysIn('https://git.example.com/app/-/tree/feature/APP-7301_WEB-4410'), ['APP-7301', 'WEB-4410']);
});

test('ticketKeysIn skips lower-case and glued keys', () => {
  assert.deepEqual(ticketKeysIn('app-1 XAPP-2a AAPP-3 pageId=7667855'), ['AAPP-3']);
  assert.deepEqual(ticketKeysIn('нет номеров'), []);
});

test('parseNoteLink reads files with lines, addresses with titles, and refuses paths outside the root', () => {
  assert.deepEqual(parseNoteLink('  libs/local-storage/README.md '), { file: { path: 'libs/local-storage/README.md' } });
  assert.deepEqual(parseNoteLink('./push-token.service.ts:42'), { file: { path: 'push-token.service.ts', line: 42 } });
  assert.deepEqual(parseNoteLink('https://wiki.test/x?a=1 BRD карты'), { url: { url: 'https://wiki.test/x?a=1', title: 'BRD карты' } });
  assert.deepEqual(parseNoteLink('https://wiki.test/x'), { url: { url: 'https://wiki.test/x' } });
  for (const bad of ['', '/etc/passwd', '../secret', 'a/../../b', '~/x', 'a b.ts', 'a.ts:0']) assert.equal(parseNoteLink(bad), null, bad);
});

test('noteLinkLines writes the lines parseNoteLink reads back', () => {
  const links = { files: [{ path: 'a.ts', line: 3 }, { path: 'README.md' }], urls: [{ url: 'https://x.test/', title: 'Икс' }, { url: 'https://y.test/' }] };
  const lines = noteLinkLines(links);
  assert.deepEqual(lines, ['a.ts:3', 'README.md', 'https://x.test/ Икс', 'https://y.test/']);
  assert.deepEqual(lines.map(parseNoteLink), [{ file: links.files[0] }, { file: links.files[1] }, { url: links.urls[0] }, { url: links.urls[1] }]);
});

test('noteMatches looks for every word in the note and its directions', () => {
  const by = { ...direction('by', 'in_progress', 0), title: 'US пуши', tickets: [ticketFromKey('APP-9508', TEST_PROFILE)] };
  const note: Note = {
    id: 'n',
    title: 'Общий origin',
    body: 'Ключи `app.*` в localStorage',
    directionIds: ['by'],
    files: [{ path: 'push-token.service.ts', line: 42 }],
    urls: [],
    createdAt: '2026-11-05T00:00:00Z',
    updatedAt: '2026-11-05T00:00:00Z',
  };
  for (const query of ['', 'origin', 'LOCALSTORAGE ключи', 'push-token', 'app-9508', 'пуши']) assert.ok(noteMatches(note, query, [by]), query);
  assert.equal(noteMatches(note, 'origin карта', [by]), false);
  assert.equal(noteMatches(note, 'пуши', []), false);
});

// --- agent ---

import type { AgentRequest, AgentRun } from './model.ts';
import { activeRuns, agentContext, backgroundTodos, agentPrompt, agentRunTitle, baseBranch, directionBranch, integrationFailures, isBranchName, runExitFailure, suggestBranch, templateBranch } from './model.ts';

test('integrationFailures: причина последнего законченного запуска каждой задачи', () => {
  const run = (id: string, startedAt: string, extra: Partial<AgentRun>): AgentRun => ({ id, template: 'integration', branch: 'dev', title: id, startedAt, ...extra });
  const failedThenOk = [
    run('a', iso(5, 9), { integration: 'jira-repack', finishedAt: iso(5, 10), failure: 'нет OpenSSL 3' }),
    run('b', iso(5, 11), { integration: 'jira-repack', finishedAt: iso(5, 12) }),
  ];
  assert.equal(integrationFailures(failedThenOk, new Date(iso(5, 18))).size, 0);
  const okThenFailed = [
    run('b', iso(5, 11), { integration: 'jira-repack', finishedAt: iso(5, 12), failure: 'нет OpenSSL 3' }),
    run('a', iso(5, 9), { integration: 'jira-repack', finishedAt: iso(5, 10) }),
  ];
  assert.equal(integrationFailures(okThenFailed, new Date(iso(5, 18))).get('jira-repack'), 'нет OpenSSL 3');
  const running = [run('c', iso(5, 13), { integration: 'jira-fix', failure: 'x' })];
  assert.equal(integrationFailures(running, new Date(iso(5, 18))).size, 0);
  const plain = [{ ...run('d', iso(5, 9), { finishedAt: iso(5, 10), failure: 'x' }), template: 'execute' as const }];
  assert.equal(integrationFailures(plain, new Date(iso(5, 18))).size, 0);
});

test('integrationFailures: более поздний запуск той же интеграции или прошедшие сутки снимают причину', () => {
  const run = (id: string, startedAt: string, extra: Partial<AgentRun>): AgentRun => ({ id, template: 'integration', branch: 'dev', title: id, startedAt, ...extra });
  const now = new Date(iso(5, 18));
  const failedConnect = run('a', iso(5, 9), { integration: 'transcribe-connect', finishedAt: iso(5, 10), failure: 'нет ffmpeg' });
  const laterRemove = run('b', iso(5, 11), { integration: 'transcribe-remove', finishedAt: iso(5, 12) });
  assert.equal(integrationFailures([failedConnect, laterRemove], now).size, 0);
  const otherIntegration = run('c', iso(5, 11), { integration: 'jira-fix', finishedAt: iso(5, 12) });
  assert.equal(integrationFailures([failedConnect, otherIntegration], now).get('transcribe-connect'), 'нет ffmpeg');
  assert.equal(integrationFailures([failedConnect], new Date(Date.parse(iso(5, 10)) + 25 * 3_600_000)).size, 0);
});

test('runExitFailure: без отчёта или с ошибкой', () => {
  assert.equal(runExitFailure(0), 'агент завершился, не сообщив результат');
  assert.equal(runExitFailure(130), 'агент завершился с ошибкой - подробности в терминале');
});

test('templateBranch joins every key, projects in the profile order, keys in the direction order', () => {
  const keys = (...list: string[]) => list.map(key => ticketFromKey(key, TEST_PROFILE));
  assert.equal(templateBranch(keys('WEB-4410', 'APP-7301'), TEST_PROFILE), 'feature/APP-7301_WEB-4410');
  assert.equal(templateBranch(keys('CORE-580', 'APP-6120', 'WEB-3380'), TEST_PROFILE), 'feature/APP-6120_WEB-3380');
  assert.equal(templateBranch(keys('WEB-5489'), TEST_PROFILE), 'feature/WEB-5489');
  assert.equal(templateBranch(keys('APP-8260', 'APP-8259'), TEST_PROFILE), 'feature/APP-8260_APP-8259');
  assert.equal(templateBranch(keys('APP-8260', 'WEB-3380', 'APP-8259'), TEST_PROFILE), 'feature/APP-8260_APP-8259_WEB-3380');
  assert.equal(templateBranch(keys('CRM-1190'), TEST_PROFILE), null);
  assert.equal(templateBranch([], TEST_PROFILE), null);
});

test('directionBranch: своя ветка важнее шаблона, без задач проектов профиля ветки нет', () => {
  const tickets = ['APP-7301', 'WEB-4410'].map(key => ticketFromKey(key, TEST_PROFILE));
  assert.equal(directionBranch({ tickets }, TEST_PROFILE), 'feature/APP-7301_WEB-4410');
  assert.equal(directionBranch({ tickets, branch: 'WEB-4410_APP-7301' }, TEST_PROFILE), 'WEB-4410_APP-7301');
  assert.equal(directionBranch({ tickets: [ticketFromKey('CRM-1190', TEST_PROFILE)], branch: 'x-1' }, TEST_PROFILE), null);
  assert.equal(directionBranch({ tickets, branch: 'x' }, null), null);
});

test('suggestBranch takes the direction branch, the base without one', () => {
  assert.equal(suggestBranch('feature/APP-7301_WEB-4410', 'execute', TEST_PROFILE), 'feature/APP-7301_WEB-4410');
  assert.equal(suggestBranch('WEB-5489', 'decompose', TEST_PROFILE), 'WEB-5489');
  assert.equal(suggestBranch(null, 'custom', TEST_PROFILE), 'dev');
});

test('suggestBranch keeps questions and reading docs on dev', () => {
  assert.equal(suggestBranch('feature/APP-7301', 'question', TEST_PROFILE), 'dev');
  assert.equal(suggestBranch('feature/APP-7301', 'docs', TEST_PROFILE), 'dev');
});

test('templateBranch is null without a branch in the profile', () => {
  const { branch: _branch, ...withoutBranch } = TEST_PROFILE;
  assert.equal(templateBranch([ticketFromKey('APP-1', TEST_PROFILE)], withoutBranch), null);
  assert.equal(templateBranch([ticketFromKey('APP-1', TEST_PROFILE)], null), null);
});

test('suggestBranch falls back to main without a profile', () => {
  assert.equal(suggestBranch(null, 'execute', null), 'main');
  assert.equal(suggestBranch(null, 'question', null), 'main');
});

test('isBranchName accepts feature branches and refuses what a shell or git would choke on', () => {
  for (const name of ['dev', 'feature/APP-7301_WEB-4410', 'release/1.2']) assert.equal(isBranchName(name), true, name);
  for (const name of ['', '-x', 'a b', 'a;rm', 'a..b', 'a//b', 'a/', 'a.', 'a.lock', '$(x)', "a'b"]) assert.equal(isBranchName(name), false, name);
});

test('backgroundTodos are the open marked ones, oldest start first', () => {
  const todo = (id: string, fields: Partial<Todo>): Todo => ({ id, text: id, done: false, createdAt: '2026-11-05T09:00:00.000Z', ...fields });
  const todos = [
    todo('late', { backgroundSince: '2026-11-05T12:00:00.000Z' }),
    todo('plain', {}),
    todo('done', { done: true, backgroundSince: '2026-11-05T08:00:00.000Z' }),
    todo('early', { backgroundSince: '2026-11-05T10:00:00.000Z' }),
  ];
  assert.deepEqual(backgroundTodos(todos).map(t => t.id), ['early', 'late']);
});

test('activeRuns are the unfinished ones, oldest first', () => {
  const run = (id: string, startedAt: string, finishedAt?: string): AgentRun => ({
    id,
    template: 'execute',
    branch: 'dev',
    title: id,
    startedAt,
    ...(finishedAt === undefined ? {} : { finishedAt }),
  });
  const runs = [run('b', iso(5, 12)), run('a', iso(5, 10)), run('c', iso(5, 9), iso(5, 11))];
  assert.deepEqual(
    activeRuns(runs).map(r => r.id),
    ['a', 'b'],
  );
});

function agentState(): WorklogState {
  const events = Array.from({ length: 7 }, (_, i) => event(`e${i}`, iso(5, 9 + i), `событие ${i}`));
  const storage = dir('d1', {
    title: 'Фильтры каталога',
    status: 'waiting',
    waitingFor: 'аналитика',
    tickets: [ticketFromKey('APP-6120', TEST_PROFILE), ticketFromKey('WEB-3380', TEST_PROFILE)],
    links: [{ title: 'Теханализ', url: 'https://wiki.example.com/x', kind: 'confluence', description: 'что решили\nи почему' }],
    events: [events[3], events[0], events[6], events[1], events[5], events[2], events[4]],
  });
  return state({
    directions: [storage, dir('d2', { title: 'Другое' })],
    todos: [
      todo('t1', { text: 'Разобрать обёртки', directionId: 'd1', requestedBy: 'Олега' }),
      todo('t2', { text: 'Закрытое', directionId: 'd1', done: true }),
      todo('t3', { text: 'Чужое', directionId: 'd2' }),
      todo('t4', { text: 'Без направления' }),
    ],
    notes: [
      {
        id: 'n1',
        title: 'Ключи app.*',
        body: 'общий origin у US',
        directionIds: ['d1'],
        files: [{ path: 'libs/x.ts', line: 4 }],
        urls: [],
        createdAt: iso(1, 9),
        updatedAt: iso(1, 9),
      },
    ],
  });
}

test('agentContext of a direction: its tickets, links, the last five events in order, open todos and notes', () => {
  const context = agentContext(agentState(), { directionId: 'd1' });
  assert.equal(context.direction?.id, 'd1');
  assert.equal(context.todo, undefined);
  assert.deepEqual(
    context.events.map(e => e.id),
    ['e2', 'e3', 'e4', 'e5', 'e6'],
  );
  assert.deepEqual(
    context.todos.map(t => t.id),
    ['t1'],
  );
  assert.deepEqual(
    context.notes.map(n => n.id),
    ['n1'],
  );
});

test('agentContext of a todo brings its direction without the todo itself; a lone todo brings nothing', () => {
  const ofTodo = agentContext(agentState(), { todoId: 't1' });
  assert.equal(ofTodo.todo?.id, 't1');
  assert.equal(ofTodo.direction?.id, 'd1');
  assert.deepEqual(ofTodo.todos, []);
  const lone = agentContext(agentState(), { todoId: 't4' });
  assert.equal(lone.direction, undefined);
  assert.deepEqual([lone.tickets, lone.links, lone.events, lone.todos, lone.notes], [[], [], [], [], []]);
});

test('agentRunTitle names the todo or the direction and the template', () => {
  const s = agentState();
  assert.equal(agentRunTitle(agentContext(s, { directionId: 'd1' }), 'decompose'), 'Фильтры каталога · декомпозировать');
  assert.equal(agentRunTitle(agentContext(s, { todoId: 't1' }), 'execute'), 'Разобрать обёртки · выполнить задачу');
});

const ALL_PARTS: AgentRequest['include'] = ['tickets', 'links', 'events', 'todos', 'notes'];

test('agentPrompt holds the task, the chosen context, the extra text and the rules with the run id', () => {
  const prompt = agentPrompt(agentState(), { template: 'decompose', directionId: 'd1', include: ALL_PARTS, extra: '  без кода  ', branch: 'feature/APP-6120_WEB-3380' }, 'run1', TEST_PROFILE);
  assert.match(prompt, /^# Задание\nДекомпозируй задачу на дела/);
  assert.match(prompt, /Направление в Worklog: «Фильтры каталога» \(id d1\), статус «Жду», жду: аналитика, этап «В работе»\./);
  assert.match(prompt, /- APP-6120 \(App\): https:\/\/jira\.example\.com\/browse\/APP-6120/);
  assert.match(prompt, /- Теханализ: https:\/\/wiki\.example\.com\/x\n {2}что решили\n {2}и почему/);
  assert.match(prompt, /событие 6/);
  assert.doesNotMatch(prompt, /событие 1/);
  assert.match(prompt, /- «Разобрать обёртки» \(просил Олега\)/);
  assert.match(prompt, /### Ключи app\.\*\nобщий origin у US\nСсылки: libs\/x\.ts:4/);
  assert.match(prompt, /## Дополнительный контекст\nбез кода\n/);
  assert.match(prompt, /Сессия запущена в отдельном git worktree ветки `feature\/APP-6120_WEB-3380`/);
  assert.match(prompt, /основную рабочую копию проекта не трогай/);
  assert.doesNotMatch(prompt, /переключись/);
  assert.match(prompt, /незакоммиченные изменения, остановись и спроси меня/);
  assert.doesNotMatch(prompt, /первого лица|упоминаний ИИ/);
  assert.match(prompt, /`~\/.local\/bin\/worklog note list --dir d1`/);
  assert.match(prompt, /`--dir d1`/);
  assert.match(prompt, /`~\/.local\/bin\/worklog agent done run1`\.\n$/);
});

test('agentPrompt takes the note of the todo right after the todo', () => {
  const s = agentState();
  const noted: WorklogState = { ...s, todos: s.todos.map(t => (t.id === 't1' ? { ...t, note: 'Аня скинула пример' } : t)) };
  const prompt = agentPrompt(noted, { template: 'execute', todoId: 't1', include: [], extra: '', branch: 'dev' }, 'r1', TEST_PROFILE);
  assert.match(prompt, /Дело: «Разобрать обёртки»[^\n]*\.\nЗаметка к делу:\nАня скинула пример/);
  assert.doesNotMatch(agentPrompt(s, { template: 'execute', todoId: 't1', include: [], extra: '', branch: 'dev' }, 'r1', TEST_PROFILE), /Заметка к делу/);
});

test('agentPrompt for tabs sorts Chrome tabs by the skill and leaves git alone', () => {
  const prompt = agentPrompt(agentState(), { template: 'tabs', include: [], extra: '', branch: 'dev' }, 'r1', TEST_PROFILE);
  assert.match(prompt, /worklog-chrome-tabs/);
  assert.match(prompt, /~\/\.local\/bin\/worklog agent done r1/);
  assert.doesNotMatch(prompt, /git status|переключись|Коммить/);
  assert.equal(agentRunTitle({ direction: undefined, todo: undefined }, 'tabs'), 'Worklog · разобрать вкладки chrome');
  assert.equal(suggestBranch('feature/APP-1', 'tabs', TEST_PROFILE), baseBranch(TEST_PROFILE));
});

test('agentPrompt leaves out unchecked and empty parts; on dev the worktree has no task branch', () => {
  const prompt = agentPrompt(agentState(), { template: 'question', todoId: 't4', include: ALL_PARTS, extra: 'Как устроен X?', branch: 'dev' }, 'r', TEST_PROFILE);
  assert.match(prompt, /Дело: «Без направления»\./);
  for (const heading of ['Тикеты', 'Ссылки', 'Последние события', 'Открытые дела', 'Заметки', 'Направление в Worklog']) assert.doesNotMatch(prompt, new RegExp(heading));
  assert.match(prompt, /Сессия запущена в отдельном git worktree от `origin\/dev`, без ветки задачи/);
  assert.doesNotMatch(prompt, /переключись/);
  assert.doesNotMatch(prompt, /--dir/);
  const unchecked = agentPrompt(agentState(), { template: 'execute', directionId: 'd1', include: ['tickets'], extra: '', branch: 'dev' }, 'r', TEST_PROFILE);
  assert.match(unchecked, /## Тикеты/);
  assert.doesNotMatch(unchecked, /## Ссылки|## Дополнительный контекст|## Заметки/);
});

test('parseRepeatDays: day, weekdays, a list of days; anything else is null', () => {
  assert.deepEqual(parseRepeatDays('day'), ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  assert.deepEqual(parseRepeatDays('weekdays'), ['mon', 'tue', 'wed', 'thu', 'fri']);
  assert.deepEqual(parseRepeatDays('thu, Mon'), ['mon', 'thu']);
  assert.equal(parseRepeatDays('mon,funday'), null);
  assert.equal(parseRepeatDays(''), null);
});

test('parseTime: H:MM, HH:MM and a dot instead of the colon give HH:MM; anything else is null', () => {
  assert.equal(parseTime('12:00'), '12:00');
  assert.equal(parseTime(' 9.05 '), '09:05');
  assert.equal(parseTime('24:00'), null);
  assert.equal(parseTime('12:60'), null);
  assert.equal(parseTime('12'), null);
  assert.equal(parseTime(''), null);
});

test('repeatLabel names the days the way they are said', () => {
  assert.equal(repeatLabel(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']), 'каждый день');
  assert.equal(repeatLabel(['mon', 'tue', 'wed', 'thu', 'fri']), 'по будням');
  assert.equal(repeatLabel(['mon']), 'по понедельникам');
  assert.equal(repeatLabel(['thu', 'mon']), 'пн, чт');
});

test('repeatDayOf maps Sunday to sun and Monday to mon', () => {
  assert.equal(repeatDayOf(new Date(2026, 10, 8)), 'sun');
  assert.equal(repeatDayOf(new Date(2026, 10, 9)), 'mon');
});

test('dueRepeats: rules of the weekday not applied today, with their open todo', () => {
  const rule = (id: string, patch: Partial<RepeatRule> = {}): RepeatRule => ({ id, text: id, days: ['mon'], createdAt: iso(1, 9), ...patch });
  const rules = [rule('fresh'), rule('applied', { lastOn: '2026-11-09' }), rule('yesterday', { lastOn: '2026-11-02' }), rule('tuesday', { days: ['tue'] })];
  const todos = [todo('old', { repeatId: 'yesterday' }), todo('closed', { repeatId: 'fresh', done: true, doneAt: iso(2, 9) })];
  const steps = dueRepeats(rules, todos, '2026-11-09', 'mon');
  assert.deepEqual(
    steps.map(s => [s.rule.id, s.open?.id ?? null]),
    [
      ['fresh', null],
      ['yesterday', 'old'],
    ],
  );
});

// --- stands, builds and Jira ---

import type { Ticket } from './model.ts';
import { envPlatforms, envSegments, envUrl, jiraTicketKeys } from './model.ts';

function jiraTicket(key: string, segments?: string[]): Ticket {
  const ticket = ticketFromKey(key, TEST_PROFILE);
  return segments === undefined ? ticket : { ...ticket, jira: { status: 'Open', segments, at: '2026-11-06T09:00:00.000Z' } };
}

test('envUrl applies the replacements of its row in order', () => {
  assert.equal(envUrl('App', 'stand', 'EU', 'a__b c', TEST_PROFILE), 'https://a-b c.app.eu.example.com');
  assert.equal(envUrl('App', 'build', 'EU', 'a b/c', TEST_PROFILE), 'https://ci.example.com/job/App/job/a%20b%252Fc');
});

test('envSegments follows Segment of the platform tickets', () => {
  const segments = (tickets: Ticket[]) => envSegments(tickets, 'App', TEST_PROFILE);
  assert.deepEqual(segments([jiraTicket('APP-1')]), ['EU', 'US']);
  assert.deepEqual(segments([jiraTicket('APP-1', [])]), ['EU', 'US']);
  assert.deepEqual(segments([jiraTicket('APP-1', ['US', 'EU', 'IN'])]), ['EU', 'US']);
  assert.deepEqual(segments([jiraTicket('APP-1', ['ZZ'])]), []);
  assert.deepEqual(segments([jiraTicket('APP-1', ['EU']), jiraTicket('APP-2', ['US'])]), ['EU', 'US']);
  assert.deepEqual(segments([jiraTicket('APP-1', ['EU']), jiraTicket('WEB-1', ['US'])]), ['EU']);
});

test('envPlatforms lists platforms with tickets in the profile order', () => {
  assert.deepEqual(envPlatforms([jiraTicket('APP-1'), jiraTicket('CRM-2')], TEST_PROFILE), ['App']);
  assert.deepEqual(envPlatforms([jiraTicket('WEB-1'), jiraTicket('APP-1')], TEST_PROFILE), ['App', 'Web']);
  assert.deepEqual(envPlatforms([jiraTicket('CRM-2')], TEST_PROFILE), []);
});

test('jiraTicketKeys skips done directions and repeats', () => {
  const at = '2026-11-01T09:00:00.000Z';
  const dir = (id: string, status: Direction['status'], keys: string[]): Direction => ({
    id,
    title: id,
    status,
    tickets: keys.map(key => ticketFromKey(key, TEST_PROFILE)),
    links: [],
    events: [],
    order: 0,
    createdAt: at,
    updatedAt: at,
  });
  assert.deepEqual(jiraTicketKeys([dir('a', 'in_progress', ['APP-1', 'WEB-2']), dir('b', 'testing', ['APP-1']), dir('c', 'done', ['APP-3'])]), ['APP-1', 'WEB-2']);
});

// --- merge requests ---

import { mergeRequestNumber, mergeRequestUrl } from './model.ts';

test('mergeRequestUrl and mergeRequestNumber go both ways', () => {
  assert.equal(mergeRequestUrl(3015, TEST_PROFILE), 'https://git.example.com/team/app/-/merge_requests/3015');
  assert.equal(mergeRequestNumber('https://git.example.com/team/app/-/merge_requests/3015'), 3015);
  assert.equal(mergeRequestNumber('https://git.example.com/team/app/-/merge_requests/3015/diffs?commit_id=1'), 3015);
  assert.equal(mergeRequestNumber('https://git.example.com/team/app/-/merge_requests/30151'), 30151);
  assert.equal(mergeRequestNumber('https://git.example.com/team/app/-/merge_requests'), null);
  assert.equal(mergeRequestNumber('https://jira.example.com/browse/APP-1'), null);
});

import { sameMergeRequest, ticketKeysWithoutLinks } from './model.ts';

test('ticketKeysWithoutLinks - ключи открытых направлений, чьи ссылки в Jira ещё не смотрели', () => {
  const at = '2026-11-01T09:00:00.000Z';
  const dir = (id: string, status: Direction['status'], keys: string[], checked: string[] = [], example = false): Direction => ({
    id,
    title: id,
    status,
    tickets: keys.map(key => ({ ...ticketFromKey(key, TEST_PROFILE), ...(checked.includes(key) ? { linksCheckedAt: at } : {}) })),
    links: [],
    events: [],
    order: 0,
    createdAt: at,
    updatedAt: at,
    ...(example ? { example: true as const } : {}),
  });
  const directions = [dir('a', 'in_progress', ['APP-1', 'WEB-2'], ['WEB-2']), dir('b', 'testing', ['APP-1', 'APP-4']), dir('c', 'done', ['APP-3']), dir('d', 'in_progress', ['APP-5'], [], true)];
  assert.deepEqual(ticketKeysWithoutLinks(directions), ['APP-1', 'APP-4']);
});

import { mergeRequestOfTicket } from './model.ts';

test('mergeRequestOfTicket: MR задачи - с её ключом в заголовке или без ключей вовсе', () => {
  assert.equal(mergeRequestOfTicket('APP-1 WEB-2 Поиск', 'APP-1'), true);
  assert.equal(mergeRequestOfTicket('Поиск по карте', 'APP-1'), true);
  assert.equal(mergeRequestOfTicket('', 'APP-1'), true);
  assert.equal(mergeRequestOfTicket('APP-7 WEB-8 Экран успеха', 'APP-1'), false);
  assert.equal(mergeRequestOfTicket('APP-10 Экран', 'APP-1'), false);
});

test('sameMergeRequest сравнивает адрес до номера MR', () => {
  const mr = 'https://git.example.com/team/app/-/merge_requests/12';
  assert.equal(sameMergeRequest(mr, `${mr}/diffs?commit_id=1`), true);
  assert.equal(sameMergeRequest(mr, `${mr}/`), true);
  assert.equal(sameMergeRequest(mr, 'https://git.example.com/team/app/-/merge_requests/121'), false);
  assert.equal(sameMergeRequest(mr, 'https://git.example.com/team/api/-/merge_requests/12'), false);
  assert.equal(sameMergeRequest('https://example.com/page/', 'https://example.com/page'), true);
  assert.equal(sameMergeRequest('https://example.com/page', mr), false);
});

// --- stage of a direction and the stage from Jira ---

import type { Stage } from './model.ts';
import { directionStage, dropIntent, jiraStage, stageOfJiraStatus } from './model.ts';

function statusTicket(key: string, status?: string): Ticket {
  return { ...ticketFromKey(key, TEST_PROFILE), ...(status === undefined ? {} : { jira: { status, segments: [], at: iso(1, 9) } }) };
}

test('stageOfJiraStatus maps by name and by prefix', () => {
  const jira = TEST_PROFILE.jira;
  assert.ok(jira);
  const cases: [string, Stage | null][] = [
    ['In QA', 'testing'],
    [' closed ', 'done'],
    ['Open', 'in_progress'],
    ['Pause TA', 'in_progress'],
    [' Ready for Dev ', 'backlog'],
    ['Unknown', null],
    ['', null],
  ];
  for (const [status, stage] of cases) assert.equal(stageOfJiraStatus(status, jira), stage, status);
});

test('jiraStage takes the most behind ticket of the profile projects and skips others and unknown statuses', () => {
  const stage = (tickets: Ticket[], current: Stage) => jiraStage(tickets, current, TEST_PROFILE);
  assert.equal(stage([], 'testing'), null);
  assert.equal(stage([statusTicket('APP-1')], 'testing'), null);
  assert.equal(stage([statusTicket('CRM-1', 'In QA')], 'in_progress'), null);
  assert.equal(stage([statusTicket('APP-1', 'Reopened')], 'testing'), null);
  assert.equal(stage([statusTicket('APP-1', 'In Review'), statusTicket('WEB-2', 'In QA')], 'in_progress'), 'in_review');
  assert.equal(stage([statusTicket('APP-1', 'Blocked'), statusTicket('WEB-2', 'In QA')], 'in_progress'), 'testing');
  assert.equal(stage([statusTicket('APP-1', 'Closed'), statusTicket('WEB-2', 'Closed'), statusTicket('CRM-3', 'Open')], 'testing'), 'done');
});

test('jiraStage даёт бэклог, только когда ни один тикет ещё не в работе', () => {
  const stage = (tickets: Ticket[]) => jiraStage(tickets, 'in_progress', TEST_PROFILE);
  assert.equal(stage([statusTicket('APP-1', 'To Do'), statusTicket('WEB-2', 'Ready for dev')]), 'backlog');
  assert.equal(stage([statusTicket('APP-1', 'To Do'), statusTicket('WEB-2')]), 'backlog');
  assert.equal(stage([statusTicket('APP-1', 'To Do'), statusTicket('WEB-2', 'In QA')]), 'in_progress');
  assert.equal(stage([statusTicket('APP-1', 'To Do'), statusTicket('WEB-2', 'Closed')]), 'in_progress');
});

test('jiraStage ignores tickets of projects outside the profile', () => {
  assert.equal(jiraStage([statusTicket('APP-1', 'Closed'), statusTicket('OPS-2')], 'testing', TEST_PROFILE), 'done');
});

test('jiraStage is null without Jira in the profile', () => {
  const { jira: _jira, ...withoutJira } = TEST_PROFILE;
  assert.equal(jiraStage([statusTicket('APP-1', 'Closed')], 'testing', withoutJira), null);
  assert.equal(jiraStage([statusTicket('APP-1', 'Closed')], 'testing', null), null);
});

test('jiraStage keeps the stage instead of done while a ticket is not known', () => {
  assert.equal(jiraStage([statusTicket('APP-1', 'Closed'), statusTicket('WEB-2', 'Reopened')], 'testing', TEST_PROFILE), 'testing');
  assert.equal(jiraStage([statusTicket('APP-1', 'Closed'), statusTicket('WEB-2')], 'awaiting_release', TEST_PROFILE), 'awaiting_release');
});

test('directionStage reads stage, falls back to the status and to В работе under a mark', () => {
  assert.equal(directionStage(dir('a', { status: 'testing' })), 'testing');
  assert.equal(directionStage(dir('a', { status: 'waiting' })), 'in_progress');
  assert.equal(directionStage(dir('a', { status: 'parked' })), 'in_progress');
  assert.equal(directionStage(dir('a', { status: 'waiting', stage: 'in_review' })), 'in_review');
});

test('dropIntent: a Jira-led direction keeps its stage column, takes marks and leaves a mark for its stage', () => {
  const manual = dir('m', { status: 'waiting', stage: 'testing' });
  const led = dir('j', { status: 'testing', stage: 'testing', stageFromJira: true });
  const ledWaiting = dir('w', { status: 'waiting', stage: 'testing', stageFromJira: true });
  assert.equal(dropIntent(manual, 'in_review'), 'move');
  assert.equal(dropIntent(led, 'testing'), 'move');
  assert.equal(dropIntent(led, 'in_review'), null);
  assert.equal(dropIntent(led, 'waiting'), 'move');
  assert.equal(dropIntent(led, 'parked'), 'move');
  assert.equal(dropIntent(ledWaiting, 'in_progress'), 'unmark');
  assert.equal(dropIntent(ledWaiting, 'testing'), 'unmark');
  assert.equal(dropIntent(ledWaiting, 'waiting'), 'move');
  assert.equal(dropIntent(ledWaiting, 'parked'), 'move');
});

// --- prompt texts for the stage ---

import type { Status } from './model.ts';
import { markClearedText } from './model.ts';
import { TEST_PROFILE } from './test-profile.ts';

function jiraEvent(id: string, when: string, text: string, kind: WorkEvent['kind']): WorkEvent {
  return { id, at: when, text, source: 'jira', kind };
}

test('markClearedText', () => {
  assert.equal(markClearedText('waiting', 'девопсы'), 'Больше не жду: девопсы');
  assert.equal(markClearedText('waiting', undefined), 'Больше не жду');
  assert.equal(markClearedText('parked', undefined), 'Вернул из отложенных');
});

test('agentPrompt names the stage under a mark', () => {
  const base = agentState();
  const marked = state({ directions: base.directions.map(d => (d.id === 'd1' ? { ...d, stage: 'testing' } : d)) });
  const prompt = agentPrompt(marked, { template: 'question', directionId: 'd1', include: [], extra: '', branch: 'dev' }, 'r', TEST_PROFILE);
  assert.match(prompt, /статус «Жду», жду: аналитика, этап «Тестирование»\./);
  const plain = state({ directions: [dir('d3', { title: 'Простое', status: 'testing' })] });
  assert.match(agentPrompt(plain, { template: 'question', directionId: 'd3', include: [], extra: '', branch: 'dev' }, 'r', TEST_PROFILE), /статус «Тестирование»\.\n/);
});

import { exampleData, firstStepsDone, jiraTicketKeys as jiraKeys, onboardingPrompts } from './model.ts';

const AT = '2026-11-13T09:00:00.000Z';

function ownDirection(id: string, fields: Partial<Direction> = {}): Direction {
  return { id, title: id, status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT, ...fields };
}

function onboardingState(directions: Direction[], todos: WorklogState['todos'] = []): WorklogState {
  return { ...EMPTY_STATE, directions, todos };
}

test('exampleData builds a marked direction with fake tickets, links, events, a todo and a note', () => {
  let n = 0;
  const { direction, todo, note } = exampleData(TEST_PROFILE, AT, () => `id${n++}`);
  assert.equal(direction.example, true);
  assert.match(direction.title, /^Пример: /);
  assert.equal(direction.status, 'in_progress');
  assert.deepEqual(direction.tickets.map(t => [t.key, t.platform, t.url]), [['APP-1001', 'App', ''], ['WEB-1002', 'Web', '']]);
  assert.ok(direction.links.length >= 4);
  for (const link of direction.links) assert.match(new URL(link.url).host, /(^|\.)(example\.com|figma\.com)$/);
  assert.ok(direction.events.length >= 3 && direction.events.every(e => e.source === 'manual' && e.at <= AT));
  assert.equal(todo.directionId, direction.id);
  assert.ok(todo.requestedBy);
  assert.deepEqual(note.directionIds, [direction.id]);
  assert.equal(new Set([direction.id, todo.id, note.id, ...direction.events.map(e => e.id)]).size, 3 + direction.events.length);
});

test('jiraTicketKeys leaves the example out', () => {
  let n = 0;
  const { direction } = exampleData(TEST_PROFILE, AT, () => `e${n++}`);
  assert.deepEqual(jiraKeys(onboardingState([direction]).directions), []);
});

test('exampleData without a profile uses neutral keys', () => {
  let n = 0;
  const { direction } = exampleData(null, AT, () => `x${n++}`);
  assert.deepEqual(direction.tickets.map(t => t.key), ['PROJ-1001', 'PROJ-1002']);
});

test('firstStepsDone ignores the example', () => {
  let n = 0;
  const example = exampleData(TEST_PROFILE, AT, () => `e${n++}`);
  const withExample = onboardingState([example.direction], [example.todo]);
  assert.deepEqual(firstStepsDone(withExample), { direction: false, tabs: false, event: false, todo: false });

  const quiet = ownDirection('own', { events: [{ id: 's', at: AT, text: 'Статус', source: 'system', kind: 'status' }, { id: 'j', at: AT, text: 'Jira', source: 'jira', kind: 'jira-status' }] });
  assert.deepEqual(firstStepsDone(onboardingState([example.direction, quiet], [example.todo])), { direction: true, tabs: false, event: false, todo: false });

  const told = ownDirection('own', { events: [{ id: 'c', at: AT, text: 'Сказал агенту', source: 'claude', kind: 'note' }] });
  const todo = { id: 't', text: 'Дело', done: false, createdAt: AT };
  assert.deepEqual(firstStepsDone(onboardingState([example.direction, told], [example.todo, todo])), { direction: true, tabs: false, event: true, todo: true });
});

test('firstStepsDone marks tabs once the tabs were read', () => {
  const own = ownDirection('own');
  assert.equal(firstStepsDone(onboardingState([own])).tabs, false);
  const read = { ...onboardingState([own]), onboarding: { tabsReadAt: AT } };
  assert.deepEqual(firstStepsDone(read), { direction: true, tabs: true, event: false, todo: false });
});

test('onboardingPrompts take the prefixes from the profile and the name of the first own direction', () => {
  let n = 0;
  const example = exampleData(TEST_PROFILE, AT, () => `e${n++}`).direction;
  const fresh = onboardingPrompts(TEST_PROFILE, [example]);
  assert.equal(fresh.direction, 'заведи в worklog направление по задачам APP-1234 и WEB-567');
  assert.equal(fresh.event, 'запиши в worklog по карте: бэк поправил выдачу точек, жду стенд');
  assert.equal(fresh.link, 'добавь в worklog к карте ссылку на макет: <ссылка>');
  assert.equal(fresh.todo, 'добавь в worklog дело: завести задачу на бэк, просил аналитик');
  assert.equal(fresh.repeat, 'добавь в worklog повторяющееся дело: дейлик каждый будний день в 11:30');
  assert.equal(fresh.tabs, 'разбери вкладки chrome в worklog');

  const own = onboardingPrompts(TEST_PROFILE, [example, ownDirection('theme', { title: 'Тёмная тема' }), ownDirection('old', { title: 'Старое', status: 'done', order: -1 })]);
  assert.equal(own.event, 'запиши в worklog по направлению «Тёмная тема»: бэк поправил выдачу точек, жду стенд');
  assert.equal(own.link, 'добавь в worklog к направлению «Тёмная тема» ссылку на макет: <ссылка>');

  assert.equal(onboardingPrompts(null, []).direction, 'заведи в worklog направление по задачам PROJ-1234 и PROJ-567');
});

test('updateCheckOf tells a new version from local work', () => {
  assert.equal(updateCheckOf(null), 'none');
  assert.equal(updateCheckOf({ ahead: 0, behind: 0, dirty: true }), 'none');
  assert.equal(updateCheckOf({ ahead: 0, behind: 2, dirty: false }), 'available');
  assert.equal(updateCheckOf({ ahead: 1, behind: 2, dirty: false }), 'local-changes');
  assert.equal(updateCheckOf({ ahead: 0, behind: 2, dirty: true }), 'local-changes');
});

test('parseUpdateRun reads a run, drops garbage and fails a stale running one', () => {
  const now = new Date('2026-11-13T12:00:00.000Z');
  const done = { phase: 'done', startedAt: '2026-11-13T11:58:00.000Z', finishedAt: '2026-11-13T11:59:00.000Z' };
  assert.deepEqual(parseUpdateRun(done, now), done);
  const failed = { phase: 'failed', startedAt: '2026-11-13T11:58:00.000Z', error: 'не удалось собрать окно', dataRestored: true };
  assert.deepEqual(parseUpdateRun(failed, now), failed);
  assert.deepEqual(parseUpdateRun({ phase: 'running', startedAt: '2026-11-13T11:50:00.000Z' }, now), { phase: 'running', startedAt: '2026-11-13T11:50:00.000Z' });
  for (const garbage of [{}, 'x', null, { phase: 'other', startedAt: '2026-11-13T11:58:00.000Z' }, { phase: 'done', startedAt: 'вчера' }]) assert.equal(parseUpdateRun(garbage, now), null);
  assert.deepEqual(parseUpdateRun({ phase: 'running', startedAt: '2026-11-13T11:44:00.000Z' }, now), { phase: 'failed', startedAt: '2026-11-13T11:44:00.000Z', error: 'обновление прервалось' });
});

test('updateFailureText says what is left', () => {
  const run = { phase: 'failed' as const, startedAt: '2026-11-13T11:58:00.000Z', error: 'не удалось скачать пакеты npm' };
  assert.equal(updateFailureText(run), 'Не удалось обновить Worklog: не удалось скачать пакеты npm. Осталась прежняя версия, данные не тронуты.');
  assert.equal(updateFailureText({ ...run, dataRestored: true }), 'Не удалось обновить Worklog: не удалось скачать пакеты npm. Осталась прежняя версия, данные возвращены из снимка перед обновлением.');
});

test('updateFailureText: новая версия не остановилась — она ещё работает, прежняя после перезапуска, снимок цел', () => {
  const run = { phase: 'failed' as const, startedAt: '2026-12-14T12:00:00.000Z', error: UPDATE_STUCK };
  assert.equal(
    updateFailureText(run),
    'Не удалось обновить Worklog: новая версия не останавливается и всё ещё работает. Перезапустите Worklog — запустится прежняя версия; снимок данных перед обновлением сохранён.',
  );
});

test('a running run with its update process is judged by that process, not by its age', () => {
  const now = new Date('2026-11-13T12:00:00.000Z');
  const old = '2026-11-13T11:40:00.000Z';
  assert.deepEqual(parseUpdateRun({ phase: 'running', startedAt: old, pid: 42 }, now, pid => pid === 42), { phase: 'running', startedAt: old, pid: 42 });
  assert.deepEqual(parseUpdateRun({ phase: 'running', startedAt: '2026-11-13T11:59:00.000Z', pid: 42 }, now, () => false), {
    phase: 'failed',
    startedAt: '2026-11-13T11:59:00.000Z',
    error: 'обновление прервалось',
  });
});

import type { TodoInputKind } from './model.ts';
import { liftDayTodos, nextWorkday, parseTodoInput, todoWhen } from './model.ts';

// Monday
const INPUT_TODAY = new Date(2026, 10, 30);

function dueOfInput(text: string): string | undefined {
  return parseTodoInput(text, INPUT_TODAY).fields.due;
}

test('parseTodoInput takes the due date, the time, the requester and the link out of the text', () => {
  const input = 'Завести задачу на бэк завтра в 15:00 от Ани https://jira.example.com/browse/APP-7';
  const parsed = parseTodoInput(input, INPUT_TODAY);
  assert.equal(parsed.text, 'Завести задачу на бэк');
  assert.deepEqual(parsed.fields, { due: '2026-12-01', onDay: true, time: '15:00', requestedBy: 'Ани', url: 'https://jira.example.com/browse/APP-7' });
  const pieces = Object.fromEntries(parsed.parts.map(part => [part.kind, input.slice(part.start, part.end)]));
  assert.deepEqual(pieces, { due: 'завтра', time: 'в 15:00', requestedBy: 'от Ани', url: 'https://jira.example.com/browse/APP-7' });
});

test('parseTodoInput reads relative days, weekdays and dates', () => {
  assert.equal(dueOfInput('Созвон сегодня'), '2026-11-30');
  assert.equal(dueOfInput('Созвон послезавтра'), '2026-12-02');
  assert.equal(dueOfInput('Отчёт в пт'), '2026-12-04');
  assert.equal(dueOfInput('Отчёт в пятницу'), '2026-12-04');
  assert.equal(dueOfInput('Ревью во вторник'), '2026-12-01');
  // today's weekday means next week
  assert.equal(dueOfInput('Созвон в пн'), '2026-12-07');
  assert.equal(dueOfInput('Сдать 5.12'), '2026-12-05');
  assert.equal(dueOfInput('Сдать 05.12'), '2026-12-05');
  // already past this year
  assert.equal(dueOfInput('Сдать 1.11'), '2027-11-01');
  assert.equal(dueOfInput('Сдать 5.12.2027'), '2027-12-05');
  assert.equal(dueOfInput('Сдать 31.02'), undefined);
});

test('parseTodoInput reads a time only with «в» or with minutes', () => {
  const timeOf = (text: string): string | undefined => parseTodoInput(text, INPUT_TODAY).fields.time;
  assert.equal(timeOf('Созвон в 9:30'), '09:30');
  assert.equal(timeOf('Созвон в 15'), '15:00');
  assert.equal(timeOf('Созвон 15:00'), '15:00');
  assert.equal(timeOf('Созвон в 25'), undefined);
  assert.equal(timeOf('Выкатить версия 2'), undefined);
});

test('parseTodoInput takes the requester only at the end and with a capital letter', () => {
  const fromOf = (text: string): string | undefined => parseTodoInput(text, INPUT_TODAY).fields.requestedBy;
  assert.equal(fromOf('Посмотреть MR от Олега'), 'Олега');
  assert.equal(parseTodoInput('Посмотреть MR от Олега', INPUT_TODAY).text, 'Посмотреть MR');
  assert.equal(fromOf('Посмотреть MR от Ани Лесной'), 'Ани Лесной');
  assert.equal(fromOf('Ответить от имени команды'), undefined);
  assert.equal(fromOf('Спросить от Ани про релиз'), undefined);
});

test('parseTodoInput leaves words that only contain a keyword', () => {
  for (const text of ['Купить завтрак', 'Отчёт вторника', 'пятничный релиз', 'сегодняшний созвон']) {
    assert.deepEqual(parseTodoInput(text, INPUT_TODAY), { text, parts: [], fields: {} }, text);
  }
});

test('parseTodoInput takes the first piece of each kind and skips ignored kinds', () => {
  const twice = parseTodoInput('Решить завтра или послезавтра', INPUT_TODAY);
  assert.equal(twice.fields.due, '2026-12-01');
  assert.equal(twice.text, 'Решить или послезавтра');

  const ignored: TodoInputKind[] = ['due'];
  const parsed = parseTodoInput('Созвон завтра в 15 от Ани', INPUT_TODAY, ignored);
  assert.equal(parsed.text, 'Созвон завтра');
  assert.deepEqual(parsed.fields, { time: '15:00', requestedBy: 'Ани' });
});

test('parseTodoInput tidies what is left', () => {
  assert.equal(parseTodoInput('Прочитать https://example.com/a, завтра', INPUT_TODAY).text, 'Прочитать');
  assert.equal(parseTodoInput('Во вторник ревью', INPUT_TODAY).text, 'Ревью');
  assert.equal(parseTodoInput('Ревью  завтра  кода', INPUT_TODAY).text, 'Ревью кода');
});

test('parseTodoInput takes «до», «к» and «на» along with a day or a date', () => {
  const cases: [string, string, string, string][] = [
    ['Сдать отчёт до завтра', 'Сдать отчёт', '2026-12-01', 'до завтра'],
    ['Сделать к 5.12', 'Сделать', '2026-12-05', 'к 5.12'],
    ['Перенести на завтра', 'Перенести', '2026-12-01', 'на завтра'],
    ['До послезавтра ответить Ане', 'Ответить Ане', '2026-12-02', 'До послезавтра'],
  ];
  for (const [input, text, due, piece] of cases) {
    const parsed = parseTodoInput(input, INPUT_TODAY);
    assert.deepEqual([parsed.text, parsed.fields.due, input.slice(parsed.parts[0].start, parsed.parts[0].end)], [text, due, piece], input);
  }
  assert.deepEqual(parseTodoInput('Обед на завтрак', INPUT_TODAY).parts, []);
});

test('parseTodoInput keeps the whole line when nothing but the pieces is left', () => {
  assert.deepEqual(parseTodoInput('завтра в 15', INPUT_TODAY), { text: 'завтра в 15', parts: [], fields: {} });
});

test('nextWorkday skips the weekend', () => {
  assert.equal(nextWorkday('2026-11-30'), '2026-12-01');
  assert.equal(nextWorkday('2026-12-04'), '2026-12-07');
  assert.equal(nextWorkday('2026-12-05'), '2026-12-07');
  assert.equal(nextWorkday('2026-12-06'), '2026-12-07');
  assert.equal(nextWorkday('2026-12-31'), '2027-01-01');
});

import type { FocusData } from './model.ts';
import { advanceFocus, applyFocusAction, EMPTY_FOCUS, focusLeftMs, focusTodo, nextFocusChange } from './model.ts';

const FOCUS_TODOS: Todo[] = [
  { id: 't1', text: 'Завести задачу на бэк', done: false, createdAt: '2026-11-01T00:00:00.000Z' },
  { id: 't2', text: 'Ответить в треде', done: false, createdAt: '2026-11-01T00:00:00.000Z' },
];

function hm(hours: number, minutes: number, day = 30): Date {
  return new Date(2026, 10, day, hours, minutes);
}

function started(todoId = 't1', now = hm(10, 0)): FocusData {
  return applyFocusAction(advanceFocus(EMPTY_FOCUS, FOCUS_TODOS, now).data, 'start', todoId, now);
}

test('a pomodoro runs 25 minutes, its break 5, and each is counted once', () => {
  const data = started();
  assert.deepEqual(data.current, { todoId: 't1', phase: 'focus', round: 1, endsAt: hm(10, 25).toISOString() });
  assert.equal(nextFocusChange(data), hm(10, 25).toISOString());

  const onBreak = advanceFocus(data, FOCUS_TODOS, hm(10, 26));
  assert.deepEqual(onBreak.data.current, { todoId: 't1', phase: 'break', round: 1, endsAt: hm(10, 30).toISOString() });
  assert.deepEqual(onBreak.data.counts, { t1: 1 });
  assert.equal(onBreak.data.today, 1);
  assert.deepEqual(onBreak.changes, [{ kind: 'focus-end', at: hm(10, 25).toISOString(), todoId: 't1', longBreak: false }]);

  const idle = advanceFocus(onBreak.data, FOCUS_TODOS, hm(10, 31));
  assert.deepEqual(idle.data.current, { todoId: 't1', phase: 'idle', round: 2 });
  assert.deepEqual(idle.changes.map(c => [c.kind, c.at]), [['break-end', hm(10, 30).toISOString()]]);
  assert.equal(nextFocusChange(idle.data), null);

  const again = advanceFocus(idle.data, FOCUS_TODOS, hm(10, 32));
  assert.deepEqual(again, { data: idle.data, changes: [] });

  const both = advanceFocus(data, FOCUS_TODOS, hm(10, 40));
  assert.deepEqual(both.changes.map(c => c.kind), ['focus-end', 'break-end']);
  assert.deepEqual(both.data.counts, { t1: 1 });
});

test('the fourth pomodoro is followed by a long break and a new cycle', () => {
  let data: FocusData = { ...started(), current: { todoId: 't1', phase: 'focus', round: 4, endsAt: hm(10, 25).toISOString() } };
  data = advanceFocus(data, FOCUS_TODOS, hm(10, 26)).data;
  assert.deepEqual(data.current, { todoId: 't1', phase: 'break', round: 4, endsAt: hm(10, 40).toISOString(), longBreak: true });
  data = advanceFocus(data, FOCUS_TODOS, hm(10, 41)).data;
  assert.deepEqual(data.current, { todoId: 't1', phase: 'idle', round: 1 });
});

test('a paused pomodoro keeps what is left until it is resumed', () => {
  const paused = applyFocusAction(started(), 'pause', undefined, hm(10, 10));
  assert.deepEqual(paused.current, { todoId: 't1', phase: 'focus', round: 1, pausedMs: 15 * 60_000 });
  assert.equal(focusLeftMs(paused.current ?? { todoId: '', phase: 'idle', round: 1 }, hm(12, 0)), 15 * 60_000);
  assert.deepEqual(advanceFocus(paused, FOCUS_TODOS, hm(11, 10)).changes, []);
  const resumed = applyFocusAction(paused, 'resume', undefined, hm(11, 10));
  assert.equal(resumed.current?.endsAt, hm(11, 25).toISOString());
  // a pause fits only a running pomodoro
  assert.equal(applyFocusAction(paused, 'pause', undefined, hm(11, 10)), paused);
});

test('stop drops the pomodoro, skip-break moves on, clear ends the focus', () => {
  const stopped = applyFocusAction(started(), 'stop', undefined, hm(10, 10));
  assert.deepEqual(stopped.current, { todoId: 't1', phase: 'idle', round: 1 });
  assert.deepEqual(stopped.counts, {});

  const onBreak = advanceFocus(started(), FOCUS_TODOS, hm(10, 26)).data;
  assert.deepEqual(applyFocusAction(onBreak, 'skip-break', undefined, hm(10, 27)).current, { todoId: 't1', phase: 'idle', round: 2 });
  const longBreak: FocusData = { ...onBreak, current: { todoId: 't1', phase: 'break', round: 4, endsAt: hm(10, 40).toISOString(), longBreak: true } };
  assert.equal(applyFocusAction(longBreak, 'skip-break', undefined, hm(10, 27)).current?.round, 1);

  assert.equal(applyFocusAction(onBreak, 'clear', undefined, hm(10, 27)).current, null);
  assert.equal(applyFocusAction(stopped, 'skip-break', undefined, hm(10, 27)), stopped);
});

test('starting another todo restarts a pomodoro but keeps a break running', () => {
  const switched = applyFocusAction(started(), 'start', 't2', hm(10, 10));
  assert.deepEqual(switched.current, { todoId: 't2', phase: 'focus', round: 1, endsAt: hm(10, 35).toISOString() });

  const onBreak = advanceFocus(started(), FOCUS_TODOS, hm(10, 26)).data;
  assert.deepEqual(applyFocusAction(onBreak, 'start', 't2', hm(10, 27)).current, { ...onBreak.current, todoId: 't2' });

  const idle: FocusData = { ...onBreak, current: { todoId: 't1', phase: 'idle', round: 3 } };
  assert.deepEqual(applyFocusAction(idle, 'start', 't1', hm(11, 0)).current, { todoId: 't1', phase: 'focus', round: 3, endsAt: hm(11, 25).toISOString() });
});

test('a done or deleted todo is current no more; a pomodoro ending after it was done is not counted', () => {
  const data = started();
  const done = FOCUS_TODOS.map(todo => (todo.id === 't1' ? { ...todo, done: true, doneAt: hm(10, 10).toISOString() } : todo));
  assert.equal(focusTodo(data, done), undefined);
  assert.equal(focusTodo(data, FOCUS_TODOS)?.id, 't1');
  const after = advanceFocus(data, done, hm(10, 30));
  assert.equal(after.data.current, null);
  assert.deepEqual(after.data.counts, {});

  const counted: FocusData = { ...data, counts: { t1: 2, gone: 5 } };
  assert.deepEqual(advanceFocus(counted, FOCUS_TODOS, hm(10, 1)).data.counts, { t1: 2 });
});

test('a pomodoro that ended before its todo was done counts, though written later', () => {
  const done = FOCUS_TODOS.map(todo => (todo.id === 't1' ? { ...todo, done: true, doneAt: hm(10, 40).toISOString() } : todo));
  const after = advanceFocus(started(), done, hm(10, 45)).data;
  assert.deepEqual([after.counts, after.today, after.current], [{ t1: 1 }, 1, null]);
});

test('finishing or dropping the current todo keeps the place in the cycle', () => {
  const onBreak: FocusData = { current: { todoId: 't1', phase: 'break', round: 3, endsAt: hm(10, 30).toISOString() }, counts: {}, day: '2026-11-30', today: 3 };
  const done = FOCUS_TODOS.map(todo => (todo.id === 't1' ? { ...todo, done: true, doneAt: hm(10, 27).toISOString() } : todo));
  const dropped = advanceFocus(onBreak, done, hm(10, 28)).data;
  assert.equal(dropped.current, null);
  assert.equal(applyFocusAction(dropped, 'start', 't2', hm(10, 29)).current?.round, 4);

  const idle: FocusData = { ...onBreak, current: { todoId: 't1', phase: 'idle', round: 4 } };
  assert.equal(applyFocusAction(advanceFocus(idle, done, hm(10, 28)).data, 'start', 't2', hm(10, 29)).current?.round, 4);

  const running: FocusData = { ...onBreak, current: { todoId: 't1', phase: 'focus', round: 2, endsAt: hm(10, 40).toISOString() } };
  assert.equal(applyFocusAction(applyFocusAction(running, 'clear', undefined, hm(10, 20)), 'start', 't2', hm(10, 21)).current?.round, 2);
  const deleted = advanceFocus(running, FOCUS_TODOS.filter(todo => todo.id !== 't1'), hm(10, 20)).data;
  assert.equal(applyFocusAction(deleted, 'start', 't2', hm(10, 21)).current?.round, 2);

  // a new day starts the cycle anew
  const tomorrow = advanceFocus(dropped, FOCUS_TODOS, new Date(2026, 11, 1, 9, 0)).data;
  assert.equal(applyFocusAction(tomorrow, 'start', 't2', new Date(2026, 11, 1, 9, 1)).current?.round, 1);
});

test('a new day starts the day count anew and an idle cycle from the first pomodoro', () => {
  const idle: FocusData = { current: { todoId: 't1', phase: 'idle', round: 3 }, counts: { t1: 6 }, day: '2026-11-30', today: 6 };
  assert.equal(advanceFocus(idle, FOCUS_TODOS, hm(18, 0)).data.today, 6);
  const tomorrow = advanceFocus(idle, FOCUS_TODOS, new Date(2026, 11, 1, 9, 0)).data;
  assert.deepEqual([tomorrow.day, tomorrow.today, tomorrow.current?.round, tomorrow.counts.t1], ['2026-12-01', 0, 1, 6]);
});

import { INTEGRATION_TASK_PHRASES, jiraIntegrationState, jiraTokenPageUrl } from './model.ts';
import type { JiraSteps } from './model.ts';

const STEPS_DONE: JiraSteps = { cert: 'done', password: 'done', token: 'done' };

test('jiraIntegrationState: on is checked, off is «отключена» only with every step passed', () => {
  assert.equal(jiraIntegrationState(true, STEPS_DONE, 'fail'), 'error');
  assert.equal(jiraIntegrationState(true, STEPS_DONE, 'ok'), 'on');
  assert.equal(jiraIntegrationState(false, STEPS_DONE, null), 'off');
  assert.equal(jiraIntegrationState(false, { cert: 'skip', password: 'skip', token: 'done' }, null), 'off');
  assert.equal(jiraIntegrationState(false, { ...STEPS_DONE, token: 'todo' }, null), 'none');
  assert.equal(jiraIntegrationState(false, { ...STEPS_DONE, cert: 'legacy' }, null), 'none');
});

test('jiraTokenPageUrl joins without a double slash', () => {
  const page = '/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens';
  assert.equal(jiraTokenPageUrl('https://jira.example.com/'), `https://jira.example.com${page}`);
  assert.equal(jiraTokenPageUrl('https://jira.example.com'), `https://jira.example.com${page}`);
});

test('agentPrompt для подключения Толка через агента: фраза и правило неудачи', () => {
  const prompt = agentPrompt(agentState(), { template: 'integration', integration: 'talk-connect', include: [], extra: '', branch: 'dev' }, 'r2', TEST_PROFILE);
  assert.match(prompt, /Фраза: «подключи толк в worklog»/);
  assert.match(prompt, /agent done r2 --failed/);
  assert.equal(INTEGRATION_TASK_PHRASES['jira-connect'], 'подключи jira в worklog');
  assert.equal(INTEGRATION_TASK_PHRASES['chat-connect'], 'подключи rocket.chat в worklog');
  assert.equal(INTEGRATION_TASK_PHRASES['jenkins-connect'], 'подключи jenkins в worklog');
});

test('agentPrompt for an integration names the phrase and leaves git and records alone', () => {
  const prompt = agentPrompt(agentState(), { template: 'integration', integration: 'transcribe-connect', include: [], extra: '', branch: 'dev' }, 'r1', TEST_PROFILE);
  assert.match(prompt, /разделы «Rules» и «Integrations»/);
  assert.match(prompt, /`~\/\.local\/bin\/worklog where --json`/);
  assert.match(prompt, /из поля install/);
  assert.doesNotMatch(prompt, /readlink|клон/);
  assert.match(prompt, new RegExp(`Фраза: «${INTEGRATION_TASK_PHRASES['transcribe-connect']}»`));
  assert.match(prompt, /~\/\.local\/bin\/worklog agent done r1/);
  assert.match(prompt, /~\/\.local\/bin\/worklog agent done r1 --failed "/);
  assert.doesNotMatch(prompt, /worklog-update|worklog-notes|Коммить|переключись/);
  assert.equal(agentRunTitle({ direction: undefined, todo: undefined }, 'integration', 'transcribe-connect'), 'Интеграция · подключи расшифровку созвонов в worklog');
});

const CHAT = 'https://chat.example.com';
const RID = 'AbCdEfGhIjKlMnOpQ';

test('chatAppLink: личка по id комнаты — с rid и путём', () => {
  assert.equal(chatAppLink(`${CHAT}/direct/${RID}`, CHAT), `rocketchat://room?host=chat.example.com&rid=${RID}&path=direct%2F${RID}`);
});

test('chatAppLink: ссылка на сообщение переносит msg в путь', () => {
  assert.equal(chatAppLink(`${CHAT}/direct/${RID}?msg=Zx9Yw8`, CHAT), `rocketchat://room?host=chat.example.com&rid=${RID}&path=direct%2F${RID}%3Fmsg%3DZx9Yw8`);
});

test('chatAppLink: личка по логину, канал и группа — только путь', () => {
  assert.equal(chatAppLink(`${CHAT}/direct/olegs`, CHAT), 'rocketchat://room?host=chat.example.com&path=direct%2Folegs');
  assert.equal(chatAppLink(`${CHAT}/channel/general`, CHAT), 'rocketchat://room?host=chat.example.com&path=channel%2Fgeneral');
  assert.equal(chatAppLink(`${CHAT}/group/${RID}`, CHAT), `rocketchat://room?host=chat.example.com&path=group%2F${RID}`);
});

test('chatAppLink: кириллица в имени и порт в адресе', () => {
  assert.equal(chatAppLink(`${CHAT}/group/Команда`, CHAT), 'rocketchat://room?host=chat.example.com&path=group%2F%D0%9A%D0%BE%D0%BC%D0%B0%D0%BD%D0%B4%D0%B0');
  assert.equal(chatAppLink('https://chat.example.com:3443/channel/dev', 'https://chat.example.com:3443'), 'rocketchat://room?host=chat.example.com%3A3443&path=channel%2Fdev');
});

test('chatAppLink: чужой адрес, подделка поддомена, http и чужие пути — null', () => {
  const refused = [
    'https://other.example.com/direct/olegs',
    'https://chat.example.com.evil.example.org/direct/olegs',
    'https://evil.example.org/https://chat.example.com/direct/olegs',
    'http://chat.example.com/direct/olegs',
    `${CHAT}/home`,
    `${CHAT}/direct`,
    `${CHAT}/direct/`,
    `${CHAT}/direct/olegs/extra`,
    `${CHAT}/admin/olegs`,
    `${CHAT}/direct/olegs?token=1`,
    `${CHAT}/group/a%2Fb`,
    `${CHAT}/group/%E0%A4%A`,
    `${CHAT}/direct/olegs?msg=a&x=1`,
    'rocketchat://room?host=chat.example.com',
    'not a link',
    '',
  ];
  for (const link of refused) assert.equal(chatAppLink(link, CHAT), null, link);
});

test('isChatRoomId: от 17 букв и цифр', () => {
  assert.equal(isChatRoomId(RID), true);
  assert.equal(isChatRoomId('olegs'), false);
  assert.equal(isChatRoomId('abcdefghijklmnop-'), false);
});

// --- the branches of a direction ---

import { branchTail, isChildBranch, mergeRequestTitle } from './model.ts';

test('isChildBranch: the base, a separator and a tail without ticket keys', () => {
  const base = 'feature/APP-1';
  for (const name of ['feature/APP-1_aliases', 'feature/APP-1-fix', 'feature/APP-1/x']) assert.equal(isChildBranch(base, name), true, name);
  for (const name of ['feature/APP-1', 'feature/APP-12', 'feature/APP-1_WEB-2', 'feature/APP-1_', 'hotfix/APP-1_x']) assert.equal(isChildBranch(base, name), false, name);
});

test('branchTail and mergeRequestTitle tell a child branch by its tail', () => {
  const base = 'feature/APP-1_WEB-2';
  assert.equal(branchTail(base, `${base}_widget`), '_widget');
  assert.equal(branchTail(base, base), '');
  assert.equal(mergeRequestTitle(12, base, base), 'MR !12');
  assert.equal(mergeRequestTitle(14, base, `${base}_widget`), 'MR !14 _widget');
});

import { ownBranches } from './model.ts';

test('ownBranches keeps the base and its children, drops branches of an old base', () => {
  const base = 'feature/APP-1_WEB-2';
  const found = [{ name: 'feature/APP-1', mr: 7 }, { name: base, mr: 8 }, { name: `${base}_x`, mr: null }];
  assert.deepEqual(ownBranches(base, found), [{ name: base, mr: 8 }, { name: `${base}_x`, mr: null }]);
});

import { checklistItems, checklistsFor } from './model.ts';

test('checklistItems takes the list lines of a note, or every line when it has no list', () => {
  assert.deepEqual(checklistItems('Перед ревью:\n1. упростить код\n2) прогнать тесты\n- [ ] обновить README\n* написать в чат\n\nпотом'), [
    'упростить код',
    'прогнать тесты',
    'обновить README',
    'написать в чат',
  ]);
  assert.deepEqual(checklistItems(' собрать архив \n\n отдать тестировщику'), ['собрать архив', 'отдать тестировщику']);
});

test('checklistsFor gives the notes for the stage right after the direction’s own', () => {
  const base: Direction = { id: 'd', title: 'x', status: 'in_progress', stage: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: '', updatedAt: '' };
  const note = (id: string, beforeStage?: Note['beforeStage']): Note => ({ id, title: id, body: '', directionIds: [], files: [], urls: [], ...(beforeStage ? { beforeStage } : {}), createdAt: '', updatedAt: '' });
  const notes = [note('review', 'in_review'), note('qa', 'testing'), note('plain')];

  assert.deepEqual(checklistsFor(base, notes).map(n => n.id), ['review']);
  assert.deepEqual(checklistsFor({ ...base, status: 'waiting', stage: 'in_review' }, notes).map(n => n.id), ['qa']);
  assert.deepEqual(checklistsFor({ ...base, status: 'done', stage: 'done' }, notes), []);
  assert.deepEqual(checklistsFor({ ...base, example: true }, notes), []);
});


function dayTodo(id: string, fields: Partial<Todo> = {}): Todo {
  return { id, text: id, done: false, createdAt: '2026-12-01T09:00:00.000Z', ...fields };
}

test('todoWhen: a todo «в день» waits for its day, the next workday shows it at the end', () => {
  // Thursday and Friday
  const thu = '2026-12-10';
  const fri = '2026-12-11';
  assert.equal(todoWhen(dayTodo('a'), thu), 'now');
  assert.equal(todoWhen(dayTodo('a', { due: '2027-04-01' }), thu), 'now');
  assert.equal(todoWhen(dayTodo('a', { due: thu, onDay: true }), thu), 'now');
  assert.equal(todoWhen(dayTodo('a', { due: '2026-12-01', onDay: true }), thu), 'now');
  assert.equal(todoWhen(dayTodo('a', { due: fri, onDay: true }), thu), 'soon');
  assert.equal(todoWhen(dayTodo('a', { due: '2026-12-12', onDay: true }), fri), 'soon');
  assert.equal(todoWhen(dayTodo('a', { due: '2026-12-14', onDay: true }), fri), 'soon');
  assert.equal(todoWhen(dayTodo('a', { due: '2026-12-15', onDay: true }), fri), 'later');
  assert.equal(todoWhen(dayTodo('a', { due: '2027-04-01', onDay: true }), thu), 'later');
});

test('liftDayTodos puts a todo «в день» on its day under the open routine, once', () => {
  const today = '2026-12-11';
  const routine = dayTodo('routine', { repeatId: 'r', due: today });
  const plain = dayTodo('plain');
  const day = dayTodo('day', { due: today, onDay: true });
  const lifted = liftDayTodos([routine, plain, day], today);
  assert.deepEqual(lifted?.map(todo => todo.id), ['routine', 'day', 'plain']);
  assert.equal(lifted?.[1].liftedOn, today);
  assert.equal(liftDayTodos(lifted ?? [], today), null);
});

test('liftDayTodos lifts a missed day, never a deadline or a done todo', () => {
  const today = '2026-12-11';
  const missed = dayTodo('missed', { due: '2026-12-09', onDay: true });
  const lifted = liftDayTodos([dayTodo('plain'), missed], today);
  assert.deepEqual(lifted?.map(todo => todo.id), ['missed', 'plain']);
  assert.equal(liftDayTodos([dayTodo('plain'), dayTodo('deadline', { due: today })], today), null);
  assert.equal(liftDayTodos([dayTodo('plain'), dayTodo('done', { due: today, onDay: true, done: true })], today), null);
  assert.equal(liftDayTodos([dayTodo('plain'), dayTodo('later', { due: '2026-12-14', onDay: true })], today), null);
});

test('liftDayTodos lifts again when the day was moved after the lift', () => {
  const today = '2026-12-11';
  const moved = dayTodo('moved', { due: today, onDay: true, liftedOn: '2026-12-09' });
  assert.deepEqual(liftDayTodos([dayTodo('plain'), moved], today)?.map(todo => todo.id), ['moved', 'plain']);
});

test('parseTodoInput: «до» and «к» make a deadline, any other date a day', () => {
  const onDayOf = (text: string): boolean | undefined => parseTodoInput(text, INPUT_TODAY).fields.onDay;
  assert.equal(onDayOf('Позвонить до пт'), undefined);
  assert.equal(onDayOf('Сдать к 5.12'), undefined);
  assert.equal(onDayOf('Сдать до завтра'), undefined);
  assert.equal(onDayOf('Позвонить в пт'), true);
  assert.equal(onDayOf('Сдать на 5.12'), true);
  assert.equal(onDayOf('Позвонить завтра'), true);
  assert.equal(onDayOf('Продлить 1.04'), true);
  assert.equal(onDayOf('Позвонить'), undefined);
  const part = parseTodoInput('Позвонить в пт', INPUT_TODAY).parts.find(p => p.kind === 'due');
  assert.equal(part?.onDay, true);
  assert.equal(parseTodoInput('Позвонить до пт', INPUT_TODAY).parts.find(p => p.kind === 'due')?.onDay, undefined);
});

test('parseTodoInput reads a weekday deadline: «до пт», «до пятницы», «к пятнице»', () => {
  for (const text of ['Отчёт до пт', 'Отчёт до пятницы', 'Отчёт к пятнице', 'Отчёт к пт']) {
    const parsed = parseTodoInput(text, INPUT_TODAY);
    assert.equal(parsed.fields.due, '2026-12-04', text);
    assert.equal(parsed.fields.onDay, undefined, text);
    assert.equal(parsed.text, 'Отчёт', text);
  }
  assert.equal(dueOfInput('Ревью до понедельника'), '2026-12-07');
  assert.equal(dueOfInput('Ревью до среды'), '2026-12-02');
});

test('parseTodoInput: «к среде» is a test environment, not a deadline', () => {
  for (const text of ['Запросить доступ к среде разработки', 'Подключиться к ср тест']) {
    assert.deepEqual(parseTodoInput(text, INPUT_TODAY).parts, [], text);
  }
  assert.equal(dueOfInput('Отчёт до среды'), '2026-12-02');
});


const HEX64 = 'a'.repeat(64);
const GOOD_MANIFEST: ReleaseManifest = {
  version: '2026.12.10',
  shellMin: '2026.12.01',
  content: { url: 'https://example.com/content.tgz', sha256: HEX64 },
  shells: { 'mac-arm64': { url: 'https://example.com/shell-mac-arm64.zip', sha256: HEX64 } },
  page: 'https://example.com/releases/2026.12.10',
};

test('версии сравниваются почисленно', () => {
  assert.ok(compareVersions('2026.12.9', '2026.12.10') < 0);
  assert.ok(compareVersions('2026.12.10', '2026.12.10.1') < 0);
  assert.equal(compareVersions('2026.12.10.0', '2026.12.10'), 0);
  assert.ok(compareVersions('2027.01.01', '2026.12.31.5') > 0);
});

test('манифест: чужая схема, плохая версия или сумма — null', () => {
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, version: '12.20' }), null);
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, shellMin: 'мусор' }), null);
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, content: { url: 'http://example.com/a', sha256: HEX64 } }), null);
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, content: { url: GOOD_MANIFEST.content.url, sha256: 'abc' } }), null);
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, page: 'http://example.com/x' }), null);
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, shells: { 'linux-x64': GOOD_MANIFEST.content } }), null);
  assert.equal(parseReleaseManifest(null), null);
  assert.equal(parseReleaseManifest('{}'), null);
  assert.deepEqual(parseReleaseManifest(GOOD_MANIFEST), GOOD_MANIFEST);
});

test('манифест: локальный http://127.0.0.1 допустим, чужой http — нет', () => {
  const local = { ...GOOD_MANIFEST, content: { url: 'http://127.0.0.1:8080/content.tgz', sha256: HEX64 } };
  assert.deepEqual(parseReleaseManifest(local), local);
  const tricky = { ...GOOD_MANIFEST, content: { url: 'http://127.0.0.1.example.com/content.tgz', sha256: HEX64 } };
  assert.equal(parseReleaseManifest(tricky), null);
  const userinfo = { ...GOOD_MANIFEST, content: { url: 'http://127.0.0.1@example.com/content.tgz', sha256: HEX64 } };
  assert.equal(parseReleaseManifest(userinfo), null);
});

test('новая оболочка нужна, только если она старше shellMin', () => {
  const latest = { ...GOOD_MANIFEST, version: '2026.12.20', shellMin: '2026.12.18' };
  assert.equal(releaseCheckOf(latest, '2026.12.20', '2026.12.18'), 'none');
  assert.equal(releaseCheckOf(latest, '2026.12.15', '2026.12.18'), 'available');
  assert.equal(releaseCheckOf(latest, '2026.12.15', '2026.12.01'), 'new-shell');
  assert.equal(releaseCheckOf(latest, '2026.12.15', null), 'available');
  assert.equal(releaseCheckOf(latest, '2026.12.21', '2026.12.01'), 'none');
});

test('оболочка: поле shell в манифесте необязательно, кривое — чужой манифест', () => {
  assert.deepEqual(parseReleaseManifest({ ...GOOD_MANIFEST, shell: '2026.12.05' }), { ...GOOD_MANIFEST, shell: '2026.12.05' });
  assert.equal(parseReleaseManifest({ ...GOOD_MANIFEST, shell: 'мусор' }), null);
});

test('содержимое свежее, а программа старше последней изменённой — менять программу', () => {
  const latest = { ...GOOD_MANIFEST, version: '2026.12.20', shell: '2026.12.18' };
  assert.equal(releaseCheckOf(latest, '2026.12.20', '2026.12.17'), 'shell');
  assert.equal(releaseCheckOf(latest, '2026.12.20', '2026.12.18'), 'none');
  assert.equal(releaseCheckOf(latest, '2026.12.20', null), 'none');
  assert.equal(releaseCheckOf(latest, '2026.12.19', '2026.12.17'), 'available');
  assert.equal(releaseCheckOf({ ...latest, shellMin: '2026.12.18' }, '2026.12.19', '2026.12.17'), 'new-shell');
});

test('ход обновления: программа готова к замене; неудача с программой — свой текст', () => {
  const now = new Date('2026-12-23T12:00:00.000Z');
  const ready = { phase: 'ready', startedAt: '2026-12-20T12:00:00.000Z', shell: true };
  assert.deepEqual(parseUpdateRun(ready, now), ready);
  assert.equal(updateFailureText({ phase: 'failed', startedAt: ready.startedAt, shell: true, error: 'нет прав' }), 'Не удалось заменить программу Worklog: нет прав. Осталась прежняя программа, данные на месте.');
});

test('версии: часть не число — ноль, результат всегда число', () => {
  assert.equal(compareVersions('мусор', '0'), 0);
  assert.ok(!Number.isNaN(compareVersions('2026.12.x', '2026.12.10')));
  assert.ok(compareVersions('2026.12.x', '2026.12.10') < 0);
});

test('выпуск: битая версия содержимого — ничего нового, битая версия оболочки — как неизвестная', () => {
  const latest = { ...GOOD_MANIFEST, version: '2026.12.20', shellMin: '2026.12.18' };
  assert.equal(releaseCheckOf(latest, 'мусор', '2026.12.18'), 'none');
  assert.equal(releaseCheckOf(latest, '', null), 'none');
  assert.equal(releaseCheckOf(latest, '2026.12.15', 'мусор'), 'available');
});


test('терминалы по платформам: на маке три прежних, на Windows два своих', () => {
  assert.deepEqual(TERMINALS_BY_PLATFORM.mac, ['warp', 'iterm', 'terminal']);
  assert.deepEqual(TERMINALS_BY_PLATFORM.win, ['windows-terminal', 'powershell']);
  assert.deepEqual([...TERMINALS].sort(), [...TERMINALS_BY_PLATFORM.mac, ...TERMINALS_BY_PLATFORM.win].sort());
});

test('терминал по умолчанию: на маке прежний, на Windows Windows Terminal, если найден, иначе PowerShell', () => {
  assert.equal(terminalFor('mac', undefined, false), 'terminal');
  assert.equal(terminalFor('mac', 'warp', false), 'warp');
  assert.equal(terminalFor('mac', 'powershell', true), 'terminal');
  assert.equal(terminalFor('win', undefined, true), 'windows-terminal');
  assert.equal(terminalFor('win', undefined, false), 'powershell');
  assert.equal(terminalFor('win', 'warp', true), 'windows-terminal');
  assert.equal(terminalFor('win', 'iterm', false), 'powershell');
  assert.equal(terminalFor('win', 'powershell', true), 'powershell');
  assert.equal(terminalFor('win', 'windows-terminal', false), 'windows-terminal');
});

// --- branch candidates ---

import type { BranchOwner } from './model.ts';
import { branchCandidates } from './model.ts';

const owner = (id: string, keys: string[], template: string | null, branch: string | null = null): BranchOwner => ({ id, keys, template, branch });

test('branchCandidates: ветка по шаблону в origin — искать нечего', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1'], 'feature/APP-1')], ['feature/APP-1', 'APP-1']), {});
});

test('branchCandidates: дети кандидата не кандидаты', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1'], 'feature/APP-1')], ['APP-1', 'APP-1-test', 'APP-1_base']), { d: ['APP-1'] });
});

test('branchCandidates: регистр не важен', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1'], 'feature/APP-1')], ['app-1-by']), { d: ['app-1-by'] });
});

test('branchCandidates: остаются ветки с наибольшим числом ключей направления', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1', 'WEB-2'], 'feature/APP-1_WEB-2')], ['WEB-2', 'WEB-2_APP-1']), { d: ['WEB-2_APP-1'] });
});

test('branchCandidates: при ничьей — все, по алфавиту', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1'], 'feature/APP-1')], ['release/APP-1', 'APP-1']), { d: ['APP-1', 'release/APP-1'] });
});

test('branchCandidates: дети пропавшей ветки по шаблону', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1', 'WEB-2'], 'feature/APP-1_WEB-2')], ['feature/APP-1_WEB-2_aliases']), {});
});

test('branchCandidates: чужие ключи', () => {
  const owners = [owner('d1', ['APP-1'], 'feature/APP-1'), owner('d2', ['WEB-2'], 'feature/WEB-2')];
  assert.deepEqual(branchCandidates(owners, ['APP-1_WEB-2']), {});
});

test('branchCandidates: ветка другого направления', () => {
  const owners = [owner('d1', ['APP-1'], 'feature/APP-1'), owner('d2', ['WEB-2'], 'feature/WEB-2', 'APP-1-x')];
  assert.deepEqual(branchCandidates(owners, ['APP-1-x', 'APP-1']), { d1: ['APP-1'] });
});

test('branchCandidates: ветка по шаблону другого направления в origin', () => {
  const owners = [owner('d1', ['APP-1'], 'feature/APP-1'), owner('d2', ['APP-1', 'WEB-2'], 'APP-1')];
  assert.deepEqual(branchCandidates(owners, ['APP-1']), {});
});

test('branchCandidates: одна ветка на два направления с общим ключом не достаётся никому', () => {
  const owners = [owner('d1', ['APP-1'], 'feature/APP-1'), owner('d2', ['APP-1'], 'feature/APP-1_x')];
  assert.deepEqual(branchCandidates(owners, ['APP-1-x']), {});
});

test('branchCandidates: дети чужой ветки и шаблона без учёта регистра', () => {
  const owners = [owner('d1', ['APP-1'], 'feature/APP-1'), owner('d2', ['WEB-2'], 'feature/WEB-2', 'APP-1-fix')];
  assert.deepEqual(branchCandidates(owners, ['APP-1-fix', 'APP-1-fix_aliases', 'feature/app-1_aliases']), {});
});

test('branchCandidates: со своей веткой или без ключей направление не ищется', () => {
  assert.deepEqual(branchCandidates([owner('d', ['APP-1'], 'feature/APP-1', 'mine')], ['APP-1']), {});
  assert.deepEqual(branchCandidates([owner('d', [], null)], ['APP-1']), {});
});

import { agentModelArgs, agentModelProblem } from './model.ts';

test('agentModelArgs: флаги модели и effort своего агента, пустое не передаётся', () => {
  assert.deepEqual(agentModelArgs('claude', { model: 'opus', effort: 'high' }), ['--model', 'opus', '--effort', 'high']);
  assert.deepEqual(agentModelArgs('claude', { effort: 'max' }), ['--effort', 'max']);
  assert.deepEqual(agentModelArgs('codex', { model: 'gpt-6.1-sol', effort: 'xhigh' }), ['-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort=xhigh']);
  assert.deepEqual(agentModelArgs('codex', {}), []);
});

test('agentModelProblem: модели и уровни по агенту, всё остальное — с объяснением', () => {
  assert.equal(agentModelProblem('claude', { model: 'sonnet', effort: 'xhigh' }), null);
  assert.equal(agentModelProblem('claude', { model: 'claude-opus-5-5' }), null);
  assert.equal(agentModelProblem('codex', { model: 'gpt-6.1-sol', effort: 'minimal' }), null);
  assert.match(agentModelProblem('claude', { model: 'gpt-5' }) ?? '', /opus, sonnet, haiku, fable/);
  assert.match(agentModelProblem('claude', { effort: 'minimal' }) ?? '', /low, medium, high, xhigh, max/);
  assert.match(agentModelProblem('codex', { effort: 'max' }) ?? '', /minimal, low, medium, high, xhigh/);
  assert.notEqual(agentModelProblem('codex', { model: 'gpt 5; rm -rf' }), null);
});
