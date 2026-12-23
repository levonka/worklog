import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { AgentRun, IntegrationsView, WorklogState } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { IntegrationsStore } from './integrations-store';

const GET = { method: 'GET', url: '/api/integrations' };
const STATE = { method: 'GET', url: '/api/state' };
const STARTED = '2026-12-02T09:00:00.000Z';

const JIRA: NonNullable<IntegrationsView['jira']> = { state: 'none', detail: 'не подключена', steps: { cert: 'todo', password: 'todo', token: 'todo' }, tokenPageUrl: 'https://jira.example.com/secure/ViewProfile.jspa' };

const VIEW: IntegrationsView = {
  profile: { state: 'on', detail: 'Jira, проектов: 2' },
  jira: JIRA,
  transcribe: { state: 'none', detail: 'расшифровка не подключена' },
  secondAgent: { agent: 'codex', state: 'none', detail: 'Codex найден: /opt/codex' },
  terminal: { value: 'terminal', installed: ['warp', 'terminal'] },
  editor: { value: null, installed: ['vscode'] },
  talk: { state: 'none', detail: 'нет адреса пространства и ключа', url: null },
  chat: { state: 'none', detail: 'нет адреса, нет user id, нет токена', url: null, userId: null },
  jenkins: [],
  platform: 'mac',
  models: [],
  branch: null,
};

function worklog(runs: AgentRun[]): WorklogState {
  return { directions: [], todos: [], repeats: [], linkGroups: [], colleagues: [], calls: [], agreements: [], notes: [], runs };
}

function run(finishedAt?: string): AgentRun {
  return { id: 'r1', template: 'integration', integration: 'transcribe-connect', branch: 'dev', title: 'Интеграция · подключи расшифровку созвонов в worklog', startedAt: STARTED, ...(finishedAt === undefined ? {} : { finishedAt }) };
}

function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve));
}

