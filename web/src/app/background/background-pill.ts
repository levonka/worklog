import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { compareText } from '@worklog/model';
import { Clock } from '../core/clock';
import { inBackground } from '../core/background';
import { WorklogStore } from '../core/worklog-store';
import { isStaleRun, sinceLabel, STALE_RUN_TITLE } from '../agent/run-since';

interface BackgroundRow {
  kind: 'todo' | 'run';
  id: string;
  title: string;
  since: string;
  startedAt: string;
  /** an agent started on an earlier day */
  stale: boolean;
}

/** What runs on its own — todos marked «на фоне» and running agents — at the tab bar, with its bubble */
@Component({
  selector: 'wl-background-pill',
  templateUrl: './background-pill.html',
  styleUrl: './background-pill.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-background-pill', '(keydown.escape)': 'open.set(false)' },
})
export class BackgroundPill {
  private readonly store = inject(WorklogStore);
  private readonly clock = inject(Clock);

  protected readonly open = signal(false);
  protected readonly rows = computed<BackgroundRow[]>(() => {
    const today = this.clock.today();
    const todos = this.store.backgroundTodos().map(todo => ({
      kind: 'todo' as const,
      id: todo.id,
      title: this.store.plain(todo.text),
      startedAt: todo.backgroundSince ?? todo.createdAt,
      since: sinceLabel(todo.backgroundSince ?? todo.createdAt, today),
      stale: false,
    }));
    const runs = this.store.activeRuns().map(run => ({ kind: 'run' as const, id: run.id, title: run.title, startedAt: run.startedAt, since: sinceLabel(run.startedAt, today), stale: isStaleRun(run, today) }));
    return [...todos, ...runs].sort((a, b) => compareText(a.startedAt, b.startedAt));
  });

  protected readonly staleTitle = STALE_RUN_TITLE;

  constructor() {
    effect(() => {
      if (this.rows().length === 0) untracked(() => this.open.set(false));
    });
  }

  protected toggle(): void {
    this.open.update(open => !open);
  }

  protected takeOff(row: BackgroundRow): void {
    this.open.set(false);
    inBackground(row.kind === 'todo' ? this.store.updateTodo(row.id, { background: false }) : this.store.finishAgent(row.id));
  }
}
