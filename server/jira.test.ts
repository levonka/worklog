import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { JiraAuth, JiraConfig, JiraClient, JiraRequest } from './jira.ts';
import { createJiraClient, JiraError, jiraConfig, jiraUser, parseRemoteLinks, parseSearch, remoteLinksUrl, searchUrl } from './jira.ts';
import { TEST_PROFILE } from '../shared/test-profile.ts';

const FIELD = 'customfield_10001';
const TOKEN = 'secret-token-value';

async function tempConfig(t: TestContext, files: { p12?: boolean; clientCert?: boolean } = {}): Promise<JiraConfig> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-jira-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config: JiraConfig = {
    url: 'https://jr.example.test',
    clientCert: files.clientCert ?? true,
    p12Path: path.join(dir, 'jira.p12'),
    keychainService: 'worklog-test',
    tokenService: 'worklog-test-token',
    caPath: path.join(dir, 'jira-ca.crt'),
    segmentField: FIELD,
    secretsPlatform: 'mac',
  };
  if (files.p12 ?? true) await writeFile(config.p12Path, 'not a real certificate');
  return config;
}

/** a keychain with the given items: the certificate password and the token by default */
function keychain(items: Record<string, string> = { 'worklog-test': 'pass', 'worklog-test-token': TOKEN }) {
  return async (service: string): Promise<string | null> => (Object.hasOwn(items, service) ? items[service] : null);
}

const password = keychain();

function answering(answers: (keys: string[]) => { status: number; body: string; user?: string } | Error): { request: JiraRequest; calls: { url: string; auth: JiraAuth }[] } {
  const calls: { url: string; auth: JiraAuth }[] = [];
  const request: JiraRequest = async (url, auth) => {
    calls.push({ url, auth });
    const keys = /key in \(([^)]*)\)/.exec(new URL(url).searchParams.get('jql') ?? '')?.[1].split(',') ?? [];
    const answer = answers(keys);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { request, calls };
}

function searchBody(keys: readonly string[]): string {
  return JSON.stringify({ issues: keys.map(key => ({ key, fields: { status: { name: 'Open' }, [FIELD]: [{ value: 'EU' }] } })) });
}

async function fetchOf(config: JiraConfig, request: JiraRequest, readPassword = password): Promise<JiraClient> {
  const fetch = await createJiraClient(config, readPassword, request);
  if (typeof fetch === 'string') throw new Error(`not configured: ${fetch}`);
  return fetch;
}

function withCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

test('searchUrl asks for status and Segment of the keys', () => {
  const url = new URL(searchUrl('https://jira.example.com', ['APP-1', 'WEB-2'], FIELD));
  assert.equal(url.origin + url.pathname, 'https://jira.example.com/rest/api/2/search');
  assert.equal(url.searchParams.get('jql'), 'key in (APP-1,WEB-2)');
  assert.equal(url.searchParams.get('fields'), `status,subtasks,${FIELD}`);
  assert.equal(url.searchParams.get('maxResults'), '2');
  assert.equal(url.searchParams.get('validateQuery'), 'warn');
});

test('searchUrl asks only status without a segment field', () => {
  assert.equal(new URL(searchUrl('https://jira.example.com', ['APP-1'], undefined)).searchParams.get('fields'), 'status,subtasks');
});

test('parseSearch gives no segments without a segment field', () => {
  const body = { issues: [{ key: 'APP-1', fields: { status: { name: 'Open' }, [FIELD]: [{ value: 'EU' }] } }] };
  assert.deepEqual(parseSearch(body, undefined), [{ key: 'APP-1', status: 'Open', segments: [], subtasks: [] }]);
});

test('jiraConfig takes url and segment field from the profile', () => {
  const files = { p12Path: '/p.p12', caPath: '/ca.crt', keychainService: 'worklog-jira-p12', tokenService: 'worklog-jira-token' };
  assert.ok(TEST_PROFILE.jira);
  assert.deepEqual(jiraConfig(TEST_PROFILE.jira, files, 'mac'), { ...files, url: 'https://jira.example.com', clientCert: true, segmentField: 'customfield_10001', secretsPlatform: 'mac' });
  assert.deepEqual(jiraConfig({ url: 'https://jira.example.com', clientCert: false, stages: {} }, files, 'win'), { ...files, url: 'https://jira.example.com', clientCert: false, secretsPlatform: 'win' });
});

