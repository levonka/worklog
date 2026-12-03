import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, Injector, input, output, signal } from '@angular/core';
import type { Call, CallFrame } from '@worklog/model';
import { callSeries, callTitle, formatPromiseLine, formatTimecode, formatTopicLine, isCallUnread, parsePromiseLine, parseTopicLine, transcriptLineAt, transcriptLines, transcriptParagraphs } from '@worklog/model';
import type { CallChange } from '../core/api';
import { inBackground } from '../core/background';
import { CallNav } from '../core/call-nav';
import { messageOf } from '../core/error-message';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { Mention } from '../colleagues/mention';
import { MentionPicker } from '../colleagues/mention-picker';
import { MentionText } from '../colleagues/mention-text';
import { FrameViewer } from './frame-viewer';

const CARD_TABS = ['summary', 'transcript', 'frames'] as const;
type CardTab = (typeof CARD_TABS)[number];
let nextUid = 0;

const LIST_FIELDS = ['forMe', 'outcomes', 'open', 'next'] as const;
type ListField = (typeof LIST_FIELDS)[number];
const TOPIC_FORMAT = '[мм:сс] Заголовок — текст';
const PROMISE_FORMAT = '@Имя Фамилия: что (гость — просто имя)';

/** the edit form as typed text: what the fields show and what saving compares against */
export interface CallDraft {
  title: string;
  absent: boolean;
  summary: string;
  forMe: string;
  promises: string;
  topics: string;
  outcomes: string;
  open: string;
  next: string;
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '');
}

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
  imports: [Mention, MentionText, MentionPicker, FrameViewer],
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
  /** a folded row must not close the card while the form holds typed text */
  readonly editingChange = output<boolean>();

  protected readonly tab = signal<CardTab>('summary');
  protected readonly transcript = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly highlighted = signal<number | null>(null);
  protected readonly viewing = signal<CallFrame | null>(null);
  protected readonly editing = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly uid = `ccd-${++nextUid}`;
  private frameOpener: HTMLElement | null = null;
  private transcriptLoad: Promise<void> | null = null;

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
  protected readonly lines = computed(() => transcriptParagraphs(transcriptLines(this.transcript() ?? '')));
  protected readonly promises = computed(() =>
    this.call().promises.map(promise => ({
      promise,
      who: promise.colleagueId === undefined ? null : { id: promise.colleagueId, name: this.store.colleagueById(promise.colleagueId)?.name ?? 'коллега удалён' },
    })),
  );

  protected readonly draft = computed<CallDraft>(() => {
    const call = this.call();
    const colleagues = this.store.state().colleagues;
    const typed = (items: readonly string[]): string => items.map(item => this.store.typed(item)).join('\n');
    return {
      title: call.title ?? '',
      absent: !call.attended,
      summary: this.store.typed(call.summary),
      forMe: typed(call.forMe),
      promises: typed(call.promises.map(p => formatPromiseLine(p, colleagues))),
      topics: typed(call.topics.map(formatTopicLine)),
      outcomes: typed(call.outcomes),
      open: typed(call.open),
      next: typed(call.next),
    };
  });

  protected readonly formFields: readonly { key: Exclude<keyof CallDraft, 'title' | 'absent'>; label: string; hint?: string }[] = [
    { key: 'summary', label: 'О чём говорили' },
    { key: 'forMe', label: 'Что касается меня', hint: 'по строке на пункт' },
    { key: 'promises', label: 'Обещали', hint: PROMISE_FORMAT },
    { key: 'topics', label: 'Темы', hint: TOPIC_FORMAT },
    { key: 'outcomes', label: 'Договорились', hint: 'по строке на пункт' },
    { key: 'open', label: 'Не решили', hint: 'по строке на пункт' },
    { key: 'next', label: 'На следующий раз', hint: 'по строке на пункт' },
  ];

  /** what the form holds now */
  protected read(): CallDraft {
    const root = this.host.nativeElement;
    const text = (key: string): string => {
      const field = root.querySelector(`.ccd__form [data-field="${key}"]`);
      return field instanceof HTMLTextAreaElement ? field.value : '';
    };
    const title = root.querySelector('.ccd__form [aria-label="Название"]');
    const absent = root.querySelector('.ccd__form [aria-label="Меня не было"]');
    return {
      title: title instanceof HTMLInputElement ? title.value : '',
      absent: absent instanceof HTMLInputElement && absent.checked,
      summary: text('summary'),
      forMe: text('forMe'),
      promises: text('promises'),
      topics: text('topics'),
      outcomes: text('outcomes'),
      open: text('open'),
      next: text('next'),
    };
  }

  protected startEdit(): void {
    this.problem.set(null);
    this.tab.set('summary');
    this.setEditing(true);
  }

  protected cancelEdit(): void {
    if (this.saving()) return;
    this.problem.set(null);
    this.setEditing(false);
  }

  private setEditing(editing: boolean): void {
    this.editing.set(editing);
    this.editingChange.emit(editing);
  }

  protected submit(): void {
    inBackground(this.save(this.read()));
  }

  /** only the fields that changed go in one request; a line that cannot be read or a refused save keeps the form open */
  protected async save(form: CallDraft): Promise<void> {
    if (this.saving()) return;
    const before = this.draft();
    const change: CallChange = {};
    if (form.title.trim() !== before.title.trim()) change.title = form.title.trim() === '' ? null : form.title.trim();
    if (form.absent !== before.absent) change.attended = !form.absent;
    if (form.summary.trim() !== before.summary.trim()) {
      const summary = this.store.withMentions(form.summary.trim());
      if (summary === null) return;
      change.summary = summary;
    }
    for (const key of LIST_FIELDS) {
      if (lines(form[key]).join('\n') === lines(before[key]).join('\n')) continue;
      const items = this.mentioned(lines(form[key]));
      if (items === null) return;
      change[key] = items;
    }
    if (lines(form.topics).join('\n') !== lines(before.topics).join('\n')) {
      const topics = this.parsed(lines(form.topics), parseTopicLine, 'тему', TOPIC_FORMAT);
      if (topics === null) return;
      change.topics = topics;
    }
    if (lines(form.promises).join('\n') !== lines(before.promises).join('\n')) {
      const promises = this.parsed(lines(form.promises), parsePromiseLine, 'обещание', PROMISE_FORMAT);
      if (promises === null) return;
      change.promises = promises;
    }
    this.problem.set(null);
    if (Object.keys(change).length > 0) {
      this.saving.set(true);
      try {
        await this.store.updateCall(this.call().id, change);
      } catch (error) {
        this.problem.set(messageOf(error, 'Не удалось сохранить созвон'));
        // the form says it already: the strip at the top of the window would repeat it
        this.store.dismissProblem();
        return;
      } finally {
        this.saving.set(false);
      }
    }
    this.setEditing(false);
  }

  private mentioned(items: readonly string[]): string[] | null {
    const result: string[] = [];
    for (const item of items) {
      const text = this.store.withMentions(item);
      if (text === null) return null;
      result.push(text);
    }
    return result;
  }

  private parsed<T>(items: readonly string[], parse: (line: string) => T | null, noun: string, format: string): T[] | null {
    const texts = this.mentioned(items);
    if (texts === null) return null;
    const result: T[] = [];
    for (const [index, text] of texts.entries()) {
      const value = parse(text);
      if (value === null) {
        this.problem.set(`Не понял ${noun} «${items[index]}». Формат: ${format}`);
        return null;
      }
      result.push(value);
    }
    return result;
  }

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

  protected view(frame: CallFrame, opener: HTMLElement): void {
    this.frameOpener = opener;
    this.viewing.set(frame);
  }

  protected closeFrame(): void {
    this.viewing.set(null);
    this.frameOpener?.focus();
    this.frameOpener = null;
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

  /** a second call while loading waits for the same answer */
  private loadTranscript(): Promise<void> {
    if (this.transcript() !== null) return Promise.resolve();
    this.transcriptLoad ??= this.fetchTranscript().finally(() => (this.transcriptLoad = null));
    return this.transcriptLoad;
  }

  private async fetchTranscript(): Promise<void> {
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
