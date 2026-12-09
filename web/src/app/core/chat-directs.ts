import { computed, inject, Injectable, signal } from '@angular/core';
import type { ChatDirects } from '@worklog/model';
import { chatUnreadIds } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from './api';
import { WorklogStore } from './worklog-store';

/** the user's direct conversations as the server last polled them; colleagues with messages after their «прочитано до» mark */
@Injectable({ providedIn: 'root' })
export class ChatDirectsStore {
  private readonly api = inject(ApiClient);
  private readonly store = inject(WorklogStore);
  private readonly current = signal<ChatDirects>({ origin: null, directs: [], checkedAt: null, error: null });

  readonly unread = computed(() => {
    const { directs, origin } = this.current();
    return new Set(chatUnreadIds(directs, this.store.state().colleagues, origin));
  });

  // never rejects: without an answer the last list stays
  async load(): Promise<void> {
    try {
      this.current.set(await firstValueFrom(this.api.getChatDirects()));
    } catch {
      // the connection banner already tells about a server that is down
    }
  }
}
