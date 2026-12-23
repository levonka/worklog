import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { AgentRun, BotView, Todo, WorklogState } from '@worklog/model';
import { BOT_DEFAULTS, EMPTY_STATE } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { BotStore } from '../bot/bot-store';
import { BackgroundPill } from './background-pill';

const AT = '2026-11-01T09:00:00.000Z';
const NOW = new Date(2026, 10, 30, 12, 0);
const REVIEW: Todo = { id: 't1', text: 'Ревью МР', done: false, createdAt: AT, backgroundSince: new Date(2026, 10, 30, 10, 0).toISOString() };
const RUN: AgentRun = { id: 'r1', template: 'execute', branch: 'dev', title: 'Декомпозировать фильтры', startedAt: new Date(2026, 10, 30, 11, 15).toISOString() };

function botView(status: BotView['state']['status']): BotView {
  return {
    settings: { on: status !== 'off', people: ['ivanov_aa'], trigger: BOT_DEFAULTS.trigger, model: BOT_DEFAULTS.model, effort: null, limit: BOT_DEFAULTS.limit, prefix: BOT_DEFAULTS.prefix },
    state: { status, error: null, queue: 0, busy: false },
    entries: [],
    style: '',
    ready: { chat: true, claude: true, code: true },
  };
}

function state(todos: Todo[], runs: AgentRun[]): WorklogState {
  return { ...EMPTY_STATE, todos, runs };
}

describe('BackgroundPill', () => {
  let fixture: ComponentFixture<BackgroundPill>;
  let http: HttpTestingController;
  let host: HTMLElement;

  async function load(next: WorklogState): Promise<void> {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(next);
    await loading;
    await fixture.whenStable();
  }

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  async function openBubble(): Promise<void> {
    host.querySelector<HTMLButtonElement>('.bp__pill')?.click();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    TestBed.configureTestingModule({ imports: [BackgroundPill], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(BackgroundPill);
    host = fixture.nativeElement;
    await load(state([REVIEW, { ...REVIEW, id: 't2', text: 'Готово', done: true }], [RUN]));
  });

  afterEach(() => {
    vi.useRealTimers();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  it('is not there when nothing runs in the background', async () => {
    await load(state([{ ...REVIEW, backgroundSince: undefined }], []));
    expect(host.querySelector('.bp__pill')).toBeNull();
  });

  it('counts the background todos and the running agents', () => {
    expect(text(host.querySelector('.bp__pill'))).toBe('⟳ 2 на фоне');
  });

  it('the bubble lists them with since when', async () => {
    await openBubble();
    const rows = Array.from(host.querySelectorAll('.bp__row')).map(row => [text(row.querySelector('.bp__title')), text(row.querySelector('.bp__since'))]);
    expect(rows).toEqual([
      ['Ревью МР', 'с 10:00'],
      ['✦ Декомпозировать фильтры', 'с 11:15'],
    ]);
  });

  it('в узком окне облачко сдвигается вправо и не уходит за левый край', async () => {
    const box = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(500, 7, 100, 26));
    await openBubble();
    const bubble = host.querySelector<HTMLElement>('.bp__pop');
    expect(bubble?.style.right).toBe('0px');

    box.mockReturnValue(new DOMRect(130, 7, 100, 26));
    window.dispatchEvent(new Event('resize'));
    await fixture.whenStable();
    expect(bubble?.style.right).toBe('-98px');
  });

  it('✕ takes the mark off a todo and closes the bubble', async () => {
    await openBubble();
    host.querySelector<HTMLButtonElement>('[aria-label="Снять «на фоне»: Ревью МР"]')?.click();
    const request = http.expectOne({ method: 'PATCH', url: '/api/todos/t1' });
    expect(request.request.body).toStrictEqual({ background: false });
    request.flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state([], [RUN]));
    await fixture.whenStable();
    expect(host.querySelector('.bp__pop')).toBeNull();
  });

  it('✕ finishes a running agent', async () => {
    await openBubble();
    host.querySelector<HTMLButtonElement>('[aria-label="Снять отметку агента: Декомпозировать фильтры"]')?.click();
    http.expectOne({ method: 'POST', url: '/api/agent/runs/r1/finish' }).flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state([REVIEW], []));
    await fixture.whenStable();
  });

  it('comes back closed after everything ran out while the bubble was open', async () => {
    await openBubble();
    await load(state([], []));
    await load(state([REVIEW], []));
    expect(host.querySelector('.bp__pill')).not.toBeNull();
    expect(host.querySelector('.bp__pop')).toBeNull();
  });

  it('Escape and a click beside close the bubble', async () => {
    await openBubble();
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();
    expect(host.querySelector('.bp__pop')).toBeNull();
    await openBubble();
    host.querySelector<HTMLElement>('.bp__backdrop')?.click();
    await fixture.whenStable();
    expect(host.querySelector('.bp__pop')).toBeNull();
  });

  async function loadBot(view: BotView): Promise<void> {
    const loading = TestBed.inject(BotStore).load();
    http.expectOne({ method: 'GET', url: '/api/bot' }).flush(view);
    await loading;
    await fixture.whenStable();
  }

  it('бот включён — строка «Бот в чате» в счёте и облачке, ✕ выключает его', async () => {
    await loadBot(botView('live'));
    expect(text(host.querySelector('.bp__pill'))).toBe('⟳ 3 на фоне');
    await openBubble();
    expect(text(host.querySelector('.bp__pop'))).toContain('Бот в чате');
    host.querySelector<HTMLButtonElement>('[aria-label="Выключить бота"]')?.click();
    const sent = http.expectOne({ method: 'POST', url: '/api/bot' });
    expect(sent.request.body).toEqual({ on: false });
    sent.flush(botView('off'));
    await fixture.whenStable();
    expect(text(host.querySelector('.bp__pill'))).toBe('⟳ 2 на фоне');
  });

  it('бот выключен — строки нет', async () => {
    await loadBot(botView('off'));
    expect(text(host.querySelector('.bp__pill'))).toBe('⟳ 2 на фоне');
  });
});
