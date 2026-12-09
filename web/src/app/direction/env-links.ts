import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import type { OnDestroy } from '@angular/core';
import type { BuildCell, Ticket } from '@worklog/model';
import { BUILD_STATE_LABELS, BUILD_STATES_RUNNING, ENV_ROW_LABELS, ENV_ROWS, envCopyText, envPlatforms, envSegments, envUrl, profileSegments, standsCopyText, storybookLinks } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { inBackground } from '../core/background';
import { messageOf } from '../core/error-message';
import { plural } from '../core/plural';
import { ProfileStore } from '../core/profile-store';

const NOTICE_MS = 2000;
const FAILURE_MS = 6000;
/** how often the builds are asked again: soon while one runs, rarely otherwise */
export const BUILDS_RUNNING_MS = 10_000;
export const BUILDS_IDLE_MS = 60_000;
const LINK_FORMS = { one: 'ссылка', few: 'ссылки', many: 'ссылок' };
const BUILD_FORMS = { one: 'сборка', few: 'сборки', many: 'сборок' };
/** no button: Jenkins is not connected for it, has no such job yet, or a build of it is queued or running */
const NOT_STARTABLE: readonly BuildCell['state'][] = ['off', 'missing', 'queued', 'building'];

interface Cell {
  segment: string;
  url: string | null;
  off: boolean;
  build: BuildCell | null;
}

interface Notice {
  text: string;
  failed: boolean;
}

const cellKey = (platform: string, segment: string): string => `${platform}\n${segment}`;

/** Stands and builds of the branch: only the segments of the tickets' Segment field, the rest on request; builds start from here when Jenkins is connected */
@Component({
  selector: 'wl-env-links',
  templateUrl: './env-links.html',
  styleUrl: './env-links.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-env-links' },
})
export class EnvLinks implements OnDestroy {
  private readonly profiles = inject(ProfileStore);
  private readonly api = inject(ApiClient);

  readonly tickets = input.required<readonly Ticket[]>();
  readonly branch = input.required<string>();

  protected readonly expanded = signal(false);
  protected readonly notice = signal<Notice | null>(null);
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly builds = signal<ReadonlyMap<string, BuildCell>>(new Map());
  private readonly starting = signal<ReadonlySet<string>>(new Set());
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  /** an answer for a branch or platforms no longer shown is dropped */
  private generation = 0;
  private destroyed = false;

  private readonly profile = this.profiles.profile;
  private readonly allSegments = computed(() => profileSegments(this.profile()));
  private readonly platforms = computed(() => envPlatforms(this.tickets(), this.profile()), { equal: (a, b) => a.join('\n') === b.join('\n') });
  private readonly segmentsOf = computed(() => this.platforms().map(platform => ({ platform, segments: envSegments(this.tickets(), platform, this.profile()) })));
  private readonly folded = computed(() => this.allSegments().filter(segment => this.segmentsOf().some(group => group.segments.includes(segment))));
  /** each platform's segments as the table shows them now */
  private readonly shownSegments = computed(() => this.segmentsOf().map(({ platform, segments }) => ({ platform, segments: this.expanded() ? this.allSegments() : segments })));

  protected readonly hidden = computed(() => this.allSegments().filter(segment => !this.folded().includes(segment)));
  protected readonly columns = computed<readonly string[]>(() => (this.expanded() ? this.allSegments() : this.folded()));
  protected readonly groups = computed(() =>
    this.segmentsOf().map(({ platform, segments }) => ({
      platform,
      rows: ENV_ROWS.filter(row => this.allSegments().some(segment => envUrl(platform, row, segment, this.branch(), this.profile()) !== null)).map(row => ({
        row,
        label: ENV_ROW_LABELS[row],
        cells: this.columns().map<Cell>(segment => {
          const own = segments.includes(segment);
          const url = own || this.expanded() ? envUrl(platform, row, segment, this.branch(), this.profile()) : null;
          return { segment, url, off: !own, build: row === 'build' && url !== null ? (this.builds().get(cellKey(platform, segment)) ?? null) : null };
        }),
      })),
    })),
  );
  protected readonly storybook = computed(() => storybookLinks(this.branch(), this.profile()));
  protected readonly standsText = computed(() => standsCopyText(this.shownSegments(), this.branch(), this.profile()));
  protected readonly standsLabel = computed(() => `Стенды ${this.shownSegments().map(group => group.platform).join(' + ')}`);
  /** Jenkins knows at least one build here: the table gets the run buttons */
  protected readonly buildsOn = computed(() => [...this.builds().values()].some(cell => cell.state !== 'off'));
  /** the shown build cells that can start now */
  protected readonly startable = computed(() =>
    this.shownSegments().flatMap(({ platform, segments }) =>
      segments.flatMap(segment => {
        const cell = this.builds().get(cellKey(platform, segment));
        return cell === undefined || !this.canStart(cell) ? [] : [{ platform, segment }];
      }),
    ),
  );

