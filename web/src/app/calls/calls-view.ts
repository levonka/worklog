import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import type { Call } from '@worklog/model';
import { callMatches, callTitle, compareText, isCallUnread } from '@worklog/model';
import { CallNav } from '../core/call-nav';
import { scrollToChosenOnce } from '../core/scroll-to-chosen';
import { WorklogStore } from '../core/worklog-store';
import { CallCard } from './call-card';
import { callWhen } from './call-when';

const FILTERS = ['all', 'unread', 'promises'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_LABELS: Record<Filter, string> = { all: 'Все', unread: 'Не прочитано', promises: 'Ждём обещанного' };
/** the transcripts are searched on the server: one request once typing pauses */
export const SEARCH_DELAY_MS = 250;
const MONTH = new Intl.DateTimeFormat('ru', { month: 'long', year: 'numeric' });

interface Row {
  call: Call;
  title: string;
  when: string;
  unread: boolean;
  snippet: string | null;
}

/** «ноябрь 2026 г.» → «Ноябрь 2026» */
function monthTitle(iso: string): string {
  const text = MONTH.format(new Date(iso)).replace(/\s*г\.?$/, '');
  return text.charAt(0).toLocaleUpperCase('ru') + text.slice(1);
}

/** Projected content goes to the end of the header: the pane puts its own controls there */
@Component({
  selector: 'wl-calls-view',
  imports: [CallCard],
  templateUrl: './calls-view.html',
  styleUrl: './calls-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-calls-view', '(document:keydown.meta.f)': 'focusSearch($event)' },
})
export class CallsView {
  private readonly store = inject(WorklogStore);
  private readonly nav = inject(CallNav);

  private readonly searchInput = viewChild.required<ElementRef<HTMLInputElement>>('searchBox');
  protected readonly filters = FILTERS;
  protected readonly filterLabels = FILTER_LABELS;
  protected readonly filter = signal<Filter>('all');
  protected readonly query = signal('');
  /** calls whose transcript has the words, found by the server: the window has no transcripts */
  private readonly transcriptHits = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly searchError = signal(false);
  /** the server has not answered the current words yet: the rows found before stay, their snippets wait */
  private readonly searching = signal(false);
  /** the card's form is open: another row would drop what was typed */
  protected readonly editing = signal(false);
  /** the call on the right when none is chosen: it stays while the list changes under the search */
  private readonly shown = signal<string | null>(null);

  protected readonly count = computed(() => this.store.state().calls.length);
  protected readonly rows = computed<Row[]>(() => {
    const { calls, colleagues } = this.store.state();
    const query = this.query().trim();
    const hits = this.transcriptHits();
    return calls
      .filter(call => this.filter() !== 'unread' || isCallUnread(call))
      .filter(call => this.filter() !== 'promises' || call.promises.some(p => p.doneAt === undefined))
      .map(call => {
        const found = callMatches({ ...call, transcript: '' }, query, colleagues);
        const hit = !found && query !== '' ? (hits.get(call.id) ?? null) : null;
        return found || hit !== null ? { call, title: callTitle(call, colleagues), when: callWhen(call), unread: isCallUnread(call), snippet: this.searching() ? null : hit } : null;
      })
      .filter(row => row !== null)
      .sort((a, b) => Number(b.unread) - Number(a.unread) || compareText(b.call.startedAt, a.call.startedAt));
  });
  protected readonly groups = computed(() => {
    const groups: { title: string; rows: Row[] }[] = [];
    for (const row of this.rows()) {
      const title = row.unread ? 'Не прочитано' : monthTitle(row.call.startedAt);
      const last = groups.at(-1);
      if (last?.title === title) last.rows.push(row);
      else groups.push({ title, rows: [row] });
    }
    return groups;
  });
  // a call opened from elsewhere, or one that just left the filter, stays on screen
  protected readonly selected = computed(() => {
    const { calls } = this.store.state();
    const chosen = this.nav.selected();
    const shown = this.shown();
    // the form keeps what is typed: a call opened from elsewhere waits for it
    if (this.editing()) return calls.find(call => call.id === shown) ?? null;
    return calls.find(call => call.id === chosen) ?? calls.find(call => call.id === shown) ?? this.rows().at(0)?.call ?? null;
  });

  /** the call opened from elsewhere in the middle of an edit: shown after it */
  protected readonly next = computed(() => {
    const id = this.nav.selected();
    if (!this.editing() || id === this.shown()) return null;
    const { calls, colleagues } = this.store.state();
    const call = calls.find(item => item.id === id);
    return call === undefined ? null : callTitle(call, colleagues);
  });

  /** changes only with another call, not with a fresher copy of the same one */
  private readonly selectedId = computed(() => this.selected()?.id ?? null);

  constructor() {
    scrollToChosenOnce(() => this.selectedId(), '.csv__row_on');
    effect(() => {
      const id = this.selectedId();
      untracked(() => {
        this.shown.set(id);
        // another call on the right is a new card, its form closed
        this.editing.set(false);
      });
    });
    effect(onCleanup => {
      const query = this.query().trim();
      let current = true;
      this.searchError.set(false);
      if (query === '') {
        this.transcriptHits.set(new Map());
        this.searching.set(false);
        return;
      }
      this.searching.set(true);
      const timer = setTimeout(() => {
        this.store
          .searchTranscripts(query)
          .then(hits => {
            if (!current) return;
            this.transcriptHits.set(new Map(hits.map(hit => [hit.id, hit.snippet])));
            this.searching.set(false);
          })
          .catch(() => {
            if (!current) return;
            this.transcriptHits.set(new Map());
            this.searching.set(false);
            this.searchError.set(true);
          });
      }, SEARCH_DELAY_MS);
      onCleanup(() => {
        current = false;
        clearTimeout(timer);
      });
    });
  }

  protected select(id: string): void {
    if (this.editing()) return;
    this.nav.select(id);
  }

  protected focusSearch(event: Event): void {
    event.preventDefault();
    this.searchInput().nativeElement.focus();
  }
}
