import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { EMPTY_STATE } from '@worklog/model';
import type { Status, WorklogState } from '@worklog/model';
import type { Layout, TabId } from './tabs-layout';
import { SIDEBAR_COMPACT, SIDEBAR_DEFAULT, sidebarWidthFor } from './sidebar-width';
import { closeTab, DEFAULT_LAYOUT, directionIdOf, isPinned, isTabId, openTab, otherTabs, pinTab, reorderTabs, sanitize, setRatio, splitRight, unpinTab, unsplit } from './tabs-layout';
import { WorklogStore } from './worklog-store';

const STORAGE_KEY = 'worklog.layout.v1';
/** tabs of screens that are gone: closed when a saved layout is read */
const GONE_TABS: readonly unknown[] = ['daily'];
const MAX_CLOSED = 20;

export interface TabView {
  title: string;
  icon: string | null;
  /** the direction's status, for direction tabs */
  status: Status | null;
}

interface Saved {
  layout: Layout;
  sidebarHidden: boolean;
  sidebarWidth: number;
}

@Injectable({ providedIn: 'root' })
export class TabsStore {
  private readonly worklog = inject(WorklogStore);
  private readonly saved = load();
  private readonly currentLayout = signal(this.saved.layout);
  private readonly hidden = signal(this.saved.sidebarHidden);
  private readonly width = signal(this.saved.sidebarWidth);
  private readonly lastFocused = signal<TabId | null>(null);
  private readonly closed: { id: TabId; pinned: boolean }[] = [];
  private savingPaused = false;

  readonly layout = this.currentLayout.asReadonly();
  readonly sidebarHidden = this.hidden.asReadonly();
  readonly sidebarWidth = this.width.asReadonly();
  /** the sidebar narrowed to icons */
  readonly sidebarCompact = computed(() => this.width() === SIDEBAR_COMPACT);
  /** the tab of the pane used last, else the left one */
  readonly focusedTab = computed(() => {
    const { active, split } = this.layout();
    const focused = this.lastFocused();
    return focused !== null && (focused === active || focused === split) ? focused : (active ?? split);
  });

  constructor() {
    effect(() => {
      const state = this.worklog.state();
      untracked(() => this.apply(layout => this.withoutDeleted(layout, state)));
    });
  }

  // the split tab stays in the right pane: opening it focuses that pane
  openTab(id: TabId): void {
    this.apply(layout => openTab(layout, id));
    this.lastFocused.set(id);
  }

  focus(id: TabId): void {
    this.lastFocused.set(id);
  }

  /** while the tour moves tabs about: a reload meanwhile comes back to the layout from before it */
  pauseSaving(paused: boolean): void {
    this.savingPaused = paused;
  }

  /** puts back a layout taken earlier, as the tour does when it ends; tabs of directions deleted since are dropped */
  replaceLayout(layout: Layout): void {
    this.apply(() => this.withoutDeleted(layout, this.worklog.state()));
  }

  closeTab(id: TabId): void {
    if (!this.layout().tabs.includes(id)) return;
    const earlier = this.closed.findIndex(tab => tab.id === id);
    if (earlier >= 0) this.closed.splice(earlier, 1);
    this.closed.push({ id, pinned: isPinned(this.layout(), id) });
    if (this.closed.length > MAX_CLOSED) this.closed.shift();
    this.apply(layout => closeTab(layout, id));
  }

  /** all but this one and the pinned ones */
  closeOthers(id: TabId): void {
    this.openTab(id);
    for (const other of otherTabs(this.layout(), id)) this.closeTab(other);
  }

  pinTab(id: TabId): void {
    this.apply(layout => pinTab(layout, id));
  }

  unpinTab(id: TabId): void {
    this.apply(layout => unpinTab(layout, id));
  }

  closeFocused(): void {
    const id = this.focusedTab();
    if (id !== null) this.closeTab(id);
  }

  reopenClosed(): void {
    for (let tab = this.closed.pop(); tab !== undefined; tab = this.closed.pop()) {
      const { id, pinned } = tab;
      if (this.layout().tabs.includes(id)) continue;
      const directionId = directionIdOf(id);
      if (directionId !== null && this.worklog.directionById(directionId) === undefined) continue;
      this.openTab(id);
      if (pinned) this.pinTab(id);
      return;
    }
  }

  /** -1 selects the last tab */
  selectTab(index: number): void {
    const id = this.layout().tabs.at(index);
    if (id !== undefined) this.openTab(id);
  }

  stepTab(delta: 1 | -1): void {
    const { tabs } = this.layout();
    if (tabs.length === 0) return;
    const focused = this.focusedTab();
    const from = focused === null ? -1 : tabs.indexOf(focused);
    const to = from < 0 ? (delta > 0 ? 0 : tabs.length - 1) : (from + delta + tabs.length) % tabs.length;
    this.openTab(tabs[to]);
  }

