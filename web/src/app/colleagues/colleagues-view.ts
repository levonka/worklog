import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import { colleagueMatches } from '@worklog/model';
import { inBackground } from '../core/background';
import { Clock } from '../core/clock';
import { ColleagueNav } from '../core/colleague-nav';
import { scrollToChosenOnce } from '../core/scroll-to-chosen';
import { WorklogStore } from '../core/worklog-store';
import { ChatDirectsStore } from '../core/chat-directs';
import { ColleagueCard } from './colleague-card';
import { birthdayWhen, initials, toneOf } from './colleague-look';

/** Projected content goes to the end of the header: the pane puts its own controls there */
@Component({
  selector: 'wl-colleagues-view',
  imports: [ColleagueCard],
  templateUrl: './colleagues-view.html',
  styleUrl: './colleagues-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-colleagues-view', '(document:keydown.meta.f)': 'focusSearch($event)' },
})
export class ColleaguesView {
  private readonly store = inject(WorklogStore);
  private readonly nav = inject(ColleagueNav);
  private readonly clock = inject(Clock);
  private readonly chatDirects = inject(ChatDirectsStore);

  private readonly searchInput = viewChild.required<ElementRef<HTMLInputElement>>('searchBox');
  private readonly nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');
  protected readonly query = signal('');
  protected readonly adding = signal(false);
  // a second Enter while the colleague is being created would add them twice
  private readonly saving = signal(false);

  protected readonly count = computed(() => this.store.colleagues().filter(c => c.archivedAt === undefined).length);
  protected readonly rows = computed(() => {
    const today = this.clock.today();
    const unread = this.chatDirects.unread();
    return this.store
      .colleagues()
      .filter(colleague => colleagueMatches(colleague, this.query()))
      .map(colleague => ({ colleague, initials: initials(colleague.name), tone: toneOf(colleague.id), birthday: birthdayWhen(colleague, today), chatNew: unread.has(colleague.id), areas: colleague.areas.join(' · ') }));
  });
  protected readonly selected = computed(() => {
    const rows = this.rows();
    const id = this.nav.selected();
    return rows.find(row => row.colleague.id === id)?.colleague ?? rows.at(0)?.colleague ?? null;
  });

  constructor() {
    effect(() => this.nameField()?.nativeElement.focus());
    effect(() => {
      if (this.nav.opened() === 0) return;
      untracked(() => {
        this.query.set('');
        this.searchInput().nativeElement.value = '';
      });
    });
    scrollToChosenOnce(() => this.selected(), '.cv__row_on');
  }

  protected select(id: string): void {
    this.nav.select(id);
  }

  protected focusSearch(event: Event): void {
    event.preventDefault();
    this.searchInput().nativeElement.focus();
  }

  protected add(field: HTMLInputElement): void {
    const name = field.value.trim();
    if (name === '' || this.saving()) return;
    this.saving.set(true);
    inBackground(
      this.store
        .createColleague(name)
        .then(id => {
          field.value = '';
          this.adding.set(false);
          this.query.set('');
          this.nav.select(id);
        })
        .finally(() => this.saving.set(false)),
    );
  }
}
