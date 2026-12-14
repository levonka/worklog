import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import type { Direction } from '@worklog/model';
import { isExample } from '@worklog/model';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';

const PANELS = ['main', 'merge', 'merge-confirm', 'confirm'] as const;
type Panel = (typeof PANELS)[number];

/** The «…» menu of the direction view: merging into another direction and deleting, both confirmed inside the menu itself */
@Component({
  selector: 'wl-direction-menu',
  templateUrl: './direction-menu.html',
  styleUrl: './direction-menu.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-direction-menu', '(keydown.escape)': 'close()' },
})
export class DirectionMenu {
  private readonly store = inject(WorklogStore);
  private readonly tabs = inject(TabsStore);
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');

  readonly direction = input.required<Direction>();

  protected readonly panel = signal<Panel | null>(null);
  protected readonly busy = signal(false);
  protected readonly query = signal('');
  protected readonly into = signal<Direction | null>(null);
  protected readonly others = computed(() => {
    const id = this.direction().id;
    const query = this.query().trim().toLocaleLowerCase('ru');
    return this.store.state().directions.filter(other => other.id !== id && !isExample(other) && other.title.toLocaleLowerCase('ru').includes(query));
  });

  constructor() {
    afterRenderEffect(() => this.search()?.nativeElement.focus());
  }

  protected toggle(): void {
    if (this.panel() === null) this.panel.set('main');
    else this.close();
  }

  protected close(): void {
    this.panel.set(null);
    this.query.set('');
    this.into.set(null);
  }

  protected pick(other: Direction): void {
    this.into.set(other);
    this.panel.set('merge-confirm');
  }

  /** The tab of the merged direction gives way to the one it went into; on failure the confirmation stays */
  protected merge(target: Direction): void {
    if (this.busy()) return;
    const id = this.direction().id;
    this.busy.set(true);
    this.store.mergeDirection(id, target.id).then(
      () => {
        this.tabs.openTab(`direction:${target.id}`);
        this.tabs.closeTab(`direction:${id}`);
      },
      () => this.busy.set(false),
    );
  }

  /** The tab closes once the direction is gone; on failure the confirmation stays for another try */
  protected remove(): void {
    if (this.busy()) return;
    const id = this.direction().id;
    this.busy.set(true);
    this.store.deleteDirection(id).then(
      () => this.tabs.closeTab(`direction:${id}`),
      () => this.busy.set(false),
    );
  }
}
