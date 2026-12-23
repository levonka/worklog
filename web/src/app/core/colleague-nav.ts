import { inject, Injectable, signal } from '@angular/core';
import { readChoice, writeChoice } from './stored-choice';
import { TabsStore } from './tabs-store';

const STORAGE_KEY = 'worklog.colleague.v1';

/** which colleague the Коллеги tab shows: a mention chip anywhere opens it on its colleague */
@Injectable({ providedIn: 'root' })
export class ColleagueNav {
  private readonly tabs = inject(TabsStore);
  private readonly current = signal<string | null>(readChoice(STORAGE_KEY));

  private readonly openings = signal(0);

  readonly selected = this.current.asReadonly();
  /** grows with every `open`: the tab drops its own search, which could hide the colleague */
  readonly opened = this.openings.asReadonly();

  select(id: string | null): void {
    this.current.set(id);
    writeChoice(STORAGE_KEY, id);
  }

  open(id: string): void {
    this.select(id);
    this.openings.update(count => count + 1);
    this.tabs.openTab('colleagues');
  }
}
