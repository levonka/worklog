import { inject, Injectable, signal } from '@angular/core';
import type { BranchesState } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from './api';
import { messageOf } from './error-message';

/** The directions' branches the server found, the checked-out one and the checkout by the button */
@Injectable({ providedIn: 'root' })
export class BranchesStore {
  private readonly api = inject(ApiClient);
  private readonly current = signal<BranchesState | null>(null);
  private readonly busy = signal<string | null>(null);
  private readonly failed = signal<Readonly<Record<string, string>>>({});

  readonly state = this.current.asReadonly();
  /** the branch being checked out */
  readonly switching = this.busy.asReadonly();
  /** branch → why its checkout was refused */
  readonly errors = this.failed.asReadonly();

  // never rejects: without an answer the last one stays
  async load(): Promise<void> {
    try {
      this.current.set(await firstValueFrom(this.api.getBranches()));
      this.failed.set({});
    } catch {
      // the connection banner already tells about a server that is down
    }
  }

  async checkout(branch: string): Promise<void> {
    if (this.busy() !== null) return;
    this.busy.set(branch);
    this.failed.set({});
    try {
      this.current.set(await firstValueFrom(this.api.checkoutBranch(branch)));
    } catch (error) {
      this.failed.set({ [branch]: messageOf(error, 'Не удалось перейти на ветку') });
    } finally {
      this.busy.set(null);
    }
  }
}
