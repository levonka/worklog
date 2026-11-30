import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import type { FocusData, Todo, WorklogState } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { FocusStore } from './focus-store';

const AT = '2026-11-01T09:00:00.000Z';
const START = new Date(2026, 10, 30, 10, 0);
const TODO: Todo = { id: 't1', text: 'Завести задачу на бэк', done: false, createdAt: AT };

function minutes(n: number): string {
  return new Date(START.getTime() + n * 60_000).toISOString();
}

function focusState(focus: FocusData, todo: Todo = TODO): WorklogState {
  return { ...EMPTY_STATE, todos: [todo], focus };
}

const RUNNING: FocusData = { current: { todoId: 't1', phase: 'focus', round: 2, endsAt: minutes(25) }, counts: { t1: 1 }, day: '2026-11-30', today: 3 };

describe('FocusStore', () => {
  let http: HttpTestingController;
  let focus: FocusStore;

  async function load(state: WorklogState): Promise<void> {
    const loading = TestBed.inject(WorklogStore).refresh();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(state);
    await loading;
    TestBed.tick();
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(START);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    focus = TestBed.inject(FocusStore);
    await load(focusState(RUNNING));
  });

  afterEach(() => {
    vi.useRealTimers();
    http.verify();
    TestBed.resetTestingModule();
  });

  function tick(ms: number): void {
    vi.advanceTimersByTime(ms);
    TestBed.tick();
  }

  it('shows the running pomodoro and counts it down every second, the title too', () => {
    expect(focus.view()).toMatchObject({ phase: 'focus', paused: false, leftMs: 25 * 60_000, round: 2, today: 3, count: 1 });
    expect(focus.view()?.todo.id).toBe('t1');
    tick(90_000);
    expect(focus.view()?.leftMs).toBe(23.5 * 60_000);
    expect(TestBed.inject(Title).getTitle()).toBe('23:30 · Завести задачу на бэк');
  });

  it('a paused pomodoro stands still', async () => {
    await load(focusState({ ...RUNNING, current: { todoId: 't1', phase: 'focus', round: 2, pausedMs: 600_000 } }));
    tick(60_000);
    expect(focus.view()).toMatchObject({ paused: true, leftMs: 600_000 });
  });

  it('a done current todo is shown no more and the title goes back', async () => {
    await load(focusState(RUNNING, { ...TODO, done: true }));
    expect(focus.view()).toBeNull();
    expect(TestBed.inject(Title).getTitle()).toBe('Worklog');
  });

  it('the end of a pomodoro seen by the window is one change, also when the server writes it', async () => {
    tick(25 * 60_000);
    expect(focus.change()).toEqual({ kind: 'focus-end', at: minutes(25), todoId: 't1', longBreak: false });
    const seen = focus.change();
    expect(focus.view()).toMatchObject({ phase: 'break', leftMs: 5 * 60_000 });
    expect(TestBed.inject(Title).getTitle()).toBe('☕ 5:00 · Перерыв');

    // the server writes the same end a moment later
    await load(focusState({ current: { todoId: 't1', phase: 'break', round: 2, endsAt: minutes(30) }, counts: { t1: 2 }, day: '2026-11-30', today: 4 }));
    tick(1000);
    expect(focus.change()).toBe(seen);

    tick(5 * 60_000);
    expect(focus.change()).toEqual({ kind: 'break-end', at: minutes(30), todoId: 't1', longBreak: false });
  });

  it('an end long before the window opened gives no change', async () => {
    vi.setSystemTime(new Date(START.getTime() + 45 * 60_000));
    await load(focusState(RUNNING));
    tick(1000);
    expect(focus.change()).toBeNull();
    expect(focus.view()).toMatchObject({ phase: 'idle', round: 3 });
  });

  it('start sends the todo to the server', async () => {
    const started = focus.start('t1');
    const request = http.expectOne({ method: 'POST', url: '/api/focus' });
    expect(request.request.body).toStrictEqual({ action: 'start', todoId: 't1' });
    request.flush(RUNNING);
    await Promise.resolve();
    http.expectOne({ method: 'GET', url: '/api/state' }).flush(focusState(RUNNING));
    await started;
  });
});