describe('IntegrationsStore', () => {
  let store: IntegrationsStore;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    store = TestBed.inject(IntegrationsStore);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  async function load(): Promise<void> {
    const loading = store.load();
    http.expectOne(GET).flush(VIEW);
    await loading;
  }

  it('loads the view; a server without the page answers «Интеграции недоступны»', async () => {
    await load();
    expect(store.view()).toEqual(VIEW);
    const again = store.load();
    http.expectOne(GET).flush({ error: 'Интеграции недоступны' }, { status: 503, statusText: 'Unavailable' });
    await again;
    expect(store.failure()).toBe('Интеграции недоступны');
  });

  it('waits for the restart after a setting and drops the wait on the next answer', async () => {
    await load();
    const setting = store.set('editor', 'none');
    const request = http.expectOne({ method: 'PUT', url: '/api/integrations/editor' });
    expect(request.request.body).toEqual({ value: 'none' });
    request.flush({ restarting: true }, { status: 202, statusText: 'Accepted' });
    await setting;
    expect(store.restarting()).toBe(true);
    const down = store.load();
    http.expectOne(GET).error(new ProgressEvent('error'));
    await down;
    expect([store.restarting(), store.failure()]).toEqual([true, null]);
    store.reloadIfWatched();
    http.expectOne(GET).flush(VIEW);
    await settle();
    expect(store.restarting()).toBe(false);
  });

  it('keeps a refused secret out of its message and takes the answer of a saved one', async () => {
    await load();
    const refused = store.saveSecret('token', 'tok-123');
    http.expectOne({ method: 'PUT', url: '/api/integrations/jira/secret' }).flush({ error: 'Связка ключей не приняла значение (worklog-jira-token)' }, { status: 500, statusText: 'Error' });
    expect(await refused).toBe(false);
    expect(store.failure()).toBe('Связка ключей не приняла значение (worklog-jira-token)');
    const saved = store.saveSecret('token', 'tok-123');
    const request = http.expectOne({ method: 'PUT', url: '/api/integrations/jira/secret' });
    expect(request.request.body).toEqual({ kind: 'token', value: 'tok-123' });
    const jira: typeof JIRA = { ...JIRA, steps: { cert: 'todo', password: 'todo', token: 'done' } };
    request.flush(jira);
    expect(await saved).toBe(true);
    expect(store.view()?.jira).toEqual(jira);
    expect(store.failure()).toBeNull();
  });

  it('Rocket.Chat: пустой токен не уходит на сервер, ответ заменяет строку, отказ даёт сообщение', async () => {
    await load();
    const refused = store.saveChat('https://chat.example.com', 'abc123', '');
    const first = http.expectOne({ method: 'PUT', url: '/api/integrations/chat' });
    expect(first.request.body).toEqual({ url: 'https://chat.example.com', userId: 'abc123' });
    first.flush({ error: 'Нужен персональный токен' }, { status: 400, statusText: 'Bad Request' });
    expect(await refused).toBe(false);
    expect(store.failure()).toBe('Нужен персональный токен');
    const saved = store.saveChat('https://chat.example.com', 'abc123', 'chat-token');
    const request = http.expectOne({ method: 'PUT', url: '/api/integrations/chat' });
    expect(request.request.body).toEqual({ url: 'https://chat.example.com', userId: 'abc123', token: 'chat-token' });
    const chat: IntegrationsView['chat'] = { state: 'on', detail: 'токен в связке ключей', url: 'https://chat.example.com', userId: 'abc123' };
    request.flush(chat);
    expect(await saved).toBe(true);
    expect(store.view()?.chat).toEqual(chat);
  });

  it('профиль: текст файла уходит на сервер, итог переживает перезапуск, отказ его сбрасывает', async () => {
    await load();
    const uploading = store.uploadProfile(new File(['{"version":1}'], 'profile.json'));
    await settle();
    const request = http.expectOne({ method: 'PUT', url: '/api/profile' });
    expect(request.request.body).toEqual({ text: '{"version":1}' });
    request.flush({ added: 7, present: 3, skipped: [] }, { status: 202, statusText: 'Accepted' });
    expect(await uploading).toBe(true);
    expect(store.restarting()).toBe(true);
    await load();
    expect(store.restarting()).toBe(false);
    expect(store.profileUpload()).toEqual({ added: 7, present: 3, skipped: [] });

    const refused = store.uploadProfile(new File(['{'], 'other.json'));
    await settle();
    http.expectOne({ method: 'PUT', url: '/api/profile' }).flush({ error: 'Профиль из файла: не JSON' }, { status: 400, statusText: 'Bad Request' });
    expect(await refused).toBe(false);
    expect(store.failure()).toBe('Профиль из файла: не JSON');
    expect(store.restarting()).toBe(false);
    expect(store.profileUpload()).toBeNull();
  });

  it('профиль: слишком большой файл не читается и не уходит на сервер', async () => {
    await load();
    expect(await store.uploadProfile(new File([new Uint8Array(200 * 1024)], 'photo.png'))).toBe(false);
    expect(store.failure()).toBe('Это не профиль компании: файл слишком большой');
  });

  it('sends the certificate in base64', async () => {
    await load();
    const saving = store.saveCert(new File(['cert'], 'jira.p12'));
    await settle();
    const request = http.expectOne({ method: 'PUT', url: '/api/integrations/jira/cert' });
    expect(request.request.body).toEqual({ p12: 'Y2VydA==' });
    request.flush(VIEW.jira);
    expect(await saving).toBe(true);
  });

  it('a second press before the answer starts no second agent', async () => {
    await load();
    const first = store.start('jira-repack');
    const second = store.start('jira-repack');
    expect(store.running().has('jira-repack')).toBe(true);
    http.expectOne({ method: 'POST', url: '/api/agent/runs' }).flush({ ...run(), integration: 'jira-repack' });
    await settle();
    http.expectOne(STATE).flush(worklog([]));
    await Promise.all([first, second]);
    expect(store.running().has('jira-repack')).toBe(false);
  });

  it('a secret saved while Jira is on waits for the restart the server does', async () => {
    const loading = store.load();
    http.expectOne(GET).flush({ ...VIEW, jira: { ...JIRA, state: 'on', steps: { cert: 'done', password: 'done', token: 'done' } } });
    await loading;
    const saving = store.saveSecret('token', 'tok-123');
    http.expectOne({ method: 'PUT', url: '/api/integrations/jira/secret' }).flush({ ...JIRA, state: 'on' });
    await saving;
    expect(store.restarting()).toBe(true);
  });

  it('a token is saved without the spaces copying added; a password as typed', async () => {
    await load();
    const token = store.saveSecret('token', '  tok-123\t');
    const request = http.expectOne({ method: 'PUT', url: '/api/integrations/jira/secret' });
    expect(request.request.body).toEqual({ kind: 'token', value: 'tok-123' });
    request.flush(JIRA);
    await token;
    const password = store.saveSecret('cert-password', ' pass ');
    const second = http.expectOne({ method: 'PUT', url: '/api/integrations/jira/secret' });
    expect(second.request.body).toEqual({ kind: 'cert-password', value: ' pass ' });
    second.flush(JIRA);
    await password;
  });

  it('a refused setting answers false', async () => {
    await load();
    const setting = store.set('editor', 'vscode');
    http.expectOne({ method: 'PUT', url: '/api/integrations/editor' }).flush({ error: 'Идёт обновление Worklog' }, { status: 409, statusText: 'Conflict' });
    expect(await setting).toBe(false);
    expect(store.restarting()).toBe(false);
  });

  it('failures: причина последнего законченного запуска задачи', async () => {
    const worklogStore = TestBed.inject(WorklogStore);
    const refreshing = worklogStore.refresh();
    const failed: AgentRun = { ...run(new Date().toISOString()), integration: 'jira-repack', failure: 'нет OpenSSL 3' };
    http.expectOne(STATE).flush(worklog([failed]));
    await refreshing;
    expect(store.failures().get('jira-repack')).toBe('нет OpenSSL 3');
  });

  it('reset сбрасывает только идущие запуски названных задач', async () => {
    const worklogStore = TestBed.inject(WorklogStore);
    const refreshing = worklogStore.refresh();
    const runs: AgentRun[] = [
      { ...run(), id: 'a', integration: 'transcribe-connect' },
      { ...run(), id: 'b', integration: 'transcribe-fix' },
      { ...run(), id: 'c', integration: 'jira-fix' },
      { ...run('2026-12-02T09:10:00.000Z'), id: 'd', integration: 'transcribe-remove' },
    ];
    http.expectOne(STATE).flush(worklog(runs));
    await refreshing;
    const resetting = store.reset(['transcribe-connect', 'transcribe-fix', 'transcribe-remove']);
    const finishes = http.match(request => request.method === 'POST' && request.url.endsWith('/finish'));
    expect(finishes.map(request => [request.request.url, request.request.body])).toEqual([
      ['/api/agent/runs/a/finish', { reset: true }],
      ['/api/agent/runs/b/finish', { reset: true }],
    ]);
    finishes.forEach(request => request.flush(runs[0]));
    await settle();
    http.match(STATE).forEach(request => request.flush(worklog(runs)));
    await resetting;
  });

  it('starts the agent once per task and reads the view again when its run ends', async () => {
    await load();
    const starting = store.start('transcribe-connect');
    const request = http.expectOne({ method: 'POST', url: '/api/agent/runs' });
    expect(request.request.body).toMatchObject({ template: 'integration', integration: 'transcribe-connect', include: [], extra: '' });
    request.flush(run());
    await settle();
    http.expectOne(STATE).flush(worklog([run()]));
    await starting;
    TestBed.tick();
    expect(store.running().has('transcribe-connect')).toBe(true);
    await store.start('transcribe-connect');
    const worklogStore = TestBed.inject(WorklogStore);
    const refreshing = worklogStore.refresh();
    http.expectOne(STATE).flush(worklog([run('2026-12-02T09:10:00.000Z')]));
    await refreshing;
    TestBed.tick();
    http.expectOne(GET).flush(VIEW);
    await settle();
  });
});
