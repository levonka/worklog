import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import type { IntegrationsView, Platform } from '@worklog/model';
import { SECRET_STORE_TARGET } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';

/** Kontur Talk: the space's address and the personal key; the key stays only in the field it was typed into and the keychain */
@Component({
  selector: 'wl-talk-connect',
  templateUrl: './talk-connect.html',
  styleUrl: './talk-connect.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-talk-connect' },
})
export class TalkConnect {
  private readonly store = inject(IntegrationsStore);

  readonly talk = input.required<IntegrationsView['talk']>();
  readonly platform = input.required<Platform>();

  protected readonly storeTarget = SECRET_STORE_TARGET;
  protected readonly changing = signal(false);
  protected readonly sending = signal(false);

  protected async save(url: HTMLInputElement, key: HTMLInputElement): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      if (await this.store.saveTalk(url.value.trim(), key.value.trim())) {
        key.value = '';
        this.changing.set(false);
      }
    } finally {
      this.sending.set(false);
    }
  }
}
