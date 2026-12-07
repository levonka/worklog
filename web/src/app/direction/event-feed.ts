import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { Agreement, Call, Direction, WorkEvent } from '@worklog/model';
import { Clock, daysBetween } from '../core/clock';
import { WorklogStore } from '../core/worklog-store';
import { clearUntilFailed } from '../core/clear-until-failed';
import { MentionText } from '../colleagues/mention-text';
import { CallItem } from '../colleagues/call-item';
import { Mention } from '../colleagues/mention';
import { inBackground } from '../core/background';
import { MentionPicker } from '../colleagues/mention-picker';
import { mergedStatusEvents } from './status-lines';

const TIME_FORMAT = new Intl.DateTimeFormat('ru', { hour: '2-digit', minute: '2-digit' });
const DATE_FORMAT = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'short' });

/** an agreement has a day, not a time: «сегодня», «вчера», «2 нояб» */
function dayOf(at: string, today: Date): string {
  const days = daysBetween(new Date(at), today);
  if (days === 0) return 'сегодня';
  return days === 1 ? 'вчера' : DATE_FORMAT.format(new Date(at)).replace(/\.$/, '');
}

/** «сегодня 14:20», «вчера», «2 нояб» */
function timeOf(at: string, today: Date): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const days = daysBetween(date, today);
  if (days === 0) return `сегодня ${TIME_FORMAT.format(date)}`;
  if (days === 1) return 'вчера';
  return DATE_FORMAT.format(date).replace(/\.$/, '');
}

type FeedItem =
  | { kind: 'event'; key: string; at: string; time: string; event: WorkEvent }
  | { kind: 'call'; key: string; at: string; time: string; call: Call }
  | { kind: 'agreement'; key: string; at: string; time: string; agreement: Agreement };

/** The «Что произошло?» field over the direction's events, calls and agreements, newest first */
@Component({
  selector: 'wl-event-feed',
  imports: [MentionText, MentionPicker, CallItem, Mention],
  templateUrl: './event-feed.html',
  styleUrl: './event-feed.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-event-feed' },
})
export class EventFeed {
  private readonly store = inject(WorklogStore);
  private readonly clock = inject(Clock);

  readonly direction = input.required<Direction>();

  /** events, calls and agreements of the direction, newest first */
  protected readonly items = computed<FeedItem[]>(() => {
    const today = this.clock.today();
    const id = this.direction().id;
    const state = this.store.state();
    const items: FeedItem[] = [
      ...mergedStatusEvents(this.direction().events).map(event => ({ kind: 'event' as const, key: `e:${event.id}`, at: event.at, time: timeOf(event.at, today), event })),
      ...state.calls.filter(call => call.directionIds.includes(id)).map(call => ({ kind: 'call' as const, key: `c:${call.id}`, at: call.startedAt, time: '', call })),
      ...state.agreements
        .filter(agreement => agreement.directionId === id)
        .map(agreement => ({ kind: 'agreement' as const, key: `a:${agreement.id}`, at: new Date(`${agreement.date}T12:00:00`).toISOString(), time: dayOf(`${agreement.date}T12:00:00`, today), agreement })),
    ];
    return items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  });

  protected nameOf(id: string): string {
    return this.store.colleagueById(id)?.name ?? 'коллега удалён';
  }

  protected removeAgreement(id: string): void {
    inBackground(this.store.deleteAgreement(id));
  }

  protected add(field: HTMLInputElement): void {
    const typed = field.value.trim();
    const text = typed === '' ? null : this.store.withMentions(typed);
    if (text !== null) clearUntilFailed([field], this.store.addEvent(this.direction().id, text));
  }
}