test('parseSearch reads status and Segment values', () => {
  const body = {
    issues: [
      { key: 'APP-7301', fields: { status: { name: 'In CodeReview' }, [FIELD]: [{ value: 'EU' }, { value: 'ZZ' }] } },
      { key: 'WEB-1', fields: { status: { name: 'Open' }, [FIELD]: null } },
      { key: 'WEB-2', fields: { [FIELD]: [] } },
    ],
  };
  assert.deepEqual(parseSearch(body, FIELD), [
    { key: 'APP-7301', status: 'In CodeReview', segments: ['EU', 'ZZ'], subtasks: [] },
    { key: 'WEB-1', status: 'Open', segments: [], subtasks: [] },
  ]);
  assert.throws(() => parseSearch('nope', FIELD), JiraError);
  assert.throws(() => parseSearch({ total: 0 }, FIELD), { message: 'непонятный ответ' });
});

test('createJiraClient explains what is missing', async t => {
  const noP12 = String(await createJiraClient(await tempConfig(t, { p12: false }), password));
  const noToken = String(await createJiraClient(await tempConfig(t), keychain({ 'worklog-test': 'pass' })));
  const noPassword = String(await createJiraClient(await tempConfig(t), keychain({ 'worklog-test-token': TOKEN })));
  assert.match(noP12, /сертификат/);
  assert.equal(noToken, 'нет токена в связке ключей (worklog-test-token)');
  assert.match(noPassword, /пароля/);
  for (const text of [noP12, noToken, noPassword]) assert.equal(text.includes(TOKEN), false);
});

test('createJiraClient на Windows называет Диспетчер учётных данных', async t => {
  const noToken = String(await createJiraClient({ ...(await tempConfig(t)), secretsPlatform: 'win' }, keychain({ 'worklog-test': 'pass' })));
  const noPassword = String(await createJiraClient({ ...(await tempConfig(t)), secretsPlatform: 'win' }, keychain({ 'worklog-test-token': TOKEN })));
  assert.equal(noToken, 'нет токена в Диспетчере учётных данных Windows (worklog-test-token)');
  assert.equal(noPassword, 'нет пароля от сертификата в Диспетчере учётных данных Windows (worklog-test)');
});

test('createJiraClient needs no certificate when the profile says so', async t => {
  const config = await tempConfig(t, { p12: false, clientCert: false });
  const { request, calls } = answering(keys => ({ status: 200, body: searchBody(keys) }));
  await (await fetchOf(config, request, keychain({ 'worklog-test-token': TOKEN }))).search(['APP-1']);

  assert.equal(calls[0].auth.token, TOKEN);
  assert.equal(calls[0].auth.pfx, undefined);
  assert.equal(calls[0].auth.passphrase, undefined);
});

test('createJiraClient takes the token from the keychain and sends the certificate', async t => {
  const config = await tempConfig(t);
  const { request, calls } = answering(keys => ({ status: 200, body: searchBody(keys) }));
  const issues = await (await fetchOf(config, request)).search(['APP-1']);

  assert.deepEqual(issues, [{ key: 'APP-1', status: 'Open', segments: ['EU'], subtasks: [] }]);
  assert.equal(calls[0].auth.token, TOKEN);
  assert.equal(calls[0].auth.passphrase, 'pass');
  assert.equal(calls[0].auth.pfx?.toString(), 'not a real certificate');
  assert.equal(calls[0].auth.ca, undefined);
});

test('createJiraClient adds the CA file to the default ones when it exists', async t => {
  const config = await tempConfig(t);
  await writeFile(config.caPath, 'CA TEXT');
  const { request, calls } = answering(keys => ({ status: 200, body: searchBody(keys) }));
  await (await fetchOf(config, request)).search(['APP-1']);

  assert.equal(calls[0].auth.ca?.at(-1), 'CA TEXT');
  assert.ok((calls[0].auth.ca?.length ?? 0) > 1);
});

