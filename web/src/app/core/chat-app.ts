import { inject, Injectable, signal } from '@angular/core';
import { chatAppLink } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from './api';
import { inBackground } from './background';

interface ChatAppState {
  origin: string | null;
  app: boolean;
}

/** a plain click on a link to the chat's conversation opens the Rocket.Chat app when it is installed; the link keeps its https address for copying and ⌘-click */
@Injectable({ providedIn: 'root' })
export class ChatApp {
  private readonly api = inject(ApiClient);
  private readonly current = signal<ChatAppState>({ origin: null, app: false });

  // never rejects: without an answer links open in the browser
  async load(): Promise<void> {
    try {
      this.current.set(await firstValueFrom(this.api.getChatApp()));
    } catch {
      // the connection banner already tells about a server that is down
    }
  }

  handleClick(event: Event): void {
    const { origin, app } = this.current();
    if (!(event instanceof MouseEvent) || !app || origin === null) return;
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (anchor === null || chatAppLink(anchor.href, origin) === null) return;
    event.preventDefault();
    inBackground(this.open(anchor.href));
  }

  private async open(href: string): Promise<void> {
    try {
      await firstValueFrom(this.api.openInChatApp(href));
    } catch {
      window.open(href, '_blank', 'noopener');
    }
  }
}
