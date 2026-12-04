import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ComponentFixture } from '@angular/core/testing';
import type { Direction, Focus, FocusData, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { FocusPill } from './focus-pill';
import { FocusSignal } from './focus-signal';

const AT = '2026-11-01T09:00:00.000Z';
const NOW = new Date(2026, 10, 30, 10, 0);
const TEXT = 'Завести задачу на бэк';
const DIRECTION: Direction = { id: 'd1', title: 'Карта пунктов выдачи', status: 'in_progress', tickets: [], links: [], events: [], order: 0, createdAt: AT, updatedAt: AT };

function after(ms: number): string {
  return new Date(NOW.getTime() + ms).toISOString();
}

function state(current: Focus | null): WorklogState {
  const focus: FocusData = { current, counts: { t1: 1 }, day: '2026-11-30', today: 5 };
  return {
    ...EMPTY_STATE,
    directions: [DIRECTION],
    todos: [{ id: 't1', text: TEXT, directionId: 'd1', requestedBy: 'Ани', done: false, createdAt: AT }],
    focus,
  };
}

const RUNNING: Focus = { todoId: 't1', phase: 'focus', round: 2, endsAt: after(18.5 * 60_000) };

describe('FocusPill', () => {
  let fixture: ComponentFixture<FocusPill>;
  let http: HttpTestingController;
  let host: HTMLElement;

  async function load(next: WorklogState): Promise<void> {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(next);
    await loading;
    await fixture.whenStable();
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    TestBed.configureTestingModule({ imports: [FocusPill], providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(FocusPill);
    host = fixture.nativeElement;
    await load(state(RUNNING));
  });

  afterEach(() => {
    vi.useRealTimers();
    try {
      http.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  function text(element: Element | null): string {
    return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function button(label: string): HTMLButtonElement {
    const found = Array.from(host.querySelectorAll('button')).find(b => text(b) === label || b.getAttribute('aria-label') === label);
    if (found === undefined) throw new Error(`button «${label}» not found`);
    return found;
  }

  async function expectFocus(body: object): Promise<void> {
    const request = http.expectOne({ method: 'POST', url: '/api/focus' });
    expect(request.request.body).toStrictEqual(body);
    request.flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state(RUNNING));
    await fixture.whenStable();
  }

  async function openBubble(): Promise<void> {
    host.querySelector<HTMLButtonElement>('.fp__main')?.click();
    await fixture.whenStable();
  }

  it('is not there without a current todo', async () => {
    await load(state(null));
    expect(host.querySelector('.fp__pill')).toBeNull();
  });

  it('a running pomodoro shows its time and pauses', async () => {
    expect(text(host.querySelector('.fp__time'))).toBe('18:30');
    expect(text(host.querySelector('.fp__title'))).toBe(TEXT);
    button('Пауза').click();
    await expectFocus({ action: 'pause' });
  });

  it('a paused pomodoro resumes', async () => {
    await load(state({ todoId: 't1', phase: 'focus', round: 2, pausedMs: 18.5 * 60_000 }));
    expect(host.querySelector('.fp__pill')?.classList).toContain('fp__pill_paused');
    expect(text(host.querySelector('.fp__time'))).toBe('❚❚ 18:30');
    button('Продолжить').click();
    await expectFocus({ action: 'resume' });
  });

  it('a break shows its time and can be skipped', async () => {
    await load(state({ todoId: 't1', phase: 'break', round: 2, endsAt: after(190_000) }));
    expect(host.querySelector('.fp__pill')?.classList).toContain('fp__pill_break');
    expect([text(host.querySelector('.fp__time')), text(host.querySelector('.fp__title'))]).toEqual(['☕ 3:10', 'Перерыв']);
    button('Пропустить перерыв').click();
    await expectFocus({ action: 'skip-break' });
  });

  it('after a break it starts the next pomodoro and prepares the signal', async () => {
    await load(state({ todoId: 't1', phase: 'idle', round: 3 }));
    expect([text(host.querySelector('.fp__time')), text(host.querySelector('.fp__title'))]).toEqual(['Помидор 3', TEXT]);
    const prepare = vi.spyOn(TestBed.inject(FocusSignal), 'prepare').mockImplementation(() => undefined);
    button('Начать помидор').click();
    expect(prepare).toHaveBeenCalled();
    await expectFocus({ action: 'start', todoId: 't1' });
  });

  it('the bubble tells the round, the todo, its direction and the day, and acts on them', async () => {
    await openBubble();
    const bubble = host.querySelector('.fp__pop');
    expect(text(bubble?.querySelector('.fp__label') ?? null)).toBe('Помидор 2 из 4');
    expect(text(bubble?.querySelector('.fp__todo') ?? null)).toBe(TEXT);
    expect(text(bubble?.querySelector('.fp__meta') ?? null)).toBe('Карта пунктов выдачи от Ани');
    expect(bubble?.querySelectorAll('.fp__dot-round_on')).toHaveLength(1);
    expect(text(bubble?.querySelector('.fp__today') ?? null)).toBe('сегодня всего 5 помидоров');
    expect(Array.from(bubble?.querySelectorAll('.fp__action') ?? []).map(text)).toEqual(['Пауза', 'Стоп', '✓ Готово']);

    button('Стоп').click();
    await expectFocus({ action: 'stop' });

    button('✓ Готово').click();
    const done = http.expectOne({ method: 'PATCH', url: '/api/todos/t1' });
    expect(done.request.body).toStrictEqual({ done: true });
    done.flush({});
    await new Promise(resolve => setTimeout(resolve));
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state(RUNNING));
    await fixture.whenStable();
    expect(host.querySelector('.fp__pop')).toBeNull();

    const openTab = vi.spyOn(TestBed.inject(TabsStore), 'openTab').mockImplementation(() => undefined);
    await openBubble();
    button('Открыть направление ▸').click();
    expect(openTab).toHaveBeenCalledWith('direction:d1');

    await openBubble();
    button('Перестать считать текущим').click();
    await expectFocus({ action: 'clear' });
  });

  it('says so when Chrome does not allow notifications', async () => {
    TestBed.inject(FocusSignal).permission.set('denied');
    await openBubble();
    expect(text(host.querySelector('.fp__hint'))).toBe('Уведомления выключены в настройках Chrome — о конце помидора скажет только звук');
  });

  it('in the Worklog app points to the macOS settings', async () => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 AppleWebKit/605.1.15 WorklogApp');
    TestBed.inject(FocusSignal).permission.set('denied');
    await openBubble();
    expect(text(host.querySelector('.fp__hint'))).toBe('Уведомления Worklog выключены в Системных настройках macOS — о конце помидора скажет только звук');
    agent.mockRestore();
  });

  it('the bubble closes on Escape, a click outside and a second click', async () => {
    await openBubble();
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(host.querySelector('.fp__pop')).toBeNull();

    await openBubble();
    host.querySelector<HTMLElement>('.fp__backdrop')?.click();
    await fixture.whenStable();
    expect(host.querySelector('.fp__pop')).toBeNull();

    await openBubble();
    await openBubble();
    expect(host.querySelector('.fp__pop')).toBeNull();
  });
});
