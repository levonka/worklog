import { DOCUMENT } from '@angular/common';
import { inject, Injectable, signal } from '@angular/core';
import type { BotEntry, BotSettings, BotView } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { messageOf } from '../core/error-message';

const REFUSED = 'Сервер не принял изменение';

/** what of an entry is news: its answer or its failure */
const keyOf = (entry: BotEntry): string => `${entry.id}:${entry.answeredAt ?? ''}:${entry.failure ?? ''}:${entry.unsent === true ? 'unsent' : ''}`;

function titleOf(entry: BotEntry): string {
  const who = entry.name ?? entry.login;
  if (entry.unsent === true) return `Бот не смог отправить ответ ${who}`;
  return entry.failure === undefined ? `Бот ответил ${who}` : `Бот не ответил ${who}`;
}

/** The chat bot: its settings, state and latest answers; loaded by the live updates; an answer the window saw come is a notification */
@Injectable({ providedIn: 'root' })
export class BotStore {
  private readonly api = inject(ApiClient);
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly current = signal<BotView | null>(null);
  private readonly error = signal<string | null>(null);
  /** null until the first load: what was there before the window opened is no news */
  private seen: Set<string> | null = null;

  readonly view = this.current.asReadonly();
  readonly failure = this.error.asReadonly();

  // never rejects: without an answer the last view stays
  async load(): Promise<void> {
    try {
      this.take(await firstValueFrom(this.api.getBot()));
    } catch {
      // the connection banner already tells about a server that is down
    }
  }

  async setOn(on: boolean): Promise<void> {
    // a click: the only moment Chrome lets the window ask for notifications
    const notification = this.window?.Notification;
    if (on && notification !== undefined && notification.permission === 'default') void notification.requestPermission();
    try {
      this.take(await firstValueFrom(this.api.setBotOn(on)));
      this.error.set(null);
    } catch (error) {
      this.error.set(messageOf(error, REFUSED));
    }
  }

  async saveStyle(style: string): Promise<boolean> {
    try {
      this.take(await firstValueFrom(this.api.saveBotStyle(style)));
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, REFUSED));
      return false;
    }
  }

  async saveSettings(settings: Omit<BotSettings, 'on'>): Promise<boolean> {
    try {
      this.take(await firstValueFrom(this.api.saveBotSettings(settings)));
      this.error.set(null);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, REFUSED));
      return false;
    }
  }

  private take(view: BotView): void {
    const fresh = view.entries.filter(entry => (entry.answeredAt !== undefined || entry.failure !== undefined || entry.unsent === true) && this.seen !== null && !this.seen.has(keyOf(entry)));
    this.seen = new Set(view.entries.map(keyOf));
    this.current.set(view);
    for (const entry of fresh.reverse()) this.notify(entry);
  }

  private notify(entry: BotEntry): void {
    const notification = this.window?.Notification;
    if (notification === undefined || notification.permission !== 'granted') return;
    const shown = new notification(titleOf(entry), { body: entry.question, tag: `worklog-bot-${entry.id}` });
    shown.onclick = () => {
      this.window?.open(entry.link, '_blank', 'noopener');
      shown.close();
    };
  }
}
