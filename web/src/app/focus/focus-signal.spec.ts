import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { FocusChange } from '@worklog/model';
import { EMPTY_STATE } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';
import { FocusSignal } from './focus-signal';
import { FocusStore } from './focus-store';

const END: FocusChange = { kind: 'focus-end', at: '2026-11-30T07:25:00.000Z', todoId: 't1', longBreak: false };

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static readonly requestPermission = vi.fn(async (): Promise<NotificationPermission> => 'granted');
  static readonly shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  readonly close = vi.fn();
  constructor(
    readonly title: string,
    readonly options: { body: string },
  ) {
    FakeNotification.shown.push(this);
  }
}

class FakeAudioContext {
  static readonly started: number[] = [];
  state = 'running';
  currentTime = 0;
  destination = {};
  resume = vi.fn(async () => undefined);
  createOscillator(): object {
    return {
      type: '',
      frequency: { value: 0 },
      connect: (node: object) => node,
      start: () => FakeAudioContext.started.push(1),
      stop: () => undefined,
    };
  }
  createGain(): object {
    return { gain: { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined }, connect: (node: object) => node };
  }
}

describe('FocusSignal', () => {
  let signal: FocusSignal;
  let focus: FocusStore;

  beforeEach(async () => {
    FakeNotification.permission = 'granted';
    FakeNotification.requestPermission.mockClear();
    FakeNotification.shown.length = 0;
    FakeAudioContext.started.length = 0;
    vi.stubGlobal('Notification', FakeNotification);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const loading = TestBed.inject(WorklogStore).refresh();
    TestBed.inject(HttpTestingController)
      .expectOne({ method: 'GET', url: '/api/state' })
      .flush({ ...EMPTY_STATE, todos: [{ id: 't1', text: 'Завести задачу на бэк', done: false, createdAt: END.at }] });
    await loading;
    signal = TestBed.inject(FocusSignal);
    focus = TestBed.inject(FocusStore);
    TestBed.tick();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });

  function end(change: FocusChange): void {
    focus.change.set(change);
    TestBed.tick();
  }

  it('the end of a pomodoro chimes and shows a notification with the todo', () => {
    signal.prepare();
    end(END);
    expect(FakeAudioContext.started).toHaveLength(2);
    expect(FakeNotification.shown.map(n => [n.title, n.options.body])).toEqual([['Помидор закончен. Перерыв 5 минут', 'Завести задачу на бэк']]);
    const focusWindow = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    FakeNotification.shown[0].onclick?.();
    expect(focusWindow).toHaveBeenCalled();
    expect(FakeNotification.shown[0].close).toHaveBeenCalled();
  });

  it('after a reload the first click or key anywhere lets the end sound', () => {
    end(END);
    expect(FakeAudioContext.started).toHaveLength(0);
    document.dispatchEvent(new Event('pointerdown'));
    end({ ...END, at: '2026-11-30T07:55:00.000Z' });
    expect(FakeAudioContext.started).toHaveLength(2);
  });

  it('names the long break and the end of a break', () => {
    end({ ...END, longBreak: true });
    end({ ...END, kind: 'break-end' });
    expect(FakeNotification.shown.map(n => n.title)).toEqual(['Помидор закончен. Перерыв 15 минут', 'Перерыв закончился']);
  });

  it('with notifications denied only chimes and does not ask again', () => {
    FakeNotification.permission = 'denied';
    signal.prepare();
    end(END);
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(FakeNotification.shown).toHaveLength(0);
    expect(FakeAudioContext.started).toHaveLength(2);
  });

  it('asks for the permission once, on the first start', async () => {
    FakeNotification.permission = 'default';
    signal.prepare();
    await Promise.resolve();
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(signal.permission()).toBe('granted');
  });
});
