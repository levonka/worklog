import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import type { IntegrationsView, Platform } from '@worklog/model';
import { SECRET_STORE_TARGET } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';

/** Rocket.Chat: the server's address, the user id and the personal token; the token stays only in the field it was typed into and the keychain */
@Component({
  selector: 'wl-chat-connect',
  templateUrl: './chat-connect.html',
  styleUrl: './chat-connect.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-chat-connect' },
})
export class ChatConnect {
  private readonly store = inject(IntegrationsStore);

  readonly chat = input.required<IntegrationsView['chat']>();
  readonly platform = input.required<Platform>();

  protected readonly storeTarget = SECRET_STORE_TARGET;
  protected readonly changing = signal(false);
  protected readonly sending = signal(false);

  protected async save(url: HTMLInputElement, userId: HTMLInputElement, token: HTMLInputElement): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      if (await this.store.saveChat(url.value.trim(), userId.value.trim(), token.value.trim())) {
        token.value = '';
        this.changing.set(false);
      }
    } finally {
      this.sending.set(false);
    }
  }
}