  constructor() {
    effect(() => {
      const branch = this.branch();
      const platforms = this.platforms();
      untracked(() => this.watch(branch, platforms));
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.noticeTimer);
    clearTimeout(this.pollTimer);
  }

  protected copy(platform: string): void {
    const segments = this.shownSegments().find(group => group.platform === platform)?.segments ?? [];
    const count = ENV_ROWS.flatMap(row => segments.flatMap(segment => envUrl(platform, row, segment, this.branch(), this.profile()) ?? [])).length;
    this.copyText(envCopyText(platform, segments, this.branch(), this.profile()), `Скопировано: ${platform}, ${count} ${plural(count, LINK_FORMS)}`);
  }

  protected copyStands(): void {
    const count = this.shownSegments().flatMap(({ platform, segments }) => segments.flatMap(segment => envUrl(platform, 'stand', segment, this.branch(), this.profile()) ?? [])).length;
    this.copyText(this.standsText(), `Скопировано: стенды, ${count} ${plural(count, LINK_FORMS)}`);
  }

  protected canStart(cell: BuildCell): boolean {
    return !NOT_STARTABLE.includes(cell.state) && !this.starting().has(cellKey(cell.platform, cell.segment));
  }

  protected running(cell: BuildCell): boolean {
    return BUILD_STATES_RUNNING.includes(cell.state) || this.starting().has(cellKey(cell.platform, cell.segment));
  }

  protected buildTitle(cell: BuildCell): string {
    const head = cell.number === undefined ? 'Сборка' : `Сборка #${cell.number}`;
    return cell.detail === undefined ? `${head}: ${BUILD_STATE_LABELS[cell.state]}` : `${head}: ${BUILD_STATE_LABELS[cell.state]} — ${cell.detail}`;
  }

  protected async start(cells: readonly { platform: string; segment: string }[]): Promise<void> {
    const keys = cells.map(cell => cellKey(cell.platform, cell.segment));
    if (keys.length === 0) return;
    const generation = this.generation;
    this.starting.update(set => new Set([...set, ...keys]));
    try {
      const answer = await firstValueFrom(this.api.startBuilds(this.branch(), cells));
      if (generation !== this.generation) return;
      this.merge(answer.cells);
      const queued = answer.cells.filter(cell => cell.state === 'queued').length;
      const failed = answer.cells.filter(cell => cell.state !== 'queued');
      if (failed.length === 0) this.show({ text: `Запущено: ${queued} ${plural(queued, BUILD_FORMS)}`, failed: false });
      else this.show({ text: failed.map(cell => `${cell.platform} ${cell.segment}: ${cell.detail ?? BUILD_STATE_LABELS[cell.state]}`).join('; '), failed: true });
    } catch (error) {
      this.show({ text: messageOf(error, 'Сборка не запустилась'), failed: true });
    } finally {
      this.starting.update(set => new Set([...set].filter(key => !keys.includes(key))));
      this.schedule(BUILDS_RUNNING_MS);
    }
  }

  private watch(branch: string, platforms: readonly string[]): void {
    this.generation++;
    this.builds.set(new Map());
    clearTimeout(this.pollTimer);
    if (platforms.length > 0) inBackground(this.refresh(branch, platforms, this.generation));
  }

  private async refresh(branch: string, platforms: readonly string[], generation: number): Promise<void> {
    let delay = BUILDS_IDLE_MS;
    try {
      const answer = await firstValueFrom(this.api.builds(branch, platforms));
      if (generation !== this.generation) return;
      this.builds.set(new Map(answer.cells.map(cell => [cellKey(cell.platform, cell.segment), cell])));
      // nothing to watch without Jenkins: the table is asked again when the direction is opened anew
      if (answer.cells.every(cell => cell.state === 'off')) return;
      if (answer.cells.some(cell => BUILD_STATES_RUNNING.includes(cell.state))) delay = BUILDS_RUNNING_MS;
    } catch {
      if (generation !== this.generation) return;
    }
    this.schedule(delay);
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.pollTimer);
    if (this.destroyed) return;
    const generation = this.generation;
    this.pollTimer = setTimeout(() => inBackground(this.refresh(this.branch(), this.platforms(), generation)), delayMs);
  }

  private merge(cells: readonly BuildCell[]): void {
    this.builds.update(map => new Map([...map, ...cells.map((cell): [string, BuildCell] => [cellKey(cell.platform, cell.segment), cell])]));
  }

  private copyText(text: string, message: string): void {
    inBackground(navigator.clipboard.writeText(text).then(() => this.show({ text: message, failed: false })));
  }

  private show(notice: Notice): void {
    this.notice.set(notice);
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.notice.set(null), notice.failed ? FAILURE_MS : NOTICE_MS);
  }
}
