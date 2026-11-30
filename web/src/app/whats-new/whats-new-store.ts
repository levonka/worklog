import { effect, inject, Injectable, signal, untracked } from '@angular/core';
import { EMPTY_STATE, isExample } from '@worklog/model';
import { inBackground } from '../core/background';
import { WorklogStore } from '../core/worklog-store';
import { Tour } from '../onboarding/tour';
import type { Release } from '@worklog/whats-new';
import { RELEASES } from '@worklog/whats-new';

/** Shows the releases the user has not seen yet once the data is loaded, after the tour when one runs */
@Injectable({ providedIn: 'root' })
export class WhatsNewStore {
  private readonly worklog = inject(WorklogStore);
  private readonly tour = inject(Tour);
  /** decided for this window, waiting for the tour to end */
  private readonly pending = signal<readonly Release[] | null>(null);
  private decided = false;

  /** what the window shows; null while closed */
  readonly shown = signal<readonly Release[] | null>(null);

  constructor() {
    effect(() => {
      const pending = this.pending();
      if (pending === null || this.tour.current() !== null) return;
      untracked(() => {
        this.pending.set(null);
        this.shown.set(pending);
      });
    });
  }

  /** by the root, right after the tour's own start and once the data is loaded: decides once for this window */
  autoShow(): void {
    if (this.decided || this.worklog.state() === EMPTY_STATE) return;
    this.decided = true;
    this.decide();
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
    if (unseen.length > 0) this.pending.set(unseen);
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
