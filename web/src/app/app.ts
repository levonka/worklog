import { ChangeDetectionStrategy, Component, computed, effect, inject, untracked } from '@angular/core';
import { EMPTY_STATE } from '@worklog/model';
import type { OnInit } from '@angular/core';
import { AgentSheetView } from './agent/agent-sheet';
import { AgentSheet } from './core/agent-sheet';
import { NO_CONNECTION } from './core/error-message';
import { BranchesStore } from './core/branches-store';
import { ChatApp } from './core/chat-app';
import { Hotkeys } from './core/hotkeys';
import { IntegrationsStore } from './integrations/integrations-store';
import { LiveUpdates } from './core/live-updates';
import { ProfileStore } from './core/profile-store';
import { TabsStore } from './core/tabs-store';
import { WorklogStore } from './core/worklog-store';
import { FirstSteps, firstStepsShown } from './onboarding/first-steps';
import { Tour } from './onboarding/tour';
import { UpdateStore } from './update/update-store';
import { TourOverlay } from './onboarding/tour-overlay';
import { WhatsNew } from './whats-new/whats-new';
import { WhatsNewStore } from './whats-new/whats-new-store';
import { Palette } from './palette/palette';
import { PaletteStore } from './palette/palette-store';
import { Pane } from './pane/pane';
import { AppBundleStrip } from './app-bundle/app-bundle-strip';
import { MigrationStrip } from './migration/migration-strip';
import { Sidebar } from './sidebar/sidebar';
import { SidebarEdge } from './sidebar/sidebar-edge';
import { TabBar } from './tab-bar/tab-bar';
import { TopBar } from './top-bar/top-bar';
import { inBackground } from './core/background';

const REPLACING = 'Ставлю новую программу: окно закроется и откроется снова…';
const RESTARTING = 'Worklog перезапускается с новыми настройками…';

interface Problem {
  text: string;
  /** null: the problem lasts until its cause is gone */
  dismiss: (() => void) | null;
  /** expected and short: no warning colour */
  quiet?: true;
}

@Component({
  selector: 'wl-root',
  imports: [AgentSheetView, AppBundleStrip, FirstSteps, MigrationStrip, Sidebar, SidebarEdge, TabBar, Palette, Pane, TopBar, TourOverlay, WhatsNew],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-root', '(document:keydown)': 'onKeydown($event)', '(document:click)': 'chatApp.handleClick($event)', '(window:focus)': 'onWindowFocus()' },
})
export class App implements OnInit {
  protected readonly store = inject(WorklogStore);
  private readonly profiles = inject(ProfileStore);
  private readonly live = inject(LiveUpdates);
  private readonly updates = inject(UpdateStore);
  private readonly integrations = inject(IntegrationsStore);
  protected readonly tabs = inject(TabsStore);
  private readonly hotkeys = inject(Hotkeys);
  protected readonly chatApp = inject(ChatApp);
  private readonly branches = inject(BranchesStore);
  protected readonly agentSheet = inject(AgentSheet);
  protected readonly whatsNew = inject(WhatsNewStore);
  protected readonly palette = inject(PaletteStore);
  private readonly tour = inject(Tour);

  /** the window under the tour's dim takes no keyboard focus either */
  protected readonly touring = computed(() => this.tour.current() !== null);
  /** the tour, «Что нового» or the palette over the window, or the window about to close: what is under takes no keys or clicks */
  protected readonly covered = computed(() => this.touring() || this.whatsNew.shown() !== null || this.palette.open() || this.updates.closing());
  /** the screens leave room at the bottom so the first steps button never hides their last line */
  protected readonly cornerShown = computed(() => !this.touring() && firstStepsShown(this.store.state()));

  protected readonly problem = computed<Problem | null>(() => {
    if (this.updates.closing()) return { text: REPLACING, dismiss: null, quiet: true };
    // a restart for a new setting is no lost connection
    if (!this.live.connected()) return this.integrations.restarting() ? { text: RESTARTING, dismiss: null, quiet: true } : { text: NO_CONNECTION, dismiss: null };
    const loadError = this.store.loadError();
    if (loadError !== null) return { text: loadError, dismiss: null };
    const actionError = this.store.actionError();
    if (actionError !== null) return { text: actionError, dismiss: () => this.store.dismissProblem() };
    const updateFailure = this.updates.failure();
    return updateFailure === null ? null : { text: updateFailure, dismiss: () => inBackground(this.updates.dismiss()) };
  });

  constructor() {
    // EMPTY_STATE is the placeholder before the first load
    effect(() => {
      if (this.store.state() === EMPTY_STATE) return;
      // the tour starts first, so «Что нового» knows to wait for it
      untracked(() => {
        this.tour.autoStart();
        this.whatsNew.autoShow();
      });
    });
  }

  ngOnInit(): void {
    inBackground(this.profiles.load());
    inBackground(this.store.refresh());
    inBackground(this.updates.load());
    this.live.start();
  }

  protected onKeydown(event: Event): void {
    if (!this.updates.closing()) this.hotkeys.handle(event);
  }

  // an app installed or removed while the window stays open
  // the branch may have been switched in the IDE meanwhile
  protected onWindowFocus(): void {
    inBackground(this.chatApp.load());
    inBackground(this.branches.load());
  }

  protected startResize(event: PointerEvent): void {
    if (event.button !== 0 || !(event.currentTarget instanceof Element)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  // the divider keeps the pointer captured from pointerdown to pointerup
  protected resize(event: PointerEvent, panes: HTMLElement): void {
    const divider = event.currentTarget;
    if (!(divider instanceof HTMLElement) || !divider.hasPointerCapture(event.pointerId)) return;
    const area = panes.getBoundingClientRect();
    const half = divider.offsetWidth / 2;
    this.tabs.setRatio((event.clientX - area.left - half) / (area.width - 2 * half));
  }
}
