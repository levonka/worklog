import { DOCUMENT } from '@angular/common';
import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { BIRTHDAY_WHEN, birthdayMark, colleagueHistory, promisesOf, shownName } from '@worklog/model';
import type { ColleagueHistoryEntry } from '@worklog/model';
import { Clock } from '../core/clock';
import { ColleagueNav } from '../core/colleague-nav';
import { WorklogStore } from '../core/worklog-store';
import { HISTORY_ICONS, historyDay } from './history-labels';

const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 200;
const CARD_WIDTH = 280;
const CARD_ROOM = 190;
const GAP = 6;
const EDGE = 4;

interface CardPlace {
  left: number;
  top: number | null;
  bottom: number | null;
}

/** A colleague's name as a chip; the pointer on it shows their card, a click opens them in Коллеги */
@Component({
  selector: 'wl-mention',
  templateUrl: './mention.html',
  styleUrl: './mention.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'wl-mention',
    '[class.wl-mention_archived]': 'archived()',
    '[class.wl-mention_unknown]': 'colleague() === undefined',
    '[attr.title]': "archived() ? 'в архиве' : null",
    '(mouseenter)': 'pointerIn()',
    '(mouseleave)': 'pointerOut()',
    '(click)': 'open($event)',
    '(dblclick)': '$event.stopPropagation()',
  },
})
export class Mention {
  private readonly store = inject(WorklogStore);
  private readonly nav = inject(ColleagueNav);
  private readonly clock = inject(Clock);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);
  private readonly cardElement = viewChild<ElementRef<HTMLElement>>('cardElement');

  readonly colleagueId = input.required<string>();
  /** the name written in the text: shown when the colleague is gone */
  readonly name = input.required<string>();

  protected readonly colleague = computed(() => this.store.colleagueById(this.colleagueId()));
  protected readonly shownName = computed(() => shownName(this.name(), this.colleague()?.name));
  protected readonly archived = computed(() => this.colleague()?.archivedAt !== undefined);
  protected readonly birthday = computed(() => {
    const colleague = this.colleague();
    if (colleague === undefined || colleague.archivedAt !== undefined) return null;
    const mark = birthdayMark(colleague.birthday, this.clock.today());
    return mark === null ? null : mark === 'today' ? 'Сегодня день рождения' : `День рождения ${BIRTHDAY_WHEN[mark]}`;
  });
  protected readonly card = signal<CardPlace | null>(null);
  protected readonly role = computed(() => {
    const colleague = this.colleague();
    return colleague === undefined ? '' : [colleague.position, colleague.team].filter(part => part !== undefined && part !== '').join(' · ');
  });
  protected readonly last = computed<ColleagueHistoryEntry | null>(() => (this.card() === null ? null : (colleagueHistory(this.store.state(), this.colleagueId())[0] ?? null)));
  /** «обещал: …» with the oldest promise not kept yet */
  protected readonly promised = computed(() => {
    if (this.card() === null) return null;
    const open = promisesOf(this.store.state().calls, this.colleagueId()).filter(p => p.promise.doneAt === undefined);
    if (open.length === 0) return null;
    const first = this.store.plain(open[0].promise.text);
    return open.length > 1 ? `${first} · ещё ${open.length - 1}` : first;
  });
  protected readonly icons = HISTORY_ICONS;
  protected readonly day = historyDay;

  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly closeOnKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') this.close();
  };
  private readonly closeNow = (): void => this.close();

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.unlisten();
      this.cardElement()?.nativeElement.remove();
    });
    // under body: a blurred or transformed ancestor would place a fixed card by itself, not by the window
    afterRenderEffect(() => {
      const card = this.cardElement()?.nativeElement;
      if (card !== undefined && card.parentElement !== this.document.body) this.document.body.append(card);
    });
  }

  protected pointerIn(): void {
    clearTimeout(this.timer);
    if (this.colleague() === undefined || this.card() !== null) return;
    this.timer = setTimeout(() => {
      this.card.set(this.place());
      // only while a card is open: every chip listening all the time would rerun the lists on each scroll
      this.document.addEventListener('keydown', this.closeOnKey);
      this.document.addEventListener('scroll', this.closeNow, true);
    }, OPEN_DELAY_MS);
  }

  protected pointerOut(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), CLOSE_DELAY_MS);
  }

  protected close(): void {
    clearTimeout(this.timer);
    this.unlisten();
    this.card.set(null);
  }

  private unlisten(): void {
    this.document.removeEventListener('keydown', this.closeOnKey);
    this.document.removeEventListener('scroll', this.closeNow, true);
  }

  protected open(event: Event): void {
    event.stopPropagation();
    if (this.colleague() === undefined) return;
    this.close();
    this.nav.open(this.colleagueId());
  }

  /** under the chip, above it when there is no room below, never past the window's edges */
  private place(): CardPlace {
    const anchor = this.host.nativeElement.getBoundingClientRect();
    const view = this.host.nativeElement.ownerDocument.documentElement;
    const left = Math.max(EDGE, Math.min(anchor.left, view.clientWidth - CARD_WIDTH - EDGE));
    const below = anchor.bottom + GAP + CARD_ROOM <= view.clientHeight;
    return below ? { left, top: anchor.bottom + GAP, bottom: null } : { left, top: null, bottom: view.clientHeight - anchor.top + GAP };
  }
}
