import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal, viewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import type { Colleague, ColleagueHistoryEntry, HistoryFilter } from '@worklog/model';
import { callTitle, colleagueHistory, HISTORY_FILTERS, historyEntriesFor, localDate } from '@worklog/model';
import type { ColleagueChange } from '../core/api';
import { inBackground } from '../core/background';
import { Clock } from '../core/clock';
import { CallNav } from '../core/call-nav';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { birthdayMonthLine, birthdayShown, birthdayTyped, birthdayWhen, initials, toneOf } from './colleague-look';
import { HISTORY_FILTER_LABELS, HISTORY_ICONS, historyDay } from './history-labels';
import { MentionText } from './mention-text';
import { CallItem } from './call-item';
import { MentionPicker } from './mention-picker';

const TEXT_FIELDS = ['position', 'team', 'contact', 'note'] as const;
type TextField = (typeof TEXT_FIELDS)[number];

/** One colleague: every field is edited in place, the history is gathered from the data */
@Component({
  selector: 'wl-colleague-card',
  imports: [MentionText, MentionPicker, CallItem],
  templateUrl: './colleague-card.html',
  styleUrl: './colleague-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-colleague-card' },
})
export class ColleagueCard {
  protected readonly store = inject(WorklogStore);
  private readonly tabs = inject(TabsStore);
  private readonly callNav = inject(CallNav);
  private readonly clock = inject(Clock);

  readonly colleague = input.required<Colleague>();

  protected readonly filters = HISTORY_FILTERS;
  protected readonly filterLabels = HISTORY_FILTER_LABELS;
  protected readonly icons = HISTORY_ICONS;
  protected readonly day = historyDay;
  protected readonly filter = signal<HistoryFilter>('all');

  private readonly noteField = viewChild.required<ElementRef<HTMLTextAreaElement>>('noteField');
  /** a long note is folded to a few lines; editing or the button unfolds it, another colleague folds it again */
  protected readonly noteOpen = linkedSignal({ source: () => this.colleague().id, computation: () => false });
  /** the folded note hides some of its text; kept while it is unfolded, so «Свернуть» stays */
  protected readonly noteLong = signal(false);

  protected readonly initials = computed(() => initials(this.colleague().name));
  protected readonly tone = computed(() => toneOf(this.colleague().id));
  protected readonly birthday = computed(() => birthdayWhen(this.colleague(), this.clock.today()));
  protected readonly birthdayMonth = computed(() => birthdayMonthLine(this.colleague().birthday));
  protected readonly birthdayText = computed(() => birthdayShown(this.colleague().birthday));
  protected readonly archived = computed(() => this.colleague().archivedAt !== undefined);
  private readonly history = computed(() => colleagueHistory(this.store.state(), this.colleague().id));
  protected readonly entries = computed(() =>
    historyEntriesFor(this.history(), this.filter()).map(entry => ({
      entry,
      direction: entry.directionId === undefined ? null : (this.store.directionById(entry.directionId)?.title ?? null),
      call: entry.kind === 'call' ? (this.store.state().calls.find(call => call.id === entry.id) ?? null) : null,
      promise: entry.kind === 'promise' ? this.promiseOf(entry.id) : null,
    })),
  );

  constructor() {
    afterRenderEffect(() => {
      this.colleague();
      if (this.noteOpen()) return;
      const field = this.noteField().nativeElement;
      this.noteLong.set(field.scrollHeight > field.clientHeight + 1);
    });
  }

  protected saveName(field: HTMLInputElement): void {
    const name = field.value.trim();
    if (name === '' || name === this.colleague().name) {
      field.value = this.colleague().name;
      return;
    }
    this.change({ name });
  }

  protected saveText(field: TextField, raw: string): void {
    // a pasted line break is no part of a one-line value
    const value = raw.replace(/\s*\n\s*/g, ' ').trim();
    if (value === (this.colleague()[field] ?? '')) return;
    this.change({ [field]: value === '' ? null : value });
  }

  protected saveAreas(raw: string): void {
    const areas = raw
      .split(/[,\n]/)
      .map(area => area.trim())
      .filter(area => area !== '');
    if (areas.join(', ') === this.colleague().areas.join(', ')) return;
    this.change({ areas });
  }

  protected saveChat(field: HTMLInputElement): void {
    const raw = field.value.trim();
    const saved = this.colleague().chat ?? '';
    if (raw === saved) return;
    if (raw !== '' && !raw.startsWith('https://')) {
      this.store.reportProblem(`Переписка: нужна https-ссылка, а не «${raw}»`);
      field.value = saved;
      return;
    }
    this.change({ chat: raw === '' ? null : raw });
  }

  protected saveBirthday(field: HTMLInputElement): void {
    const raw = field.value.trim();
    if (raw === this.birthdayText()) return;
    if (raw === '') {
      this.change({ birthday: null });
      return;
    }
    const birthday = birthdayTyped(raw);
    if (birthday === null) {
      this.store.reportProblem(`День рождения: нужно ДД.ММ, ДД.ММ.ГГГГ или месяц (1-12), а не «${raw}»`);
      field.value = this.birthdayText();
      return;
    }
    this.change({ birthday });
  }

  /** Escape puts the saved value back and leaves the field */
  protected revert(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    field.value = value;
    field.blur();
  }

  protected setArchived(archived: boolean): void {
    this.change({ archived });
  }

  protected addAgreement(field: HTMLInputElement): void {
    const raw = field.value.trim();
    if (raw === '') return;
    const text = this.store.withMentions(raw);
    if (text === null) return;
    field.value = '';
    inBackground(this.store.addAgreement({ text, participantIds: [this.colleague().id], date: localDate(this.clock.today()) }));
  }

  protected removeAgreement(event: Event, entry: ColleagueHistoryEntry): void {
    event.stopPropagation();
    inBackground(this.store.deleteAgreement(entry.id));
  }

  private promiseOf(promiseId: string): { callId: string; callTitle: string } | null {
    const { calls, colleagues } = this.store.state();
    const call = calls.find(c => c.promises.some(p => p.id === promiseId));
    return call === undefined ? null : { callId: call.id, callTitle: callTitle(call, colleagues) };
  }

  protected setPromiseDone(callId: string, promiseId: string, done: boolean): void {
    inBackground(this.store.setCallPromiseDone(callId, promiseId, done));
  }

  protected openCall(event: Event, callId: string): void {
    event.stopPropagation();
    this.callNav.open(callId);
  }

  protected openEntry(entry: ColleagueHistoryEntry): void {
    if (entry.kind === 'call' || entry.kind === 'promise') return;
    if (entry.directionId !== undefined && this.store.directionById(entry.directionId) !== undefined) this.tabs.openTab(`direction:${entry.directionId}`);
  }

  private change(change: ColleagueChange): void {
    inBackground(this.store.updateColleague(this.colleague().id, change));
  }
}
