import { effect, inject, Injectable, signal, untracked } from '@angular/core';
import { EMPTY_STATE, isExample } from '@worklog/model';
import { inBackground } from '../core/background';
import { WorklogStore } from '../core/worklog-store';
import { Tour } from '../onboarding/tour';
import type { Release } from '@worklog/whats-new';
import { RELEASES } from '@worklog/whats-new';

/** Shows the releases the user has not seen yet, once the window has its data and no tour runs */
@Injectable({ providedIn: 'root' })
export class WhatsNewStore {
  private readonly worklog = inject(WorklogStore);
  private readonly tour = inject(Tour);
  private readonly watching = signal(false);
  private decided = false;

  /** what the window shows; null while closed */
  readonly shown = signal<readonly Release[] | null>(null);

  constructor() {
    effect(() => {
      const loaded = this.worklog.state() !== EMPTY_STATE;
      const touring = this.tour.current() !== null;
      if (!this.watching() || this.decided || !loaded || touring) return;
      this.decided = true;
      untracked(() => this.decide());
    });
  }

  /** by the window's root, like the tour: shows or marks the new releases once the data is loaded and no tour runs */
  autoShow(): void {
    this.watching.set(true);
  }

  /** from the sidebar: the releases not seen yet, else the latest one */
  open(): void {
    const unseen = this.unseen();
    this.shown.set(unseen.length > 0 ? unseen : RELEASES.slice(0, 1));
  }

  close(): void {
    this.shown.set(null);
    this.markSeen();
  }

  private decide(): void {
    const seen = this.worklog.onboarding().whatsNewSeen;
    // a new install learns the app from the tour, not from the history of its releases
    if (seen === undefined && !this.usedBefore()) {
      this.markSeen();
      return;
    }
    const unseen = this.unseen();
    if (unseen.length > 0) this.shown.set(unseen);
  }

  private unseen(): readonly Release[] {
    const seen = this.worklog.onboarding().whatsNewSeen;
    return seen === undefined ? RELEASES : RELEASES.filter(release => release.id > seen);
  }

  private markSeen(): void {
    const newest = RELEASES.at(0)?.id;
    const seen = this.worklog.onboarding().whatsNewSeen;
    if (newest === undefined || (seen !== undefined && seen >= newest)) return;
    inBackground(this.worklog.setOnboarding({ whatsNewSeen: newest }));
  }

  /** data from before this window had «Что нового»: a closed tour, hidden first steps or own work */
  private usedBefore(): boolean {
    const state = this.worklog.state();
    const onboarding = this.worklog.onboarding();
    return onboarding.tourClosedAt !== undefined || onboarding.stepsHidden === true || state.dailies.length > 0 || state.directions.some(direction => !isExample(direction));
  }
}
