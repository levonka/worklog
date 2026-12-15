import { computed, inject, Injectable, signal } from '@angular/core';
import type { MigrationView } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { inBackground } from '../core/background';

/** GET /api/migration, asked once for the window: how Worklog is installed and the old clone to remind of */
@Injectable({ providedIn: 'root' })
export class MigrationStore {
  private readonly api = inject(ApiClient);
  private readonly view = signal<MigrationView | null>(null);

  /** null while loading and without an answer */
  readonly mode = computed(() => this.view()?.mode ?? null);
  /** the old clone's path when it is time to remind of it */
  readonly reminder = computed(() => {
    const view = this.view();
    return view?.remind === true ? view.clone : null;
  });

  constructor() {
    inBackground(this.load());
  }

  dismiss(): void {
    this.view.update(view => (view === null ? null : { ...view, remind: false }));
    inBackground(firstValueFrom(this.api.dismissMigration()));
  }

  private async load(): Promise<void> {
    try {
      this.view.set(await firstValueFrom(this.api.getMigration()));
    } catch {
      // without an answer the mode stays unknown and there is no reminder
    }
  }
}
