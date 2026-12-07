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

  /** items being added right now: a second click does not add them twice */
  protected readonly adding = signal<readonly string[]>([]);
  /** the open checklists, by note id */
  protected readonly open = signal<readonly string[]>([]);
  protected readonly lists = computed(() => {
    const direction = this.direction();
    const state = this.store.state();
    const known = new Set(state.todos.filter(todo => todo.directionId === direction.id).map(todo => this.key(todo.text)));
    const lists = checklistsFor(direction, state.notes).map(note => {
      const seen = new Set<string>();
      const items: ChecklistItem[] = [];
      for (const text of checklistItems(note.body)) {
        if (seen.has(this.key(text))) continue;
        seen.add(this.key(text));
        items.push({ text, added: known.has(this.key(text)) });
      }
      return {
        note,
        stage: note.beforeStage === undefined ? '' : STATUS_LABELS[note.beforeStage],
        items,
        added: items.filter(item => item.added).length,
        missing: items.filter(item => !item.added).map(item => item.text),
      };
    });
    return lists.filter(list => list.items.length > 0);
  });

  protected toggle(id: string): void {
    this.open.update(open => (open.includes(id) ? open.filter(other => other !== id) : [...open, id]));
  }

  protected add(text: string): void {
    this.addEach([text]);
  }

  protected addAll(texts: readonly string[]): void {
    this.addEach(texts);
  }

  private addEach(texts: readonly string[]): void {
    const directionId = this.direction().id;
    const fresh = texts.filter(text => !this.adding().includes(text));
    if (fresh.length === 0) return;
    this.adding.update(adding => [...adding, ...fresh]);
    inBackground(
      (async () => {
        try {
          for (const text of fresh) await this.store.addTodo({ text, directionId });
        } finally {
          this.adding.update(adding => adding.filter(text => !fresh.includes(text)));
        }
      })(),
    );
  }

  private key(text: string): string {
    return this.store.plain(text).trim().toLocaleLowerCase('ru');
  }
}