  splitRight(id: TabId): void {
    this.apply(layout => splitRight(layout, id));
    if (this.layout().split === id) this.lastFocused.set(id);
  }

  unsplit(): void {
    this.apply(unsplit);
  }

  reorderTabs(from: number, to: number): void {
    this.apply(layout => reorderTabs(layout, from, to));
  }

  setRatio(ratio: number): void {
    this.apply(layout => setRatio(layout, ratio));
  }

  toggleSidebar(): void {
    this.hidden.update(hidden => !hidden);
    this.save();
  }

  /** a dragged edge's position: icons, or a width within the limits */
  setSidebarWidth(raw: number): void {
    const width = sidebarWidthFor(raw);
    if (width === this.width()) return;
    this.width.set(width);
    this.save();
  }

  resetSidebarWidth(): void {
    this.setSidebarWidth(SIDEBAR_DEFAULT);
  }

  view(id: TabId): TabView {
    if (id === 'board') return { title: 'Доска', icon: '▦', status: null };
    if (id === 'todos') return { title: 'Дела', icon: '☑︎', status: null };
    if (id === 'history') return { title: 'История', icon: '🕘︎', status: null };
    if (id === 'done') return { title: 'Сделано', icon: '✓︎', status: null };
    if (id === 'knowledge') return { title: 'Знания', icon: '📖︎', status: null };
    if (id === 'colleagues') return { title: 'Коллеги', icon: '👥︎', status: null };
    if (id === 'calls') return { title: 'Созвоны', icon: '📞︎', status: null };
    if (id === 'integrations') return { title: 'Интеграции', icon: '🧩︎', status: null };
    if (id === 'settings') return { title: 'Настройки', icon: '⚙︎', status: null };
    const directionId = directionIdOf(id);
    const direction = directionId === null ? undefined : this.worklog.directionById(directionId);
    return {
      title: direction?.title ?? 'Направление',
      icon: null,
      status: direction?.status ?? null,
    };
  }

  // EMPTY_STATE is the placeholder before the first load: sanitizing against it would close every direction tab
  private withoutDeleted(layout: Layout, state: WorklogState): Layout {
    if (state === EMPTY_STATE) return layout;
    return sanitize(layout, new Set(state.directions.map(direction => direction.id)));
  }

  private apply(change: (layout: Layout) => Layout): void {
    const next = change(this.currentLayout());
    if (next === this.currentLayout()) return;
    this.currentLayout.set(next);
    this.save();
  }

  private save(): void {
    if (this.savingPaused) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...this.currentLayout(), sidebarHidden: this.hidden(), sidebarWidth: this.width() }));
    } catch {
      // storage unavailable: the layout lives only until the window closes
    }
  }
}

function load(): Saved {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved = raw === null ? null : parseSaved(JSON.parse(raw));
    if (saved !== null) return saved;
  } catch {
    // unreadable storage or broken JSON: start from the default
  }
  return { layout: DEFAULT_LAYOUT, sidebarHidden: false, sidebarWidth: SIDEBAR_DEFAULT };
}

function parseSaved(value: unknown): Saved | null {
  if (typeof value !== 'object' || value === null) return null;
  if (!('tabs' in value) || !('active' in value) || !('split' in value) || !('ratio' in value)) return null;
  const { tabs: savedTabs, ratio } = value;
  let { active, split } = value;
  const tabs = Array.isArray(savedTabs) ? savedTabs.filter(tab => !GONE_TABS.includes(tab)) : savedTabs;
  if (GONE_TABS.includes(split)) split = null;
  if (GONE_TABS.includes(active) && Array.isArray(tabs)) {
    // as closing it would: a neighbour takes the left pane, or the right pane's tab takes the whole window
    active = tabs.find(tab => tab !== split) ?? split ?? null;
    if (active === split) split = null;
  }
  if (!Array.isArray(tabs) || !tabs.every(isTabId) || new Set(tabs).size !== tabs.length) return null;
  if (!isOpenOrNull(active, tabs) || !isOpenOrNull(split, tabs)) return null;
  // a tab is shown in at most one pane, and the right pane needs a left one
  if (active === null ? split !== null : active === split) return null;
  if (typeof ratio !== 'number' || setRatio(DEFAULT_LAYOUT, ratio).ratio !== ratio) return null;
  const sidebarHidden = 'sidebarHidden' in value && value.sidebarHidden === true;
  const sidebarWidth = 'sidebarWidth' in value && typeof value.sidebarWidth === 'number' ? sidebarWidthFor(value.sidebarWidth) : SIDEBAR_DEFAULT;
  const pinned = 'pinned' in value && isCountWithin(value.pinned, tabs.length) ? value.pinned : undefined;
  return { layout: { tabs, active, split, ratio, pinned }, sidebarHidden, sidebarWidth };
}

function isCountWithin(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max;
}

function isOpenOrNull(value: unknown, tabs: readonly TabId[]): value is TabId | null {
  return value === null || (isTabId(value) && tabs.includes(value));
}
