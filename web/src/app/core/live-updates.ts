import { inject, Injectable, signal } from '@angular/core';
import { BranchesStore } from './branches-store';
import { ChatApp } from './chat-app';
import { ChatDirectsStore } from './chat-directs';
import { JiraHealthStore } from './jira-health';
import { ProfileStore } from './profile-store';
import { WorklogStore } from './worklog-store';
import { inBackground } from './background';
import { IntegrationsStore } from '../integrations/integrations-store';
import { UpdateStore } from '../update/update-store';
import { BotStore } from '../bot/bot-store';

const RECONNECT_MS = 3_000;

@Injectable({ providedIn: 'root' })
export class LiveUpdates {
  private readonly store = inject(WorklogStore);
  private readonly jira = inject(JiraHealthStore);
  private readonly branches = inject(BranchesStore);
  private readonly profiles = inject(ProfileStore);
  private readonly chatApp = inject(ChatApp);
  private readonly chatDirects = inject(ChatDirectsStore);
  private readonly updates = inject(UpdateStore);
  private readonly integrations = inject(IntegrationsStore);
  private readonly bot = inject(BotStore);
  private readonly isConnected = signal(true);
  private started = false;

  readonly connected = this.isConnected.asReadonly();

  start(): void {
    if (this.started) return;
    this.started = true;
    this.connect();
  }

  private connect(): void {
    const source = new EventSource('/api/live');
    // also on every reconnect: changes made while the stream was down sent no event
    source.addEventListener('open', () => {
      this.isConnected.set(true);
      this.reload();
      // a restarted server may have a different profile and new settings, the chat address too
      inBackground(this.profiles.load());
      inBackground(this.chatApp.load());
      this.integrations.reloadIfWatched();
    });
    source.addEventListener('error', () => {
      this.isConnected.set(false);
      // the browser retries on its own unless it gave up, e.g. after a non-200 answer
      if (source.readyState !== EventSource.CLOSED) return;
      source.close();
      setTimeout(() => this.connect(), RECONNECT_MS);
    });
    source.addEventListener('change', () => this.reload());
  }

  // the update status too: a found version comes as a change, a new server as a reconnect
  private reload(): void {
    inBackground(this.store.refresh());
    inBackground(this.jira.load());
    inBackground(this.branches.load());
    inBackground(this.updates.load());
    inBackground(this.chatDirects.load());
    inBackground(this.bot.load());
  }
}
