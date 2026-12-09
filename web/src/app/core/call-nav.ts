import { inject, Injectable, signal } from '@angular/core';
import { readChoice, writeChoice } from './stored-choice';
import { TabsStore } from './tabs-store';

const STORAGE_KEY = 'worklog.call.v1';

/** which call the Созвоны tab shows: a call mark anywhere opens it there */
@Injectable({ providedIn: 'root' })
export class CallNav {
  private readonly tabs = inject(TabsStore);
  private readonly current = signal<string | null>(readChoice(STORAGE_KEY));

  readonly selected = this.current.asReadonly();

  select(id: string | null): void {
    this.current.set(id);
    writeChoice(STORAGE_KEY, id);
  }

  open(id: string): void {
    this.select(id);
    this.tabs.openTab('calls');
  }
}