test('createJiraClient maps HTTP answers to user messages', async t => {
  const config = await tempConfig(t);
  const cases: [{ status: number; body: string } | Error, string][] = [
    [{ status: 401, body: '' }, 'истёк или неверный токен'],
    [{ status: 403, body: '' }, 'истёк или неверный токен'],
    [{ status: 400, body: '<title>400 No required SSL certificate was sent</title>' }, 'не принят сертификат'],
    [{ status: 500, body: '' }, 'ответила 500'],
    [{ status: 200, body: '<html>' }, 'непонятный ответ'],
    [withCode('getaddrinfo', 'ENOTFOUND'), 'нет связи'],
    [withCode('refused', 'ECONNREFUSED'), 'нет связи'],
    [withCode('timeout', 'ETIMEDOUT'), 'нет связи'],
    [withCode('self signed', 'SELF_SIGNED_CERT_IN_CHAIN'), 'не доверяю сертификату сервера (SELF_SIGNED_CERT_IN_CHAIN)'],
  ];
  for (const [answer, message] of cases) {
    const fetch = await fetchOf(config, answering(() => answer).request);
    await assert.rejects(fetch.search(['APP-1']), (error: unknown) => error instanceof JiraError && error.message === message && !error.message.includes(TOKEN), message);
  }
});

test('an anonymous answer means the token was not accepted', async t => {
  // with a wrong or expired token Jira answers 200 with no issues, as to a guest
  const config = await tempConfig(t);
  const fetch = await fetchOf(config, answering(() => ({ status: 200, body: searchBody([]), user: 'anonymous' })).request);
  await assert.rejects(fetch.search(['APP-1']), { message: 'истёк или неверный токен' });

  const known = await fetchOf(config, answering(keys => ({ status: 200, body: searchBody(keys), user: 'jdoe' })).request);
  assert.equal((await known.search(['APP-1'])).length, 1);
});

test('createJiraClient asks in batches of 50 and joins the answers', async t => {
  const config = await tempConfig(t);
  const { request, calls } = answering(keys => ({ status: 200, body: searchBody(keys) }));
  const keys = Array.from({ length: 120 }, (_, i) => `APP-${i + 1}`);
  const issues = await (await fetchOf(config, request)).search(keys);

  assert.equal(calls.length, 3);
  assert.deepEqual(
    issues.map(issue => issue.key),
    keys,
  );
});

test('jiraUser returns the login from myself', async t => {
  const config = await tempConfig(t);
  const { request, calls } = answering(() => ({ status: 200, body: '{"name":"jdoe","displayName":"J. Doe"}' }));
  assert.equal(await jiraUser(config, password, request), 'jdoe');
  assert.equal(calls[0].url, 'https://jr.example.test/rest/api/2/myself');
  assert.equal(calls[0].auth.token, TOKEN);
});

test('jiraUser tells token, certificate and network failures apart', async t => {
  const config = await tempConfig(t);
  const kindOf = async (answer: { status: number; body: string; user?: string } | Error, readPassword = password) => {
    try {
      await jiraUser(config, readPassword, answering(() => answer).request);
      return 'ok';
    } catch (error) {
      assert.ok(error instanceof JiraError);
      return error.kind;
    }
  };
  assert.equal(await kindOf({ status: 401, body: '' }), 'token');
  assert.equal(await kindOf({ status: 200, body: '{"name":"anonymous"}', user: 'anonymous' }), 'token');
  assert.equal(await kindOf({ status: 400, body: 'No required SSL certificate was sent' }), 'cert');
  assert.equal(await kindOf(withCode('timeout', 'ETIMEDOUT')), 'network');
  assert.equal(await kindOf(withCode('self signed', 'SELF_SIGNED_CERT_IN_CHAIN')), 'server-cert');
  assert.equal(await kindOf({ status: 200, body: '{}' }, keychain({ 'worklog-test': 'pass' })), 'token');
  assert.equal(await kindOf({ status: 200, body: '{}' }, keychain({ 'worklog-test-token': TOKEN })), 'cert');
});

test('remoteLinksUrl ведёт на ссылки тикета', () => {
  assert.equal(remoteLinksUrl('https://jr.example.test/', 'APP-1'), 'https://jr.example.test/rest/api/2/issue/APP-1/remotelink');
});

test('parseRemoteLinks берёт только MR и снимает префикс заголовка', () => {
  const links = [
    { object: { url: 'https://git.example.com/team/app/-/commit/abc', title: 'Commit - APP-1 правка' } },
    { object: { url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'Merge request - APP-1 Поиск' } },
    { object: { url: 'https://git.example.com/team/api/-/merge_requests/7', title: 'Бэк для поиска' } },
    { object: { title: 'Без адреса' } },
    'мусор',
  ];
  assert.deepEqual(parseRemoteLinks(links), [
    { url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'APP-1 Поиск' },
    { url: 'https://git.example.com/team/api/-/merge_requests/7', title: 'Бэк для поиска' },
  ]);
  assert.deepEqual(parseRemoteLinks([{ object: { url: 'https://git.example.com/team/app/-/merge_requests/3' } }]), [{ url: 'https://git.example.com/team/app/-/merge_requests/3', title: '' }]);
  assert.throws(() => parseRemoteLinks({ issues: [] }), { message: 'непонятный ответ' });
});

