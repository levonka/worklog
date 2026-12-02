import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { Title } from '@angular/platform-browser';
import type { FocusAction, FocusChange, FocusPhase, Todo } from '@worklog/model';
import { advanceFocus, EMPTY_FOCUS, FOCUS_MS, FOCUS_ROUNDS, focusClock, focusLeftMs, focusTodo, LONG_BREAK_MS, SHORT_BREAK_MS } from '@worklog/model';
import { WorklogStore } from '../core/worklog-store';

const TICK_MS = 1000;
// a phase that ended longer ago than this was not seen ending: the window was closed or the Mac asleep
const LATE_SIGNAL_MS = 5000;
const APP_TITLE = 'Worklog';

export interface FocusView {
  todo: Todo;
  phase: FocusPhase;
  paused: boolean;
  leftMs: number;
  totalMs: number;
  round: number;
  longBreak: boolean;
  /** pomodoros finished today */
  today: number;
  /** pomodoros of this todo */
  count: number;
}

/** The current todo and its pomodoro as the window shows them; the server writes the phases, the window counts down and signals */
@Injectable({ providedIn: 'root' })
export class FocusStore {
  private readonly worklog = inject(WorklogStore);
  private readonly title = inject(Title);

  private readonly now = signal(new Date());
  /** the end the window waits for; it signals only an end it saw coming */
  private watching: FocusChange | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;

  /** the last end of a pomodoro or a break this window saw */
  readonly change = signal<FocusChange | null>(null);

  readonly view = computed<FocusView | null>(() => {
    const { todos } = this.worklog.state();
    const now = this.now();
    const { data } = advanceFocus(this.worklog.state().focus ?? EMPTY_FOCUS, todos, now);
    const todo = focusTodo(data, todos);
    const current = data.current;
    if (todo === undefined || current === null) return null;
    const longBreak = current.longBreak === true;
    return {
      todo,
      phase: current.phase,
      paused: current.pausedMs !== undefined,
      leftMs: focusLeftMs(current, now),
      totalMs: current.phase === 'break' ? (longBreak ? LONG_BREAK_MS : SHORT_BREAK_MS) : FOCUS_MS,
      round: current.round,
      longBreak,
      today: data.today,
      count: data.counts[todo.id] ?? 0,
    };
  });

  private readonly ticking = computed(() => {
    const view = this.view();
    return view !== null && view.phase !== 'idle' && !view.paused;
  });

  constructor() {
    effect(() => {
      this.worklog.state();
      untracked(() => this.evaluate());
    });
    effect(() => {
      const ticking = this.ticking();
      clearInterval(this.timer);
      this.timer = ticking ? setInterval(() => this.evaluate(), TICK_MS) : undefined;
    });
    effect(() => this.title.setTitle(this.windowTitle()));
    inject(DestroyRef).onDestroy(() => clearInterval(this.timer));
  }

  start(todoId: string): Promise<void> {
    return this.worklog.changeFocus('start', todoId);
  }

  act(action: Exclude<FocusAction, 'start'>): Promise<void> {
    return this.worklog.changeFocus(action);
  }

  private evaluate(): void {
    const now = new Date();
    this.now.set(now);
    const watched = this.watching;
    if (watched !== null && now.getTime() >= Date.parse(watched.at)) {
      if (now.getTime() - Date.parse(watched.at) <= LATE_SIGNAL_MS) this.change.set({ ...watched });
      this.watching = null;
    }
    const { todos, focus } = this.worklog.state();
    const { data } = advanceFocus(focus ?? EMPTY_FOCUS, todos, now);
    const current = focusTodo(data, todos) === undefined ? null : data.current;
    if (current?.endsAt === undefined || current.phase === 'idle') {
      this.watching = null;
      return;
    }
    const ending = current.phase === 'focus';
    this.watching = {
      kind: ending ? 'focus-end' : 'break-end',
      at: current.endsAt,
      todoId: current.todoId,
      longBreak: ending ? current.round >= FOCUS_ROUNDS : current.longBreak === true,
    };
  }

  private windowTitle(): string {
    const view = this.view();
    if (view === null || view.phase === 'idle') return APP_TITLE;
    const left = focusClock(view.leftMs);
    return view.phase === 'break' ? `☕ ${left} · Перерыв` : `${left} · ${this.worklog.plain(view.todo.text)}`;
  }
}
