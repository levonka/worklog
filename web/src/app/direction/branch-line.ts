import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { OnDestroy } from '@angular/core';
import { branchTail, isChildBranch, mergeRequestUrl } from '@worklog/model';
import { BranchesStore } from '../core/branches-store';
import { inBackground } from '../core/background';
import { ProfileStore } from '../core/profile-store';

const COPIED_MS = 2000;

interface Row {
  name: string;
  label: string;
  child: boolean;
  mr: { id: number; url: string } | null;
  here: boolean;
  /** the server knows the branch, so it can check it out */
  switchable: boolean;
}

/** «Ветка feature/APP-1_WEB-2 ⧉» and its child branches, each with its MR and «Перейти» */
@Component({
  selector: 'wl-branch-line',
  templateUrl: './branch-line.html',
  styleUrl: './branch-line.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-branch-line' },
})
export class BranchLine implements OnDestroy {
  protected readonly branches = inject(BranchesStore);
  private readonly profiles = inject(ProfileStore);

  readonly branch = input.required<string>();
  readonly directionId = input.required<string>();

  protected readonly copied = signal<string | null>(null);
  private copiedTimer: ReturnType<typeof setTimeout> | undefined;

  protected readonly rows = computed<Row[]>(() => {
    const base = this.branch();
    const state = this.branches.state();
    // until the next scan after a change of tickets the server may still hold the old base's branches
    const found = (state?.enabled === true ? (state.directions[this.directionId()] ?? []) : []).filter(item => item.name === base || isChildBranch(base, item.name));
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
        switchable: found.some(known => known.name === item.name),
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
}
