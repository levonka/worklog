import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import type { CdkDragDrop, CdkDragMove } from '@angular/cdk/drag-drop';
import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Todo, TodoInputKind, TodoInputPart } from '@worklog/model';
import { parseTodoInput } from '@worklog/model';
import type { NewTodo } from '../core/api';
import { Clock } from '../core/clock';
import { DragCancel } from '../core/drag-cancel';
import { attributeAt, DropHint } from '../core/drop-hint';
import { revealRows } from '../core/reveal';
import { WorklogStore } from '../core/worklog-store';
import { dueOf, hostOf, TodoRow } from './todo-row';
import { inBackground } from '../core/background';
import { clearUntilFailed } from '../core/clear-until-failed';
import { MentionPicker } from '../colleagues/mention-picker';

@Component({
  selector: 'wl-todo-list',
  imports: [CdkDropList, CdkDrag, TodoRow, MentionPicker],
  templateUrl: './todo-list.html',
  styleUrl: './todo-list.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-todo-list' },
})
export class TodoList {
  private readonly store = inject(WorklogStore);
  private readonly document = inject(DOCUMENT);
  private readonly clock = inject(Clock);
  protected readonly dropHint = inject(DropHint);
  protected readonly dragCancel = inject(DragCancel);

  /** shows only this direction's todos and links new ones to it */
  readonly directionId = input<string>();

  protected readonly todos = computed(() => this.ofDirection(this.store.nowTodos()));
  protected readonly soon = computed(() => this.ofDirection(this.store.soonTodos()));
  protected readonly later = computed(() => this.ofDirection(this.store.laterTodos()));
  protected readonly laterExpanded = signal(false);
  protected readonly doneToday = computed(() => this.ofDirection(this.store.doneToday()));
  protected readonly doneExpanded = signal(true);
  /** done repeating todos — mail, the daily — fold into one «рутина» line when there are two or more */
  protected readonly doneRoutine = computed(() => {
    const routine = this.doneToday().filter(todo => todo.repeatId !== undefined);
    return routine.length > 1 ? routine : [];
  });
  protected readonly doneTasks = computed(() => this.doneToday().filter(todo => !this.doneRoutine().includes(todo)));
  protected readonly routineExpanded = signal(false);
  protected readonly routineNames = computed(() => this.doneRoutine().map(todo => this.store.plain(todo.text)).join(', '));
  /** what the new-todo field holds, and the kinds of pieces the user told not to read */
  protected readonly draft = signal('');
  protected readonly skipped = signal<TodoInputKind[]>([]);
  protected readonly parsed = computed(() => parseTodoInput(this.draft(), this.clock.today(), this.skipped()));
  protected readonly chips = computed(() => this.parsed().parts.map(part => ({ kind: part.kind, label: this.chipLabel(part) })));

  constructor() {
    revealRows('todo', id => this.unfold(id), () => this.directionId() === undefined);
  }

  private unfold(id: string): void {
    const holds = (todos: Todo[]): boolean => todos.some(todo => todo.id === id);
    if (holds(this.later())) this.laterExpanded.set(true);
    if (holds(this.doneToday())) this.doneExpanded.set(true);
    if (holds(this.doneRoutine())) this.routineExpanded.set(true);
  }

  protected add(field: HTMLInputElement): void {
    if (field.value.trim() === '') return;
    const { text: typed, fields } = parseTodoInput(field.value, this.clock.today(), this.skipped());
    const text = this.store.withMentions(typed);
    const requestedBy = fields.requestedBy === undefined ? undefined : this.store.withMentions(fields.requestedBy);
    if (text === null || requestedBy === null) return;
    const directionId = this.directionId();
    const body: NewTodo = { text, ...fields, ...(requestedBy === undefined ? {} : { requestedBy }), ...(directionId === undefined ? {} : { directionId }) };
    const request = this.store.addTodo(body);
    clearUntilFailed([field], request);
    this.draft.set('');
    this.skipped.set([]);
    // the text given back after a failure gets its pieces again
    request.catch(() => this.draft.set(field.value));
  }

  /** an emptied field reads every kind of piece again */
  protected typed(value: string): void {
    this.draft.set(value);
    if (value.trim() === '') this.skipped.set([]);
  }

  protected skip(kind: TodoInputKind): void {
    this.skipped.update(kinds => [...kinds, kind]);
  }

  private chipLabel(part: TodoInputPart): string {
    switch (part.kind) {
      case 'due':
        return `срок: ${part.onDay ? '' : 'до '}${dueOf(part.value, this.clock.today()).label}`;
      case 'time':
        return part.value;
      case 'requestedBy':
        return `от ${part.value}`;
      case 'url':
        return `↗ ${hostOf(part.value)}`;
    }
  }

  protected todoMoved(todo: Todo, event: Pick<CdkDragMove, 'pointerPosition'>): void {
    const directionId = attributeAt(this.document, event.pointerPosition.x, event.pointerPosition.y, 'data-direction-id');
    this.dropHint.show(directionId === null || directionId === todo.directionId ? null : { kind: 'direction', directionId });
  }

  protected dropped(event: CdkDragDrop<unknown, unknown, string>): void {
    if (this.dragCancel.consume()) return;
    const id = event.item.data;
    if (!event.isPointerOverContainer) {
      this.linkToCardAt(id, event.dropPoint.x, event.dropPoint.y);
      return;
    }
    // the list may show only some todos while the server orders all of them: take the place of the todo dropped onto
    const target = this.todos().at(event.currentIndex);
    if (event.previousIndex === event.currentIndex || target === undefined) return;
    inBackground(this.store.moveTodo(id, this.store.state().todos.indexOf(target)));
  }

  private linkToCardAt(id: string, x: number, y: number): void {
    const directionId = attributeAt(this.document, x, y, 'data-direction-id');
    if (directionId === null || this.store.state().todos.find(todo => todo.id === id)?.directionId === directionId) return;
    inBackground(this.store.updateTodo(id, { directionId }));
  }

  private ofDirection(todos: Todo[]): Todo[] {
    const directionId = this.directionId();
    return directionId === undefined ? todos : todos.filter(todo => todo.directionId === directionId);
  }
}
