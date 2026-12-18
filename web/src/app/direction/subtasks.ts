import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Ticket } from '@worklog/model';
import { ticketFromKey } from '@worklog/model';
import { ProfileStore } from '../core/profile-store';
import { plural } from '../core/plural';
import { JiraStatus } from './jira-status';

/** A ticket's Jira sub-tasks: open ones shown, resolved ones folded */
@Component({
  selector: 'wl-subtasks',
  imports: [JiraStatus],
  templateUrl: './subtasks.html',
  styleUrl: './subtasks.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-subtasks' },
})
export class Subtasks {
  private readonly profiles = inject(ProfileStore);

  readonly ticket = input.required<Ticket>();

  protected readonly unfolded = signal(false);
  private readonly all = computed(() => (this.ticket().jira?.subtasks ?? []).map(subtask => ({ ...subtask, url: ticketFromKey(subtask.key, this.profiles.profile()).url })));
  private readonly doneCount = computed(() => this.all().filter(subtask => subtask.done).length);
  protected readonly shown = computed(() => [...this.all().filter(subtask => !subtask.done), ...(this.unfolded() ? this.all().filter(subtask => subtask.done) : [])]);
  protected readonly toggleText = computed(() => {
    if (this.unfolded()) return 'свернуть';
    const count = this.doneCount();
    return `ещё ${count} ${plural(count, { one: 'решённая', few: 'решённые', many: 'решённых' })} ▸`;
  });
  protected readonly hasDone = computed(() => this.doneCount() > 0);
}
