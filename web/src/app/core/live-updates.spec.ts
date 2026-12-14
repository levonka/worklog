import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { BotView } from '@worklog/model';
import { BOT_DEFAULTS, EMPTY_STATE } from '@worklog/model';
import { LiveUpdates } from './live-updates';

const STATE_REQUEST = { method: 'GET', url: '/api/state' };
const JIRA_REQUEST = { method: 'GET', url: '/api/jira' };
const PROFILE_REQUEST = { method: 'GET', url: '/api/profile' };
const CHAT_APP_REQUEST = { method: 'GET', url: '/api/chat-app' };
const JIRA_OK = { state: 'ok', message: null, checkedAt: null, polling: false };
const UPDATE_REQUEST = { method: 'GET', url: '/api/update' };
const CHAT_DIRECTS_REQUEST = { method: 'GET', url: '/api/chat/directs' };
const BOT_REQUEST = { method: 'GET', url: '/api/bot' };
const BOT_OFF: BotView = {
  settings: { on: false, people: [], trigger: BOT_DEFAULTS.trigger, model: BOT_DEFAULTS.model, effort: null, limit: BOT_DEFAULTS.limit, prefix: BOT_DEFAULTS.prefix },
  state: { status: 'off', error: null, queue: 0, busy: false },
  entries: [],
  style: '',
  ready: { chat: false, claude: true, code: false },
};
const CHAT_DIRECTS_OFF = { origin: null, directs: [], checkedAt: null, error: null };
const BRANCHES_REQUEST = { method: 'GET', url: '/api/branches' };
const BRANCHES_OFF = { enabled: false, current: null, directions: {}, candidates: {} };
const UPDATE_NONE = { check: 'none', version: null, run: null };

class FakeEventSource extends EventTarget {
  static readonly created: FakeEventSource[] = [];
  static readonly CLOSED = 2;
  readonly url: string;
  readyState = 0;
  closed = false;

  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.created.push(this);
  }

  emit(type: 'open' | 'error' | 'change'): void {
    this.dispatchEvent(new Event(type));
  }

  close(): void {
    this.closed = true;
  }
}

describe('LiveUpdates', () => {
  let live: LiveUpdates;
  let http: HttpTestingController;

  beforeEach(() => {
    FakeEventSource.created.length = 0;
    vi.stubGlobal('EventSource', FakeEventSource);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    live = TestBed.inject(LiveUpdates);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('reports a dropped stream and reloads the state once it reconnects', () => {
    live.start();
    const [source] = FakeEventSource.created;
    expect(source.url).toBe('/api/live');
    expect(live.connected()).toBe(true);

    source.emit('error');
    expect(live.connected()).toBe(false);
    expect(http.match(STATE_REQUEST)).toEqual([]);

    source.emit('open');
    expect(live.connected()).toBe(true);
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    http.expectOne(JIRA_REQUEST).flush(JIRA_OK);
    http.expectOne(BRANCHES_REQUEST).flush(BRANCHES_OFF);
    http.expectOne(UPDATE_REQUEST).flush(UPDATE_NONE);
    http.expectOne(CHAT_DIRECTS_REQUEST).flush(CHAT_DIRECTS_OFF);
    http.expectOne(BOT_REQUEST).flush(BOT_OFF);
    http.expectOne(PROFILE_REQUEST).flush({ profile: null });
    http.expectOne(CHAT_APP_REQUEST).flush({ origin: null, app: false });
  });

  it('a reconnect reloads the profile and the chat app, a change does not', () => {
    live.start();
    const [source] = FakeEventSource.created;
    source.emit('change');
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    http.expectOne(JIRA_REQUEST).flush(JIRA_OK);
    http.expectOne(BRANCHES_REQUEST).flush(BRANCHES_OFF);
    http.expectOne(UPDATE_REQUEST).flush(UPDATE_NONE);
    http.expectOne(CHAT_DIRECTS_REQUEST).flush(CHAT_DIRECTS_OFF);
    http.expectOne(BOT_REQUEST).flush(BOT_OFF);
    expect(http.match(PROFILE_REQUEST)).toEqual([]);
    expect(http.match(CHAT_APP_REQUEST)).toEqual([]);

    source.emit('open');
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    http.expectOne(JIRA_REQUEST).flush(JIRA_OK);
    http.expectOne(BRANCHES_REQUEST).flush(BRANCHES_OFF);
    http.expectOne(UPDATE_REQUEST).flush(UPDATE_NONE);
    http.expectOne(CHAT_DIRECTS_REQUEST).flush(CHAT_DIRECTS_OFF);
    http.expectOne(BOT_REQUEST).flush(BOT_OFF);
    http.expectOne(PROFILE_REQUEST).flush({ profile: null });
    http.expectOne(CHAT_APP_REQUEST).flush({ origin: null, app: false });
  });

  it('a change reloads the state, the Jira health, the branches and the update status', () => {
    live.start();
    FakeEventSource.created[0].emit('change');
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    http.expectOne(JIRA_REQUEST).flush(JIRA_OK);
    http.expectOne(BRANCHES_REQUEST).flush(BRANCHES_OFF);
    http.expectOne(UPDATE_REQUEST).flush(UPDATE_NONE);
    http.expectOne(CHAT_DIRECTS_REQUEST).flush(CHAT_DIRECTS_OFF);
    http.expectOne(BOT_REQUEST).flush(BOT_OFF);
  });

  it('a stream the browser gave up on is replaced after 3 s', () => {
    vi.useFakeTimers();
    live.start();
    live.start();
    const [first] = FakeEventSource.created;
    expect(FakeEventSource.created.length).toBe(1);

    first.readyState = FakeEventSource.CLOSED;
    first.emit('error');
    expect(first.closed).toBe(true);
    expect(live.connected()).toBe(false);
    vi.advanceTimersByTime(2_999);
    expect(FakeEventSource.created.length).toBe(1);
    vi.advanceTimersByTime(1);
    expect(FakeEventSource.created.length).toBe(2);

    FakeEventSource.created[1].emit('open');
    expect(live.connected()).toBe(true);
    http.expectOne(STATE_REQUEST).flush(EMPTY_STATE);
    http.expectOne(JIRA_REQUEST).flush(JIRA_OK);
    http.expectOne(BRANCHES_REQUEST).flush(BRANCHES_OFF);
    http.expectOne(UPDATE_REQUEST).flush(UPDATE_NONE);
    http.expectOne(CHAT_DIRECTS_REQUEST).flush(CHAT_DIRECTS_OFF);
    http.expectOne(BOT_REQUEST).flush(BOT_OFF);
    http.expectOne(PROFILE_REQUEST).flush({ profile: null });
    http.expectOne(CHAT_APP_REQUEST).flush({ origin: null, app: false });
  });

  it('a stream the browser still retries is left alone', () => {
    vi.useFakeTimers();
    live.start();
    const [source] = FakeEventSource.created;
    source.emit('error');
    vi.advanceTimersByTime(10_000);
    expect(source.closed).toBe(false);
    expect(FakeEventSource.created.length).toBe(1);
  });
});
