import { ChangeDetectionStrategy, Component, computed, DOCUMENT, inject, signal } from '@angular/core';
import type { FocusAction } from '@worklog/model';
import { FOCUS_MS, FOCUS_ROUNDS, focusClock } from '@worklog/model';
import { plural } from '../core/plural';
import { statusDot } from '../core/status-dot';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { inWorklogApp } from '../core/worklog-app';
import { inBackground } from '../core/background';
import { FocusSignal } from './focus-signal';
import { FocusStore } from './focus-store';
import { MentionText } from '../colleagues/mention-text';

const RING_RADIUS = 28;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const POMODOROS = { one: 'помидор', few: 'помидора', many: 'помидоров' } as const;

/** The current todo and its timer at the right end of the tab bar, with its bubble */
@Component({
  selector: 'wl-focus-pill',
  imports: [MentionText],
  templateUrl: './focus-pill.html',
  styleUrl: './focus-pill.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-focus-pill', '(keydown.escape)': 'open.set(false)' },
})
export class FocusPill {
  protected readonly worklog = inject(WorklogStore);
  private readonly tabs = inject(TabsStore);
  protected readonly focus = inject(FocusStore);
  // also keeps the sound and the notification listening from the start
  protected readonly signal = inject(FocusSignal);
  private readonly document = inject(DOCUMENT);

  protected readonly open = signal(false);
  protected readonly view = this.focus.view;
  protected readonly rounds = Array.from({ length: FOCUS_ROUNDS }, (_, index) => index + 1);
  protected readonly ringLength = RING_LENGTH;
  protected readonly ringRadius = RING_RADIUS;

  protected readonly clock = computed(() => {
    const view = this.view();
    if (view === null) return '';
    return focusClock(view.phase === 'idle' ? FOCUS_MS : view.leftMs);
  });
  /** the part of the ring still to go */
  protected readonly ringOffset = computed(() => {
    const view = this.view();
    if (view === null || view.phase === 'idle') return 0;
    return RING_LENGTH * (1 - view.leftMs / view.totalMs);
  });
  /** pomodoros of the cycle already done */
  protected readonly cycleDone = computed(() => {
    const view = this.view();
    if (view === null) return 0;
    return view.phase === 'break' ? view.round : view.round - 1;
  });
  protected readonly label = computed(() => {
    const view = this.view();
    if (view === null) return '';
    if (view.phase === 'break') return view.longBreak ? 'Длинный перерыв' : 'Перерыв';
    if (view.phase === 'idle') return `Дальше помидор ${view.round} из ${FOCUS_ROUNDS}`;
    return `${view.paused ? 'Пауза · ' : ''}Помидор ${view.round} из ${FOCUS_ROUNDS}`;
  });
  protected readonly todayText = computed(() => {
    const today = this.view()?.today ?? 0;
    return `сегодня всего ${today} ${plural(today, POMODOROS)}`;
  });
  protected readonly direction = computed(() => {
    const id = this.view()?.todo.directionId;
    return id === undefined ? undefined : this.worklog.directionById(id);
  });
  protected readonly dot = computed(() => {
    const direction = this.direction();
    return direction === undefined ? '' : statusDot(direction.status);
  });

  protected toggle(): void {
    this.open.update(open => !open);
  }

  protected act(action: Exclude<FocusAction, 'start'>, close = true): void {
    if (close) this.open.set(false);
    inBackground(this.focus.act(action));
  }

  protected start(todoId: string): void {
    this.signal.prepare();
    this.open.set(false);
    inBackground(this.focus.start(todoId));
  }

  protected done(todoId: string): void {
    this.open.set(false);
    inBackground(this.worklog.setTodoDone(todoId, true));
  }

  protected openDirection(id: string): void {
    this.open.set(false);
    this.tabs.openTab(`direction:${id}`);
  }

  protected inApp(): boolean {
    return inWorklogApp(this.document.defaultView);
  }
}
