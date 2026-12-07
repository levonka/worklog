import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { OnDestroy } from '@angular/core';
import type { AgentRun } from '@worklog/model';
import { branchTail, isBranchName, mergeRequestUrl, ownBranches } from '@worklog/model';
import { isStaleRun, runSince, STALE_RUN_TITLE } from '../agent/run-since';
import { AgentSheet } from '../core/agent-sheet';
import { Clock } from '../core/clock';
import { WorklogStore } from '../core/worklog-store';
import { BranchesStore } from '../core/branches-store';
import { inBackground } from '../core/background';
import { ProfileStore } from '../core/profile-store';
import { LINK_ICONS } from '../core/link-icons';
import { Favicon } from '../favicon/favicon';

const COPIED_MS = 2000;

interface Row {
  name: string;
  label: string;
  child: boolean;
  mr: { id: number; url: string } | null;
  here: boolean;
  /** the server knows the branch, so it can check it out */
  switchable: boolean;
  /** «с 14:20» of the agent working on this branch */
  agentSince: string | null;
  agentStale: boolean;
}

/** «Ветка feature/APP-1_WEB-2 ⧉» and its child branches, each with its MR, «Перейти» and the agent */
@Component({
  selector: 'wl-branch-line',
  imports: [Favicon],
  templateUrl: './branch-line.html',
  styleUrl: './branch-line.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-branch-line' },
})
export class BranchLine implements OnDestroy {
  protected readonly branches = inject(BranchesStore);
  private readonly profiles = inject(ProfileStore);
  private readonly store = inject(WorklogStore);
  private readonly clock = inject(Clock);
  private readonly agentSheet = inject(AgentSheet);

  readonly branch = input.required<string>();
  readonly directionId = input.required<string>();
  /** the direction's running agent */
  readonly run = input<AgentRun | undefined>(undefined);
  /** the onboarding example: no tasks for an agent */
  readonly example = input(false);

  protected readonly copied = signal<string | null>(null);
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly rows = computed<Row[]>(() => {
    const base = this.branch();
    const state = this.branches.state();
    const found = ownBranches(base, state?.enabled === true ? (state.directions[this.directionId()] ?? []) : []);
    const run = this.run();
    const list = found.some(item => item.name === base) ? found : [{ name: base, mr: null }, ...found];
    return list.map(item => {
      const url = item.mr === null ? null : mergeRequestUrl(item.mr, this.profiles.profile());
      const child = item.name !== base;
      return {
        name: item.name,
        label: child ? `└ ${branchTail(base, item.name)}` : item.name,
        child,
        mr: item.mr === null || url === null ? null : { id: item.mr, url },
        here: state?.current === item.name,
        switchable: isBranchName(item.name) && found.some(known => known.name === item.name),
        agentSince: run?.branch === item.name ? runSince(run, this.clock.today()) : null,
        agentStale: run?.branch === item.name && isStaleRun(run, this.clock.today()),
      };
    });
  });

  ngOnDestroy(): void {
    clearTimeout(this.copiedTimer);
  }

  protected copy(name: string): void {
    inBackground(
      navigator.clipboard.writeText(name).then(() => {
        this.copied.set(name);
        clearTimeout(this.copiedTimer);
        this.copiedTimer = setTimeout(() => this.copied.set(null), COPIED_MS);
      }),
    );
  }

  protected checkout(name: string): void {
    inBackground(this.branches.checkout(name));
  }

  protected readonly staleTitle = STALE_RUN_TITLE;
  protected readonly mrIcon = LINK_ICONS.mr.icon;

  protected giveTask(branch: string): void {
    this.agentSheet.open({ directionId: this.directionId(), branch });
  }

  protected finishAgent(id: string): void {
    inBackground(this.store.finishAgent(id));
  }
}
