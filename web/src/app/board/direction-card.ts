import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import type { AgentRun, Direction } from '@worklog/model';
import { directionStage, isExample, markOf, STATUS_LABELS, waitingSince } from '@worklog/model';
import { isStaleRun, runSince, STALE_RUN_TITLE } from '../agent/run-since';
import { Clock, daysBetween } from '../core/clock';
import { DropHint } from '../core/drop-hint';
import { LINK_ICONS } from '../core/link-icons';
import { plural } from '../core/plural';
import type { TodoStats } from '../core/worklog-store';
import { WorklogStore } from '../core/worklog-store';
import { Favicon } from '../favicon/favicon';
import { Tooltip } from '../tooltip/tooltip';
import { MentionText } from '../colleagues/mention-text';

@Component({
  selector: 'wl-direction-card',
  imports: [Favicon, Tooltip, MentionText],
  templateUrl: './direction-card.html',
  styleUrl: './direction-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-direction-card',
    '[attr.data-direction-id]': 'direction().id',
    '[class.wl-direction-card_target]': 'targeted()',
    tabindex: '0',
    role: 'button',
    '(click)': 'opened.emit()',
    '(keydown.enter)': 'opened.emit()',
  },
})
export class DirectionCard {
  private readonly clock = inject(Clock);
  private readonly dropHint = inject(DropHint);
  private readonly store = inject(WorklogStore);

  readonly direction = input.required<Direction>();
  readonly stats = input<TodoStats>();
  /** the agent working on it */
  readonly run = input<AgentRun>();
  readonly opened = output();

  /** a dragged todo would be linked to it */
  protected readonly targeted = computed(() => {
    const target = this.dropHint.target();
    return target?.kind === 'direction' && target.directionId === this.direction().id;
  });
  protected readonly example = computed(() => isExample(this.direction()));
  protected readonly links = computed(() => this.direction().links.map(link => ({ ...link, icon: LINK_ICONS[link.kind].icon })));
  protected readonly waitingFor = computed(() => {
    const direction = this.direction();
    return direction.status === 'waiting' ? (direction.waitingFor ?? '') : '';
  });
  /** whole days in «Жду» */
  protected readonly waitDays = computed(() => {
    const direction = this.direction();
    return direction.status === 'waiting' ? Math.max(0, daysBetween(new Date(waitingSince(direction)), this.clock.today())) : 0;
  });
  protected readonly waitLabel = computed(() => {
    const days = this.waitDays();
    return days === 0 ? 'жду' : `жду ${days} ${plural(days, { one: 'день', few: 'дня', many: 'дней' })}`;
  });
  /** the whole text, which the card cuts at three lines */
  protected readonly waitTitle = computed(() => {
    const who = this.waitingFor();
    const text = who === '' ? this.waitLabel() : `${this.waitLabel()}: ${this.store.plain(who)}`;
    return this.waitDays() >= 7 ? `${text}. Ждёте неделю и больше — пора напомнить` : text;
  });
  /** under a mark the column does not tell the stage */
  protected readonly stage = computed(() => {
    const direction = this.direction();
    return markOf(direction.status) === null ? '' : STATUS_LABELS[directionStage(direction)];
  });
  protected readonly agent = computed(() => {
    const run = this.run();
    if (run === undefined) return '';
    return `✦ агент ${isStaleRun(run, this.clock.today()) ? 'запущен' : 'работает'} · ${runSince(run, this.clock.today())}`;
  });
  protected readonly agentStale = computed(() => {
    const run = this.run();
    return run !== undefined && isStaleRun(run, this.clock.today());
  });
  protected readonly staleTitle = STALE_RUN_TITLE;
  protected readonly background = computed(() => (this.stats()?.background ?? 0) > 0);
  protected readonly badge = computed(() => {
    const stats = this.stats();
    if (stats === undefined || stats.count === 0) return '';
    const count = `${stats.count} ${plural(stats.count, { one: 'дело', few: 'дела', many: 'дел' })}`;
    return stats.requesters.length === 0 ? count : `${count} · от ${stats.requesters.map(who => this.store.plain(who)).join(', ')}`;
  });
}
