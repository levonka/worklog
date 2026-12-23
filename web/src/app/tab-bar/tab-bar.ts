import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import type { CdkDragDrop, CdkDragMove } from '@angular/cdk/drag-drop';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, afterRenderEffect, computed, inject, input, signal, viewChild, viewChildren } from '@angular/core';
import { ContextMenu } from '../context-menu/context-menu';
import type { MenuItem, Point } from '../context-menu/context-menu';
import { canSplitRight, directionIdOf, isPinned, otherTabs, pinnedCount } from '../core/tabs-layout';
import type { TabId } from '../core/tabs-layout';
import { statusDot } from '../core/status-dot';
import { TabsStore } from '../core/tabs-store';
import { BackgroundPill } from '../background/background-pill';
import { FocusPill } from '../focus/focus-pill';
import { UpdateButton } from '../update/update-button';
import { hiddenSides, pageStep, wheelShift } from './tab-scroll';

interface Zone {
  left: number;
  top: number;
  width: number;
  height: number;
}

function contains(zone: Zone, point: Point): boolean {
  return point.x >= zone.left && point.x <= zone.left + zone.width && point.y >= zone.top && point.y <= zone.top + zone.height;
}

const TAB_GAP = 2;

@Component({
  selector: 'wl-tab-bar',
  imports: [CdkDropList, CdkDrag, ContextMenu, BackgroundPill, FocusPill, UpdateButton],
  templateUrl: './tab-bar.html',
  styleUrl: './tab-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-tab-bar' },
})
export class TabBar {
  protected readonly tabs = inject(TabsStore);
  private readonly destroyRef = inject(DestroyRef);

  private readonly strip = viewChild.required<ElementRef<HTMLElement>>('strip');
  /** the pinned tabs' list, when there is one, then the scrolled list */
  private readonly tabLists = viewChildren<ElementRef<HTMLElement>>('tabList');
  private readonly stripWidth = signal(0);
  private readonly pinnedWidth = signal(0);
  /** the pinned tabs would leave the rest too little room: they scroll together */
  private readonly crowded = computed(() => this.pinnedWidth() > this.stripWidth() / 2 && this.stripWidth() > 0);
  protected readonly listLeft = signal(0);
  protected readonly hiddenLeft = signal(false);
  protected readonly hiddenRight = signal(false);

  /** The panes area: dropping a tab on its right third opens the tab in the right pane */
  readonly contentArea = input.required<HTMLElement>();

  protected readonly items = computed(() => {
    const layout = this.tabs.layout();
    return layout.tabs.map(id => {
      const view = this.tabs.view(id);
      return { id, ...view, dot: view.status === null ? null : statusDot(view.status), pinned: isPinned(layout, id), section: directionIdOf(id) === null, shown: id === layout.active || id === layout.split };
    });
  });

  protected readonly groups = computed(() => {
    const items = this.items();
    const from = this.crowded() ? 0 : pinnedCount(this.tabs.layout());
    const rest = { pinned: false, from, tabs: items.slice(from) };
    return from === 0 ? [rest] : [{ pinned: true, from: 0, tabs: items.slice(0, from) }, rest];
  });

  protected readonly menu = signal<{ id: TabId; at: Point } | null>(null);
  protected readonly menuItems = computed<MenuItem[]>(() => {
    const id = this.menu()?.id;
    const layout = this.tabs.layout();
    if (id === undefined || !layout.tabs.includes(id)) return [];
    const item = (label: string, act: () => void): MenuItem => ({
      label,
      run: () => {
        this.menu.set(null);
        act();
      },
    });
    return [
      isPinned(layout, id) ? item('Открепить вкладку', () => this.tabs.unpinTab(id)) : item('Закрепить вкладку', () => this.tabs.pinTab(id)),
      ...(canSplitRight(layout, id) ? [item('Открыть справа', () => this.tabs.splitRight(id))] : []),
      item('Закрыть', () => this.tabs.closeTab(id)),
      ...(otherTabs(layout, id).length > 0 ? [item('Закрыть другие', () => this.tabs.closeOthers(id))] : []),
    ];
  });

