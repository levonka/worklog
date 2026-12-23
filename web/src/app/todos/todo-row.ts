import { CdkDragHandle } from '@angular/cdk/drag-drop';
import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import type { Direction, RepeatDay, Todo, Call } from '@worklog/model';
import { BOARD_STATUSES, localDate, nextWorkday, parseRepeatDays, REPEAT_DAYS, repeatDayShort, repeatLabel } from '@worklog/model';
import { isStaleRun, runSince, sinceLabel, STALE_RUN_TITLE } from '../agent/run-since';
import { AgentSheet } from '../core/agent-sheet';
import { Clock, daysBetween } from '../core/clock';
import { DropHint } from '../core/drop-hint';
import { statusDot } from '../core/status-dot';
import { WorklogStore } from '../core/worklog-store';
import { inBackground } from '../core/background';
import { FocusSignal } from '../focus/focus-signal';
import { FocusStore } from '../focus/focus-store';
import { MentionText } from '../colleagues/mention-text';
import { MentionPicker } from '../colleagues/mention-picker';
import { TabsStore } from '../core/tabs-store';
import { CallNav } from '../core/call-nav';
import { historyDay } from '../colleagues/history-labels';

const MENU_PANELS = ['main', 'direction', 'requester', 'due', 'time', 'link', 'repeat'] as const;
type MenuPanel = (typeof MENU_PANELS)[number];

const DATE_FORMAT = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' });
const WEEKDAY_FORMAT = new Intl.DateTimeFormat('ru', { weekday: 'short' });
const DUE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
// within this many days the weekday says more than the date
const WEEKDAY_DAYS = 6;
// the menu's max-height: with less room below the row it opens upwards
const MENU_HEIGHT = 380;
const EVERY_DAY: readonly RepeatDay[] = parseRepeatDays('day') ?? [];
const WEEKDAYS: readonly RepeatDay[] = parseRepeatDays('weekdays') ?? [];
const REPEAT_KINDS = ['none', 'day', 'weekdays', 'days'] as const;
type RepeatKind = (typeof REPEAT_KINDS)[number];

function sameDays(a: readonly RepeatDay[], b: readonly RepeatDay[]): boolean {
  return a.length === b.length && a.every(day => b.includes(day));
}

interface Due {
  label: string;
  /** today or overdue */
  late: boolean;
  /** before today */
  overdue: boolean;
}

/** `due` is a local YYYY-MM-DD date; anything else is shown as it is */
export function dueOf(due: string, today: Date): Due {
  const [year, month, day] = due.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  if (!DUE_PATTERN.test(due) || date.getMonth() !== month - 1 || date.getDate() !== day) return { label: due, late: false, overdue: false };
  const days = daysBetween(today, date);
  return { label: dueLabel(days, date), late: days <= 0, overdue: days < 0 };
}

function dueLabel(days: number, date: Date): string {
  if (days === 0) return 'сегодня';
  if (days === 1) return 'завтра';
  if (days === -1) return 'вчера';
  if (days >= 2 && days <= WEEKDAY_DAYS) return WEEKDAY_FORMAT.format(date);
  return DATE_FORMAT.format(date).replace(/\.$/, '');
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

@Component({
  selector: 'wl-todo-row',
  imports: [CdkDragHandle, MentionText, MentionPicker],
  templateUrl: './todo-row.html',
  styleUrl: './todo-row.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-todo-row',
    '[class.wl-todo-row_done]': 'todo().done',
    '[class.wl-todo-row_target]': 'dropTitle() !== null',
    '[attr.data-reveal]': 'todo().id',
    '[attr.data-todo-id]': 'todo().done ? null : todo().id',
    '[class.wl-todo-row_menu]': 'menu() !== null',
    '[class.wl-todo-row_current]': 'isCurrent()',
    '[class.wl-todo-row_bg]': 'backgroundSince() !== \'\'',
    '(keydown.escape)': 'menu.set(null)',
  },
})
export class TodoRow {
  private readonly store = inject(WorklogStore);
  private readonly clock = inject(Clock);
  private readonly agentSheet = inject(AgentSheet);
  private readonly dropHint = inject(DropHint);
  private readonly focus = inject(FocusStore);
  private readonly focusSignal = inject(FocusSignal);
  private readonly tabs = inject(TabsStore);
  private readonly callNav = inject(CallNav);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly editor = viewChild<ElementRef<HTMLInputElement>>('editor');
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  private readonly noteEditor = viewChild<ElementRef<HTMLTextAreaElement>>('noteEditor');

