import { inject, Injectable, signal } from '@angular/core';
import { TabsStore } from './tabs-store';

/** which colleague the Коллеги tab shows: a mention chip anywhere opens it on its colleague */
@Injectable({ providedIn: 'root' })
export class ColleagueNav {
  private readonly tabs = inject(TabsStore);
  private readonly current = signal<string | null>(null);

  readonly selected = this.current.asReadonly();

  select(id: string | null): void {
    this.current.set(id);
  }

  open(id: string): void {
    this.current.set(id);
    this.tabs.openTab('colleagues');
  }
}
