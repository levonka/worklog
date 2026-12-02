import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, Injector, input, signal } from '@angular/core';
import type { Call, CallFrame } from '@worklog/model';
import { callSeries, callTitle, formatTimecode, isCallUnread, transcriptLineAt, transcriptLines } from '@worklog/model';
import { inBackground } from '../core/background';
import { CallNav } from '../core/call-nav';
import { messageOf } from '../core/error-message';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { Mention } from '../colleagues/mention';
import { MentionText } from '../colleagues/mention-text';
import { FrameViewer } from './frame-viewer';

const CARD_TABS = ['summary', 'transcript', 'frames'] as const;
type CardTab = (typeof CARD_TABS)[number];

const WEEKDAY = new Intl.DateTimeFormat('ru', { weekday: 'short' });
const DAY = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' });

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** «пт 27 ноября, 11:10 · 1 ч 54 мин» */
export function callWhen(call: Pick<Call, 'startedAt' | 'durationMin'>): string {
  const d = new Date(call.startedAt);
  const at = `${WEEKDAY.format(d)} ${DAY.format(d)}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (call.durationMin === undefined) return at;
  const hours = Math.floor(call.durationMin / 60);
  const minutes = call.durationMin % 60;
  const length = hours === 0 ? `${minutes} мин` : minutes === 0 ? `${hours} ч` : `${hours} ч ${minutes} мин`;
  return `${at} · ${length}`;
}

/** One call in full: the summary blocks, the transcript and the frames; the same card on every screen */
@Component({
  selector: 'wl-call-card',
  imports: [Mention, MentionText, FrameViewer],
  templateUrl: './call-card.html',
  styleUrl: './call-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-call-card' },
})
export class CallCard {
  protected readonly store = inject(WorklogStore);
  private readonly nav = inject(CallNav);
  private readonly tabs = inject(TabsStore);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly call = input.required<Call>();

  protected readonly tab = signal<CardTab>('summary');
  protected readonly transcript = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly highlighted = signal<number | null>(null);
  protected readonly viewing = signal<CallFrame | null>(null);

  protected readonly timecode = formatTimecode;
  protected readonly title = computed(() => callTitle(this.call(), this.store.state().colleagues));
  protected readonly when = computed(() => callWhen(this.call()));
  protected readonly unread = computed(() => isCallUnread(this.call()));
  protected readonly series = computed(() => callSeries(this.store.state().calls, this.call()));
  protected readonly people = computed(() => this.call().participantIds.map(id => ({ id, name: this.store.colleagueById(id)?.name ?? 'коллега удалён' })));
  protected readonly directions = computed(() =>
    this.call()
      .directionIds.map(id => this.store.directionById(id))
      .filter(direction => direction !== undefined)
      .map(direction => ({ id: direction.id, title: direction.title })),
  );
  protected readonly hasTranscript = computed(() => (this.call().transcriptChars ?? this.call().transcript.length) > 0);
  protected readonly cardTabs = computed(() => {
    const shown = CARD_TABS.filter(tab => tab === 'summary' || (tab === 'transcript' ? this.hasTranscript() : this.call().frames.length > 0));
    return shown.length > 1 ? shown : [];
  });
  protected readonly lines = computed(() => transcriptLines(this.transcript() ?? ''));
  protected readonly promises = computed(() =>
    this.call().promises.map(promise => ({
      promise,
      who: promise.colleagueId === undefined ? null : { id: promise.colleagueId, name: this.store.colleagueById(promise.colleagueId)?.name ?? 'коллега удалён' },
    })),
  );

  protected tabLabel(tab: CardTab): string {
    if (tab === 'summary') return 'Конспект';
    if (tab === 'transcript') return 'Расшифровка';
    return `Кадры · ${this.call().frames.length}`;
  }

  protected showTab(tab: CardTab): void {
    this.tab.set(tab);
    if (tab === 'transcript') inBackground(this.loadTranscript());
  }

  protected markRead(): void {
    inBackground(this.store.setCallRead(this.call().id, true));
  }

  protected setDone(promiseId: string, done: boolean): void {
    inBackground(this.store.setCallPromiseDone(this.call().id, promiseId, done));
  }

  protected openCall(id: string): void {
    this.nav.open(id);
  }

  protected openDirection(id: string): void {
    this.tabs.openTab(`direction:${id}`);
  }

  protected openRecording(): void {
    this.error.set(null);
    this.store.openRecording(this.call().id).catch((error: unknown) => this.error.set(messageOf(error, 'Не удалось открыть запись')));
  }

  protected remove(): void {
    inBackground(this.store.deleteCall(this.call().id));
  }

  /** a frame whose file is gone keeps only its caption */
  protected hideBroken(event: Event): void {
    if (event.target instanceof HTMLImageElement) event.target.hidden = true;
  }

  protected frameSrc(frame: CallFrame): string {
    return this.store.frameUrl(this.call().id, frame.file);
  }

  /** the transcript at the moment of a topic: the last line said by then */
  protected async jumpTo(seconds: number): Promise<void> {
    this.tab.set('transcript');
    await this.loadTranscript();
    const index = transcriptLineAt(this.lines(), seconds);
    this.highlighted.set(index < 0 ? null : index);
    afterNextRender(() => this.host.nativeElement.querySelector('.ccd__line_on')?.scrollIntoView?.({ block: 'center' }), { injector: this.injector });
  }

  private async loadTranscript(): Promise<void> {
    if (this.transcript() !== null || this.loading()) return;
    this.loading.set(true);
    this.error.set(null);
    try {
      this.transcript.set(await this.store.transcript(this.call().id));
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось загрузить расшифровку'));
    } finally {
      this.loading.set(false);
    }
  }
}
