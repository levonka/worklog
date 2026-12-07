import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Direction } from '@worklog/model';
import { checklistItems, checklistsFor, STATUS_LABELS } from '@worklog/model';
import { inBackground } from '../core/background';
import { WorklogStore } from '../core/worklog-store';
import { MentionText } from '../colleagues/mention-text';

interface ChecklistItem {
  text: string;
  added: boolean;
}

/** The checklist notes for the direction's next stage: a line with the count, open — the items, each can become a todo */
@Component({
  selector: 'wl-stage-checklist',
  imports: [MentionText],
  templateUrl: './stage-checklist.html',
  styleUrl: './stage-checklist.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-stage-checklist' },
})
export class StageChecklist {
  private readonly store = inject(WorklogStore);

  readonly direction = input.required<Direction>();

  /** the open checklists, by note id */
  protected readonly open = signal<readonly string[]>([]);
  protected readonly lists = computed(() => {
    const direction = this.direction();
    const state = this.store.state();
    const known = new Set(state.todos.filter(todo => todo.directionId === direction.id).map(todo => this.key(todo.text)));
    return checklistsFor(direction, state.notes).map(note => {
      const items: ChecklistItem[] = checklistItems(note.body).map(text => ({ text, added: known.has(this.key(text)) }));
      return {
        note,
        stage: note.beforeStage === undefined ? '' : STATUS_LABELS[note.beforeStage],
        items,
        added: items.filter(item => item.added).length,
        missing: items.filter(item => !item.added).map(item => item.text),
      };
    });
  });

  protected toggle(id: string): void {
    this.open.update(open => (open.includes(id) ? open.filter(other => other !== id) : [...open, id]));
  }

  protected add(text: string): void {
    inBackground(this.store.addTodo({ text, directionId: this.direction().id }));
  }

  protected addAll(texts: readonly string[]): void {
    const directionId = this.direction().id;
    inBackground(
      (async () => {
        for (const text of texts) await this.store.addTodo({ text, directionId });
      })(),
    );
  }

  private key(text: string): string {
    return this.store.plain(text).trim().toLocaleLowerCase('ru');
  }
}
