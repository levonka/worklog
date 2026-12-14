import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { BotEntry, BotView } from '@worklog/model';
import { BOT_DEFAULTS } from '@worklog/model';
import { BotStore } from './bot-store';

const ENTRY: BotEntry = { id: 'm1', at: '2026-12-14T10:00:00.000Z', login: 'ivanov_aa', question: 'где экран входа?', link: 'https://chat.example.com/direct/r?msg=m1', branch: null };

function view(entries: BotEntry[] = [], on = true): BotView {
  return {
    settings: { on, people: ['ivanov_aa'], trigger: BOT_DEFAULTS.trigger, model: BOT_DEFAULTS.model, effort: null, limit: BOT_DEFAULTS.limit, prefix: BOT_DEFAULTS.prefix },
    state: { status: on ? 'live' : 'off', error: null, queue: 0, busy: false },
    entries,
    style: '',
    ready: { chat: true, claude: true, code: true },
  };
}

describe('BotStore', () => {
  let http: HttpTestingController;
  let store: BotStore;
  let shown: { title: string; body: string | undefined }[];
  let clicks: (() => void)[];

  async function load(next: BotView): Promise<void> {
    const loading = store.load();
    http.expectOne({ method: 'GET', url: '/api/bot' }).flush(next);
    await loading;
  }

  beforeEach(() => {
    shown = [];
    clicks = [];
    class FakeNotification {
      static permission = 'granted';
      static requestPermission = vi.fn(async () => 'granted');
      constructor(title: string, options?: { body?: string }) {
        shown.push({ title, body: options?.body });
      }
      set onclick(handler: () => void) {
        clicks.push(handler);
      }
      close(): void {}
    }
    vi.stubGlobal('Notification', FakeNotification);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(BotStore);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('загружает вид; при первой загрузке старые записи не уведомляют', async () => {
    await load(view([{ ...ENTRY, answer: 'ответ', answeredAt: '2026-12-14T10:01:00.000Z' }]));
    expect(store.view()?.entries.length).toBe(1);
    expect(shown).toEqual([]);
  });

  it('новый ответ и новый отказ после загрузки — уведомления с вопросом', async () => {
    await load(view([]));
    await load(view([{ ...ENTRY, answer: 'ответ', answeredAt: '2026-12-14T10:01:00.000Z' }]));
    await load(view([{ ...ENTRY, id: 'm2', failure: 'timeout', answeredAt: '2026-12-14T10:02:00.000Z' }, { ...ENTRY, answer: 'ответ', answeredAt: '2026-12-14T10:01:00.000Z' }]));
    expect(shown).toEqual([
      { title: 'Бот ответил ivanov_aa', body: 'где экран входа?' },
      { title: 'Бот не ответил ivanov_aa', body: 'где экран входа?' },
    ]);
  });

  it('уведомление — по имени; клик открывает сообщение в чате; неотправленный ответ тоже уведомляет', async () => {
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    await load(view([]));
    await load(view([{ ...ENTRY, name: 'Иван Иванов', answer: 'ответ', answeredAt: '2026-12-14T10:01:00.000Z' }]));
    await load(view([{ ...ENTRY, id: 'm3', name: 'Иван Иванов', answer: 'ответ', unsent: true }, { ...ENTRY, name: 'Иван Иванов', answer: 'ответ', answeredAt: '2026-12-14T10:01:00.000Z' }]));
    expect(shown.map(n => n.title)).toEqual(['Бот ответил Иван Иванов', 'Бот не смог отправить ответ Иван Иванов']);
    clicks[0]?.();
    expect(opened).toHaveBeenCalledWith(ENTRY.link, '_blank', 'noopener');
  });

  it('ошибка загрузки оставляет прежний вид', async () => {
    await load(view([ENTRY]));
    const loading = store.load();
    http.expectOne('/api/bot').flush('нет', { status: 500, statusText: 'Server Error' });
    await loading;
    expect(store.view()?.entries[0]?.id).toBe('m1');
  });

  it('setOn шлёт on и берёт новый вид; отказ сервера — в failure', async () => {
    const turning = store.setOn(true);
    const sent = http.expectOne({ method: 'POST', url: '/api/bot' });
    expect(sent.request.body).toEqual({ on: true });
    sent.flush(view([], true));
    await turning;
    expect(store.view()?.state.status).toBe('live');
    expect(store.failure()).toBeNull();
    const refused = store.setOn(true);
    http.expectOne({ method: 'POST', url: '/api/bot' }).flush({ error: 'Добавьте хотя бы одного собеседника' }, { status: 400, statusText: 'Bad Request' });
    await refused;
    expect(store.failure()).toBe('Добавьте хотя бы одного собеседника');
  });

  it('saveSettings: PUT с настройками без on; true при успехе, false и failure при отказе', async () => {
    const settings = { people: ['ivanov_aa'], trigger: 'бот', model: 'haiku', effort: null, limit: 20, prefix: '🤖 Ответ:' };
    const saving = store.saveSettings(settings);
    const sent = http.expectOne({ method: 'PUT', url: '/api/bot/settings' });
    expect(sent.request.body).toEqual(settings);
    sent.flush(view());
    expect(await saving).toBe(true);
    const failing = store.saveSettings({ ...settings, limit: 0 });
    http.expectOne({ method: 'PUT', url: '/api/bot/settings' }).flush({ error: 'Вопросов в день: от 1 до 1000' }, { status: 400, statusText: 'Bad Request' });
    expect(await failing).toBe(false);
    expect(store.failure()).toBe('Вопросов в день: от 1 до 1000');
  });

  it('saveStyle: PUT манеры; true при успехе, false и failure при отказе', async () => {
    const saving = store.saveStyle('со строчной буквы');
    const sent = http.expectOne({ method: 'PUT', url: '/api/bot/style' });
    expect(sent.request.body).toEqual({ style: 'со строчной буквы' });
    sent.flush({ ...view(), style: 'со строчной буквы' });
    expect(await saving).toBe(true);
    expect(store.view()?.style).toBe('со строчной буквы');
    const failing = store.saveStyle('а'.repeat(5000));
    http.expectOne({ method: 'PUT', url: '/api/bot/style' }).flush({ error: 'Манера ответа: не длиннее 4000 символов' }, { status: 400, statusText: 'Bad Request' });
    expect(await failing).toBe(false);
    expect(store.failure()).toBe('Манера ответа: не длиннее 4000 символов');
  });
});
