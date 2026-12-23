import { DOCUMENT } from '@angular/common';
import { afterNextRender, computed, effect, inject, Injectable, Injector, signal, untracked } from '@angular/core';
import type { Direction } from '@worklog/model';
import { AgentSheet } from '../core/agent-sheet';
import { readChoice, writeChoice } from '../core/stored-choice';
import { directionIdOf } from '../core/tabs-layout';
import { TabsStore } from '../core/tabs-store';
import { WorklogStore } from '../core/worklog-store';
import { Tour } from '../onboarding/tour';
import { WhatsNewStore } from '../whats-new/whats-new-store';

const STORAGE_KEY = 'worklog.recent.v1';
const RECENT_SHOWN = 5;
/** more than shown: the ones on screen and the deleted are left out */
const RECENT_KEPT = 20;
const NOTE_MS = 2_000;

/** Whether the palette is open, the directions opened last, and what it says on the top bar's button after closing */
@Injectable({ providedIn: 'root' })
export class PaletteStore {
  private readonly tabs = inject(TabsStore);
  private readonly worklog = inject(WorklogStore);
  private readonly tour = inject(Tour);
  private readonly whatsNew = inject(WhatsNewStore);
  private readonly agentSheet = inject(AgentSheet);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);

  private readonly shown = signal(false);
  private readonly said = signal<string | null>(null);
  /** newest first */
  private readonly recentIds = signal<readonly string[]>(savedIds());
  private noteTimer: ReturnType<typeof setTimeout> | undefined;
  private before: Element | null = null;

  readonly open = this.shown.asReadonly();
  readonly note = this.said.asReadonly();
  readonly recent = computed<Direction[]>(() => {
    const { active, split } = this.tabs.layout();
    return this.recentIds()
      .filter(id => `direction:${id}` !== active && `direction:${id}` !== split)
      .map(id => this.worklog.directionById(id))
      .filter(direction => direction !== undefined)
      .slice(0, RECENT_SHOWN);
  });

  constructor() {
    effect(() => {
      const tab = this.tabs.focusedTab();
      const id = tab === null ? null : directionIdOf(tab);
      if (id !== null) untracked(() => this.visited(id));
    });
  }

  toggle(): void {
    if (this.shown()) {
      this.close();
      return;
    }
    if (this.tour.current() !== null || this.whatsNew.shown() !== null || this.agentSheet.target() !== null) return;
    this.before = this.document.activeElement;
    this.shown.set(true);
  }

  /** `restoreFocus` off: something else opens and takes the focus */
  close(restoreFocus = true): void {
    this.shown.set(false);
    const before = this.before;
    this.before = null;
    if (!restoreFocus || !(before instanceof HTMLElement)) return;
    // the window under the palette is inert until the next render
    afterNextRender(() => before.focus({ preventScroll: true }), { injector: this.injector });
  }

  say(text: string): void {
    clearTimeout(this.noteTimer);
    this.said.set(text);
    this.noteTimer = setTimeout(() => this.said.set(null), NOTE_MS);
  }

  private visited(id: string): void {
    // the tour opens tabs by itself
    if (this.recentIds()[0] === id || this.tour.current() !== null) return;
    this.recentIds.update(ids => [id, ...ids.filter(other => other !== id)].slice(0, RECENT_KEPT));
    writeChoice(STORAGE_KEY, this.recentIds().join(' '));
  }
}

function savedIds(): string[] {
  return (readChoice(STORAGE_KEY) ?? '').split(' ').filter(id => id !== '');
}
