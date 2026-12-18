import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { Direction, Link } from '@worklog/model';
import { directionBranch, mergeRequestUrl, ownBranches, sameMergeRequest, withScheme } from '@worklog/model';
import { BranchesStore } from '../core/branches-store';
import { ProfileStore } from '../core/profile-store';
import { LINK_ICONS } from '../core/link-icons';
import { WorklogStore } from '../core/worklog-store';
import { Favicon } from '../favicon/favicon';
import { LinkDescription } from '../link-description/link-description';
import { clearUntilFailed } from '../core/clear-until-failed';
import { inBackground } from '../core/background';

type ShownLink = Link & { icon: string; label: string };

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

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
    const base = directionBranch(direction, this.profiles.profile());
    const state = this.branches.state();
    const profile = this.profiles.profile();
    if (base === null || state?.enabled !== true) return [];
    return ownBranches(base, state.directions[direction.id] ?? []).flatMap(branch => (branch.mr === null ? [] : (mergeRequestUrl(branch.mr, profile) ?? [])));
  });
  protected readonly links = computed(() =>
    this.direction()
      .links.filter(link => !this.atBranches().some(url => sameMergeRequest(link.url, url)))
      .map(link => ({ ...link, ...LINK_ICONS[link.kind] })),
  );
  /** links of one site together, in the order the first of each was added; a group of one has no heading */
  protected readonly groups = computed(() => {
    const groups: { site: string; label: string; links: ShownLink[] }[] = [];
    for (const link of this.links()) {
      const site = siteOf(link.url);
      const group = groups.find(other => other.site === site);
      if (group === undefined) groups.push({ site, label: '', links: [link] });
      else group.links.push(link);
    }
    for (const group of groups) {
      const kinds = new Set(group.links.map(link => link.kind));
      const [kind] = kinds;
      group.label = kinds.size === 1 && kind !== undefined && kind !== 'other' ? LINK_ICONS[kind].label : group.site;
    }
    return groups;
  });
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
