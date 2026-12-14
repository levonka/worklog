import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BuildJob } from '../shared/model.ts';
import type { JenkinsAnswer, JenkinsRequest } from './jenkins.ts';
import { createJenkins, jenkinsLogin, jenkinsService } from './jenkins.ts';

const JOB: BuildJob = { platform: 'App', segment: 'EU', url: 'https://ci.example.com/job/App/job/feature%252FAPP-1' };
const OTHER: BuildJob = { platform: 'App', segment: 'US', url: 'https://ci-us.example.com/job/App/job/feature%252FAPP-1/' };
const SECRETS: Record<string, string> = { [jenkinsService('ci.example.com')]: 'dev:abc123' };

interface Call {
  url: string;
  method: string;
  auth: string;
}

function fake(answer: (url: string, method: string) => JenkinsAnswer | Error): { request: JenkinsRequest; calls: Call[] } {
  const calls: Call[] = [];
  const request: JenkinsRequest = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.auth });
    const result = answer(url, init.method);
    if (result instanceof Error) throw result;
    return result;
  };
  return { request, calls };
}

function jenkins(request: JenkinsRequest, secrets: Record<string, string> = SECRETS) {
  return createJenkins({ readPassword: async service => secrets[service] ?? null, tls: async () => ({}), request });
}

const json = (body: unknown, status = 200): JenkinsAnswer => ({ status, body: JSON.stringify(body) });

test('jenkinsLogin: логин из «логин:токен», иначе null', () => {
  assert.equal(jenkinsLogin('dev:abc'), 'dev');
  assert.equal(jenkinsLogin('abc'), null);
  assert.equal(jenkinsLogin(':abc'), null);
  assert.equal(jenkinsLogin('dev:'), null);
  assert.equal(jenkinsLogin(null), null);
});

test('states: последняя сборка ячейки, токен только своему хосту', async () => {
  const { request, calls } = fake(() => json({ inQueue: false, lastBuild: { number: 7, result: 'SUCCESS', building: false, url: 'https://ci.example.com/7/' } }));
  const cells = await jenkins(request).states([JOB, OTHER]);
  assert.deepEqual(cells, [
    { platform: 'App', segment: 'EU', state: 'success', number: 7, url: 'https://ci.example.com/7/' },
    { platform: 'App', segment: 'US', state: 'off', detail: 'нет токена для ci-us.example.com: страница «Интеграции»' },
  ]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/ci\.example\.com\/job\/App\/job\/feature%252FAPP-1\/api\/json\?tree=/);
  assert.equal(calls[0].auth, 'dev:abc123');
});

test('states: нет задачи, чужой токен, нет связи, непонятный ответ', async () => {
  const answers: (JenkinsAnswer | Error)[] = [{ status: 404, body: '' }, { status: 401, body: '' }, Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), { status: 200, body: 'not json' }];
  for (const [answer, state, detail] of [
    [answers[0], 'missing', /просканирует/],
    [answers[1], 'error', /не принял токен/],
    [answers[2], 'error', /нет связи с ci\.example\.com/],
    [answers[3], 'error', /непонятно/],
  ] as const) {
    const [cell] = await jenkins(fake(() => answer).request).states([JOB]);
    assert.equal(cell.state, state);
    assert.match(cell.detail ?? '', detail);
  }
});

test('states: секрет не прочитан — ячейка с причиной, следующий запрос читает заново', async () => {
  const { request } = fake(() => json({ inQueue: false, lastBuild: { number: 7, result: 'SUCCESS', building: false, url: 'u' } }));
  let reads = 0;
  let tlsReads = 0;
  const flaky = createJenkins({
    readPassword: async service => {
      if (++reads === 1) throw new Error('Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)');
      return SECRETS[service] ?? null;
    },
    tls: async () => {
      if (++tlsReads === 1) throw new Error('сертификат не прочитан');
      return {};
    },
    request,
  });
  assert.deepEqual(await flaky.states([JOB]), [{ platform: 'App', segment: 'EU', state: 'error', detail: 'Не найдена программа секретов Worklog (WORKLOG_SECRETS_BIN)' }]);
  assert.deepEqual(await flaky.states([JOB]), [{ platform: 'App', segment: 'EU', state: 'error', detail: 'сертификат не прочитан' }]);
  assert.equal((await flaky.states([JOB]))[0].state, 'success');
});

test('states: токен без логина не считается токеном', async () => {
  const { request, calls } = fake(() => json({}));
  const [cell] = await jenkins(request, { [jenkinsService('ci.example.com')]: 'abc123' }).states([JOB]);
  assert.equal(cell.state, 'off');
  assert.equal(calls.length, 0);
});

test('start: задача с параметрами — buildWithParameters со значениями по умолчанию', async () => {
  const { request, calls } = fake((_url, method) =>
    method === 'GET' ? json({ inQueue: false, lastBuild: { number: 7, result: 'FAILURE', building: false, url: 'u' }, property: [{}, { parameterDefinitions: [{ name: 'X' }] }] }) : { status: 201, body: '' },
  );
  const [cell] = await jenkins(request).start([JOB]);
  assert.deepEqual(cell, { platform: 'App', segment: 'EU', state: 'queued', number: 7, url: 'u' });
  assert.deepEqual(
    calls.map(call => [call.method, call.url.split('?')[0]]),
    [
      ['GET', 'https://ci.example.com/job/App/job/feature%252FAPP-1/api/json'],
      ['POST', 'https://ci.example.com/job/App/job/feature%252FAPP-1/buildWithParameters'],
    ],
  );
});

test('start: задача без параметров — build; уже в очереди — второй раз не ставится', async () => {
  const plain = fake((_url, method) => (method === 'GET' ? json({ inQueue: false, lastBuild: null, property: [] }) : { status: 201, body: '' }));
  await jenkins(plain.request).start([JOB]);
  assert.equal(plain.calls[1].url, 'https://ci.example.com/job/App/job/feature%252FAPP-1/build');
  const queued = fake(() => json({ inQueue: true, lastBuild: null }));
  const [cell] = await jenkins(queued.request).start([JOB]);
  assert.equal(cell.state, 'queued');
  assert.deepEqual(
    queued.calls.map(call => call.method),
    ['GET'],
  );
});

test('start: отказ Jenkins и ячейка без токена', async () => {
  const refused = fake((_url, method) => (method === 'GET' ? json({ inQueue: false, lastBuild: null }) : { status: 403, body: '' }));
  const [cell] = await jenkins(refused.request).start([JOB]);
  assert.equal(cell.state, 'error');
  assert.match(cell.detail ?? '', /^не запустилась: ci\.example\.com не принял токен/);
  const [off] = await jenkins(refused.request).start([OTHER]);
  assert.equal(off.state, 'off');
});

test('whoAmI: логин, гость или нет токена', async () => {
  assert.equal(await jenkins(fake(() => json({ name: 'dev' })).request).whoAmI('ci.example.com'), 'dev');
  await assert.rejects(jenkins(fake(() => json({ name: 'anonymous' })).request).whoAmI('ci.example.com'), /не принял токен/);
  await assert.rejects(jenkins(fake(() => json({})).request).whoAmI('ci-us.example.com'), /нет токена/);
});