  // the title too: after a reload it comes later than the layout and widens the tab
  private readonly chosen = computed(
    () => {
      const id = this.tabs.focusedTab();
      return id === null ? null : { id, title: this.tabs.view(id).title, pinned: isPinned(this.tabs.layout(), id) };
    },
    { equal: (a, b) => a?.id === b?.id && a?.title === b?.title && a?.pinned === b?.pinned },
  );

  constructor() {
    afterRenderEffect(() => {
      this.groups();
      this.stripWidth();
      const pinned = Array.from(this.strip().nativeElement.querySelectorAll<HTMLElement>('.tb__tab_pinned'));
      this.pinnedWidth.set(pinned.reduce((sum, tab) => sum + tab.offsetWidth + TAB_GAP, 0));
      this.measure();
    });
    // apart from the measuring: closing another tab must not move a bar scrolled by hand
    afterRenderEffect(() => {
      this.stripWidth();
      if (this.chosen() === null) return;
      this.strip().nativeElement.querySelector('[data-chosen]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(([entry]) => this.stripWidth.set(entry.contentRect.width));
      observer.observe(this.strip().nativeElement);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected openMenu(event: MouseEvent, id: TabId): void {
    event.preventDefault();
    this.menu.set({ id, at: { x: event.clientX, y: event.clientY } });
  }

  private scroller(): HTMLElement | undefined {
    return this.tabLists().at(-1)?.nativeElement;
  }

  protected measure(): void {
    const list = this.scroller();
    if (list === undefined) return;
    const sides = hiddenSides(list);
    this.listLeft.set(list.offsetLeft);
    this.hiddenLeft.set(sides.left);
    this.hiddenRight.set(sides.right);
  }

  protected page(direction: 1 | -1): void {
    const list = this.scroller();
    list?.scrollBy({ left: direction * pageStep(list.clientWidth) });
  }

  protected wheel(event: WheelEvent): void {
    const list = this.scroller();
    if (list === undefined) return;
    const shift = wheelShift(event, list.clientWidth);
    if (shift === 0 || list.scrollWidth <= list.clientWidth) return;
    event.preventDefault();
    list.scrollBy({ left: shift, behavior: 'instant' });
  }

  // set only while a tab that can move to the right pane is being dragged
  protected readonly splitZone = signal<Zone | null>(null);
  protected readonly overSplitZone = signal(false);

  protected dragStarted(id: TabId): void {
    const layout = this.tabs.layout();
    // the left pane has to keep some other tab
    if (layout.tabs.length < 2 || layout.split === id) return;
    const area = this.contentArea().getBoundingClientRect();
    this.splitZone.set({ left: area.left + (area.width * 2) / 3, top: area.top, width: area.width / 3, height: area.height });
  }

  protected dragMoved(event: CdkDragMove): void {
    const zone = this.splitZone();
    this.overSplitZone.set(zone !== null && contains(zone, event.pointerPosition));
  }

  protected dropped(event: CdkDragDrop<unknown, unknown, TabId>, from: number): void {
    const zone = this.splitZone();
    this.splitZone.set(null);
    this.overSplitZone.set(false);
    if (zone !== null && contains(zone, event.dropPoint)) this.tabs.splitRight(event.item.data);
    else this.tabs.reorderTabs(from + event.previousIndex, from + event.currentIndex);
  }

  // Enter on the close button bubbles up here too: only the tab itself activates
  protected activate(event: Event, id: TabId): void {
    if (event.target === event.currentTarget) this.tabs.openTab(id);
  }

  protected closeByKey(event: Event, id: TabId): void {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    this.tabs.closeTab(id);
  }

  protected close(event: Event, id: TabId): void {
    event.stopPropagation();
    this.tabs.closeTab(id);
  }
}
