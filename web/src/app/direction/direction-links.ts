import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Direction } from '@worklog/model';
import { directionBranch, mergeRequestNumber, ownBranches, withScheme } from '@worklog/model';
import { BranchesStore } from '../core/branches-store';
import { ProfileStore } from '../core/profile-store';
import { LINK_ICONS } from '../core/link-icons';
import { WorklogStore } from '../core/worklog-store';
import { Favicon } from '../favicon/favicon';
import { LinkDescription } from '../link-description/link-description';
import { clearUntilFailed } from '../core/clear-until-failed';
import { inBackground } from '../core/background';

/** The direction's links with their kind icons and descriptions, and the «url [название]» form; an MR of a found branch stands at the branch */
@Component({
  selector: 'wl-direction-links',
  imports: [Favicon, LinkDescription],
  templateUrl: './direction-links.html',
  styleUrl: './direction-links.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-direction-links' },
})
export class DirectionLinks {
  private readonly store = inject(WorklogStore);
  private readonly branches = inject(BranchesStore);
  private readonly profiles = inject(ProfileStore);

  readonly direction = input.required<Direction>();

  private readonly atBranches = computed(() => {
    const direction = this.direction();
    const base = directionBranch(direction.tickets, this.profiles.profile());
    const state = this.branches.state();
    if (base === null || state?.enabled !== true) return new Set<number>();
    return new Set(ownBranches(base, state.directions[direction.id] ?? []).flatMap(branch => branch.mr ?? []));
  });
  protected readonly links = computed(() =>
    this.direction()
      .links.filter(link => {
        const id = mergeRequestNumber(link.url);
        return id === null || !this.atBranches().has(id);
      })
      .map(link => ({ ...link, ...LINK_ICONS[link.kind] })),
  );
  /** the link whose description field is open */
  protected readonly editingUrl = signal<string | null>(null);

  protected add(urlField: HTMLInputElement, titleField: HTMLInputElement): void {
    const url = urlField.value.trim();
    if (url === '') return;
    const title = titleField.value.trim();
    const link = title === '' ? { url: withScheme(url) } : { url: withScheme(url), title };
    clearUntilFailed([urlField, titleField], this.store.addLink(this.direction().id, link));
  }

  protected saveDescription(url: string, text: string): void {
    this.editingUrl.set(null);
    inBackground(this.store.setLinkDescription(this.direction().id, url, text === '' ? null : text));
  }

  protected remove(url: string): void {
    inBackground(this.store.removeLink(this.direction().id, url));
  }
}