  readonly todo = input.required<Todo>();
  protected readonly plainText = computed(() => this.store.plain(this.todo().text));
  /** the call the todo was given on */
  protected readonly call = computed(() => {
    const id = this.todo().callId;
    const call = id === undefined ? undefined : this.store.state().calls.find(c => c.id === id);
    return call === undefined ? null : { call, day: historyDay(call.startedAt) };
  });
  protected readonly typedText = computed(() => this.store.typed(this.todo().text));
  protected readonly typedNote = computed(() => this.store.typed(this.todo().note ?? ''));
  protected readonly typedRequester = computed(() => this.store.typed(this.todo().requestedBy ?? ''));
  /** off inside a direction's own card, where every todo has that direction */
  readonly showDirection = input(true);
  /** false for rows outside the drop list: no grip */
  readonly draggable = input(true);

  /** the direction of the card dragged over this row */
  protected readonly dropTitle = computed(() => {
    const target = this.dropHint.target();
    if (target?.kind !== 'todo' || target.todoId !== this.todo().id) return null;
    return this.store.directionById(target.directionId)?.title ?? null;
  });
  protected readonly direction = computed(() => {
    const id = this.todo().directionId;
    return id === undefined ? undefined : this.store.directionById(id);
  });
  protected readonly due = computed(() => {
    const todo = this.todo();
    if (todo.due === undefined) return null;
    const due = dueOf(todo.due, this.clock.today());
    // a repeating todo's due date is its day, not a deadline
    // and a missed deadline reads as its date: «до вчера» says nothing
    return todo.onDay || todo.repeatId !== undefined || due.overdue ? due : { ...due, label: `до ${due.label}` };
  });
  protected readonly rule = computed(() => {
    const id = this.todo().repeatId;
    return id === undefined ? undefined : this.store.state().repeats.find(r => r.id === id);
  });
  protected readonly repeat = computed(() => {
    const rule = this.rule();
    return rule === undefined ? null : repeatLabel(rule.days);
  });
  protected readonly repeatKind = computed<RepeatKind>(() => {
    const days = this.rule()?.days;
    if (days === undefined) return 'none';
    if (sameDays(days, EVERY_DAY)) return 'day';
    return sameDays(days, WEEKDAYS) ? 'weekdays' : 'days';
  });
  /** the next workday: tomorrow, or Monday from Friday on */
  protected readonly snooze = computed(() => {
    const today = this.clock.today();
    const to = nextWorkday(localDate(today));
    const tomorrow = localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1));
    return { to, label: to === tomorrow ? 'Отложить на завтра' : 'Отложить на понедельник' };
  });
  protected readonly isCurrent = computed(() => this.focus.view()?.todo.id === this.todo().id);
  protected readonly pomodoros = computed(() => this.store.state().focus?.counts[this.todo().id] ?? 0);
  protected readonly linkHost = computed(() => {
    const url = this.todo().url;
    return url === undefined ? '' : hostOf(url);
  });
  protected readonly run = computed(() => this.store.runOfTodo(this.todo().id));
  protected readonly backgroundSince = computed(() => {
    const since = this.todo().backgroundSince;
    return since === undefined || this.todo().done ? '' : sinceLabel(since, this.clock.today());
  });
  protected readonly runStale = computed(() => {
    const run = this.run();
    return run !== undefined && isStaleRun(run, this.clock.today());
  });
  protected readonly staleTitle = STALE_RUN_TITLE;
  protected readonly runSince = computed(() => {
    const run = this.run();
    return run === undefined ? '' : runSince(run, this.clock.today());
  });
  // the board order, without finished directions
  protected readonly directions = computed(() => {
    const columns = this.store.columns();
    return [...BOARD_STATUSES.flatMap(status => columns[status]), ...this.store.parked()];
  });

  protected readonly editing = signal(false);
  protected readonly noteOpen = signal(false);
  protected readonly noteEditing = signal(false);
  protected readonly menu = signal<MenuPanel | null>(null);
  protected readonly menuUp = signal(false);
  protected readonly weekDays = REPEAT_DAYS;
  protected readonly everyDay = EVERY_DAY;
  protected readonly weekdays = WEEKDAYS;
  /** «По дням недели» open with the days being picked */
  protected readonly pickedDays = signal<RepeatDay[] | null>(null);

  constructor() {
    afterRenderEffect(() => {
      const editor = this.editor()?.nativeElement;
      editor?.focus();
      editor?.select();
    });
    afterRenderEffect(() => this.field()?.nativeElement.focus());
    afterRenderEffect(() => {
      const note = this.noteEditor()?.nativeElement;
      note?.focus();
      note?.setSelectionRange(note.value.length, note.value.length);
    });
  }

  protected dayShort(day: RepeatDay): string {
    return repeatDayShort(day);
  }

  protected dotOf(direction: Direction): string {
    return statusDot(direction.status);
  }

  /** the click is the gesture Chrome needs to let the end of the pomodoro sound and notify */
  protected play(): void {
    this.focusSignal.prepare();
    inBackground(this.focus.start(this.todo().id));
  }

  protected toggleDone(): void {
    inBackground(this.store.setTodoDone(this.todo().id, !this.todo().done));
  }

  /** Enter and leaving the field save, Escape only closes it */
  protected save(raw: string): void {
    if (!this.editing()) return;
    const typed = raw.trim();
    if (typed === '' || typed === this.typedText()) {
      this.editing.set(false);
      return;
    }
    // a name nobody has keeps the field open with the text, the problem shows above
    const text = this.store.withMentions(typed);
    if (text === null) return;
    this.editing.set(false);
    inBackground(this.store.updateTodo(this.todo().id, { text }));
  }

  protected openNote(): void {
    this.menu.set(null);
    this.noteOpen.set(true);
    this.noteEditing.set(true);
  }

  /** ⌘Enter and leaving the field save, Escape drops the edit; an empty note is removed */
  protected saveNote(raw: string): void {
    if (!this.noteEditing()) return;
    const typed = raw.trim();
    if (typed === this.typedNote()) {
      this.noteEditing.set(false);
      return;
    }
    const note = this.store.withMentions(typed);
    if (note === null) return;
    this.noteEditing.set(false);
    inBackground(this.store.updateTodo(this.todo().id, { note: note === '' ? null : note }));
  }

  protected cancelNote(event: Event): void {
    event.stopPropagation();
    this.noteEditing.set(false);
  }

  protected toggleMenu(): void {
    if (this.menu() !== null) {
      this.menu.set(null);
      return;
    }
    this.menuUp.set(this.roomBelow() < MENU_HEIGHT);
    this.menu.set('main');
  }

  /** a tag of the row opens its own editor in the menu */
  protected openPanel(panel: 'due' | 'time'): void {
    this.menuUp.set(this.roomBelow() < MENU_HEIGHT);
    this.menu.set(panel);
  }

  protected openRepeat(): void {
    this.pickedDays.set(this.repeatKind() === 'days' ? [...(this.rule()?.days ?? [])] : null);
    this.menu.set('repeat');
  }

  private roomBelow(): number {
    const row = this.host.nativeElement;
    const scroller = row.closest('.pn__body');
    const bottom = scroller === null ? (row.ownerDocument.defaultView?.innerHeight ?? Infinity) : scroller.getBoundingClientRect().bottom;
    return bottom - row.getBoundingClientRect().bottom;
  }

  protected setDirection(directionId: string | null): void {
    this.menu.set(null);
    if (directionId === (this.todo().directionId ?? null)) return;
    inBackground(this.store.updateTodo(this.todo().id, { directionId }));
  }

  protected openCall(call: Call): void {
    this.callNav.open(call.id);
  }

  protected setRequester(raw: string): void {
    const trimmed = raw.trim();
    const requestedBy = trimmed === '' ? null : this.store.withMentions(trimmed);
    // a name nobody has keeps the menu open with the text
    if (requestedBy === null && trimmed !== '') return;
    this.menu.set(null);
    if (trimmed === this.typedRequester()) return;
    inBackground(this.store.updateTodo(this.todo().id, { requestedBy }));
  }

  /** a half-typed date reads as '': it must not clear the due date, only «Убрать срок» does */
  protected saveDue(field: HTMLInputElement): void {
    if (field.validity.badInput || field.value === '') return;
    this.setDue(field.value);
  }

  protected setDue(due: string | null): void {
    this.menu.set(null);
    if (due === (this.todo().due ?? null)) return;
    inBackground(this.store.updateTodo(this.todo().id, { due }));
  }

  protected postpone(): void {
    this.menu.set(null);
    inBackground(this.store.updateTodo(this.todo().id, { due: this.snooze().to, onDay: true }));
  }

  protected setOnDay(onDay: boolean): void {
    this.menu.set(null);
    if (onDay === (this.todo().onDay === true)) return;
    inBackground(this.store.updateTodo(this.todo().id, { onDay }));
  }

  /** a half-typed time reads as '': only «Убрать время» clears it */
  protected saveTime(field: HTMLInputElement): void {
    if (field.validity.badInput || field.value === '') return;
    this.setTime(field.value);
  }

  protected setTime(time: string | null): void {
    this.menu.set(null);
    if (time === (this.todo().time ?? null)) return;
    inBackground(this.store.updateTodo(this.todo().id, { time }));
  }

  /** an empty field removes the link; the server adds https:// to an address without it */
  protected saveLink(raw: string): void {
    const trimmed = raw.trim();
    this.setLink(trimmed === '' ? null : trimmed);
  }

  protected setLink(url: string | null): void {
    this.menu.set(null);
    if (url === (this.todo().url ?? null)) return;
    inBackground(this.store.updateTodo(this.todo().id, { url }));
  }

  protected pickDays(): void {
    this.pickedDays.set([...(this.rule()?.days ?? [])]);
  }

  protected toggleDay(day: RepeatDay): void {
    const picked = this.pickedDays() ?? [];
    this.pickedDays.set(picked.includes(day) ? picked.filter(d => d !== day) : [...picked, day]);
  }

  protected setRepeat(days: readonly RepeatDay[] | null): void {
    this.menu.set(null);
    this.pickedDays.set(null);
    const current = this.rule()?.days;
    if (days === null ? current === undefined : current !== undefined && sameDays(current, days)) return;
    inBackground(this.store.setTodoRepeat(this.todo().id, days === null ? null : REPEAT_DAYS.filter(day => days.includes(day))));
  }

  protected openAgentSheet(): void {
    this.menu.set(null);
    const { id, directionId } = this.todo();
    this.agentSheet.open(directionId === undefined ? { todoId: id } : { todoId: id, directionId });
  }

  protected setBackground(background: boolean): void {
    this.menu.set(null);
    inBackground(this.store.updateTodo(this.todo().id, { background }));
  }

  protected finishAgent(id: string): void {
    this.menu.set(null);
    inBackground(this.store.finishAgent(id));
  }

  protected remove(): void {
    this.menu.set(null);
    inBackground(this.store.deleteTodo(this.todo().id));
  }
}
