import { inject, Injectable, signal } from '@angular/core';
import { TabsStore } from './tabs-store';

/** which call the Созвоны tab shows: a call mark anywhere opens it there */
@Injectable({ providedIn: 'root' })
export class CallNav {
  private readonly tabs = inject(TabsStore);
  private readonly current = signal<string | null>(null);

  readonly selected = this.current.asReadonly();

  select(id: string | null): void {
    this.current.set(id);
  }

  open(id: string): void {
    this.current.set(id);
    this.tabs.openTab('calls');
  }
}