test('mergeRequests спрашивает ссылки тикета; нет тикета - пусто, чужой токен - ошибка токена', async t => {
  const config = await tempConfig(t);
  const body = JSON.stringify([{ object: { url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'Merge request - APP-1 Поиск' } }]);
  const { request, calls } = answering(() => ({ status: 200, body }));
  assert.deepEqual(await (await fetchOf(config, request)).mergeRequests('APP-1'), [{ url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'APP-1 Поиск' }]);
  assert.equal(calls[0].url, 'https://jr.example.test/rest/api/2/issue/APP-1/remotelink');

  assert.deepEqual(await (await fetchOf(config, answering(() => ({ status: 404, body: '' })).request)).mergeRequests('APP-1'), []);
  await assert.rejects((await fetchOf(config, answering(() => ({ status: 401, body: '' })).request)).mergeRequests('APP-1'), (error: unknown) => error instanceof JiraError && error.kind === 'token');
  await assert.rejects((await fetchOf(config, answering(() => withCode('refused', 'ECONNREFUSED')).request)).mergeRequests('APP-1'), { message: 'нет связи' });
});

test('mergeRequests: 404 гостю - ошибка токена, а не пустой список', async t => {
  const config = await tempConfig(t);
  const client = await fetchOf(config, answering(() => ({ status: 404, body: '', user: 'anonymous' })).request);
  await assert.rejects(client.mergeRequests('APP-1'), { message: 'истёк или неверный токен' });
});

test('mergeRequests отбрасывает MR, чей заголовок называет только другие задачи', async t => {
  const config = await tempConfig(t);
  const body = JSON.stringify([
    { object: { url: 'https://git.example.com/team/app/-/merge_requests/12', title: 'Merge request - APP-1 Поиск' } },
    { object: { url: 'https://git.example.com/team/app/-/merge_requests/13', title: 'Merge request - APP-7 Экран успеха' } },
    { object: { url: 'https://git.example.com/team/api/-/merge_requests/14', title: 'Merge request - Поиск на бэке' } },
  ]);
  const client = await fetchOf(config, answering(() => ({ status: 200, body })).request);
  assert.deepEqual(
    (await client.mergeRequests('APP-1')).map(mr => mr.url.split('/').at(-1)),
    ['12', '14'],
  );
});

test('parseSearch читает подзадачи: решённая - статус в категории done', () => {
  const subtask = (key: unknown, status: unknown, category: string, type = 'Bug', summary: unknown = `Название ${String(key)}`) => ({
    key,
    fields: { summary, issuetype: { name: type }, status: status === undefined ? undefined : { name: status, statusCategory: { key: category } } },
  });
  const body = {
    issues: [
      {
        key: 'APP-1',
        fields: {
          status: { name: 'Open' },
          subtasks: [subtask('APP-2', 'In Progress', 'indeterminate'), subtask('APP-3', 'Closed', 'done', 'Build', null), subtask(undefined, 'Open', 'new'), subtask('APP-4', undefined, 'new'), 'мусор'],
        },
      },
    ],
  };
  assert.deepEqual(parseSearch(body, undefined)[0].subtasks, [
    { key: 'APP-2', summary: 'Название APP-2', type: 'Bug', status: 'In Progress', done: false },
    { key: 'APP-3', summary: '', type: 'Build', status: 'Closed', done: true },
  ]);
});

test('mergeRequests: тикет закрыт для этого доступа (403 не гостю) - пусто, отметка ставится', async t => {
  const config = await tempConfig(t);
  const client = await fetchOf(config, answering(() => ({ status: 403, body: '', user: 'jdoe' })).request);
  assert.deepEqual(await client.mergeRequests('APP-1'), []);
  const guest = await fetchOf(config, answering(() => ({ status: 403, body: '', user: 'anonymous' })).request);
  await assert.rejects(guest.mergeRequests('APP-1'), { message: 'истёк или неверный токен' });
});
