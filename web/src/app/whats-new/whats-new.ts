import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import type { Release, WhatsNewItem } from '@worklog/whats-new';
import { WhatsNewStore } from './whats-new-store';

const DATE_FORMAT = new Intl.DateTimeFormat('ru', { day: 'numeric', month: 'long' });

interface Entry {
  item: WhatsNewItem;
  index: number;
}

interface Group {
  id: string;
  label: string;
  entries: Entry[];
}

function dateLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return `Обновление ${DATE_FORMAT.format(new Date(year, month - 1, day))}`;
}

/** The releases since the last look: the list on the left, the picture of the chosen item on the right */
@Component({
  selector: 'wl-whats-new',
  templateUrl: './whats-new.html',
  styleUrl: './whats-new.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-whats-new' },
})
export class WhatsNew {
  private readonly store = inject(WhatsNewStore);
  private readonly ok = viewChild<ElementRef<HTMLButtonElement>>('ok');

  readonly releases = input.required<readonly Release[]>();

  protected readonly selected = signal(0);
  protected readonly items = computed(() => this.releases().flatMap(release => release.items));
  protected readonly item = computed(() => this.items()[this.selected()] ?? this.items()[0]);
  protected readonly single = computed(() => this.items().length === 1);
  /** one release says its date under the heading; several get a date over each */
  protected readonly dated = computed(() => this.releases().length > 1);
  protected readonly firstDate = computed(() => {
    const first = this.releases().at(0);
    return first === undefined ? '' : dateLabel(first.date);
  });
  protected readonly groups = computed<Group[]>(() => {
    let index = 0;
    return this.releases().map(release => ({
      id: release.id,
      label: dateLabel(release.date),
      entries: release.items.map(item => ({ item, index: index++ })),
    }));
  });

  constructor() {
    afterNextRender(() => this.ok()?.nativeElement.focus());
  }

  protected tileClass(item: WhatsNewItem): string {
    return `wn__tile wn__tile_${item.tint}`;
  }

  /** the window keeps its keys: Escape must not reach the tab hotkeys */
  protected key(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      this.close();
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    this.selected.set(Math.min(this.items().length - 1, Math.max(0, this.selected() + step)));
  }

  protected close(): void {
    this.store.close();
  }
}
