import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal } from '@angular/core';
import type { BotView } from '@worklog/model';
import { AGENT_EFFORTS } from '@worklog/model';
import { BotStore } from '../bot/bot-store';

/** The chat bot: answers the allowed colleagues' questions by the code, from the user's account, with a mark */
@Component({
  selector: 'wl-chat-bot',
  templateUrl: './chat-bot.html',
  styleUrl: './chat-bot.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-chat-bot' },
})
export class ChatBot {
  private readonly store = inject(BotStore);

  protected readonly efforts = AGENT_EFFORTS.claude;
  protected readonly view = this.store.view;
  protected readonly failure = this.store.failure;
  protected readonly people = linkedSignal(() => this.view()?.settings.people ?? []);
  protected readonly lacks = computed(() => {
    const ready = this.view()?.ready;
    if (ready === undefined) return [];
    return [...(ready.chat ? [] : ['Сначала подключите Rocket.Chat']), ...(ready.claude ? [] : ['Нужен Claude Code']), ...(ready.code ? [] : ['Нужны папка проекта и ветка в профиле'])];
  });
  protected readonly on = computed(() => this.view()?.settings.on === true);
  protected readonly canTurnOn = computed(() => this.lacks().length === 0 && (this.view()?.settings.people.length ?? 0) > 0);

  protected stateText(state: BotView['state']): string {
    if (state.status === 'off') return 'Выключен';
    if (state.status === 'connecting') return 'Подключается…';
    if (state.status === 'live') return 'Включён — слушает чат';
    return `Нет связи: ${state.error ?? ''}`;
  }

  protected toggle(): void {
    void this.store.setOn(!this.on());
  }

  protected addPerson(login: HTMLInputElement): void {
    const value = login.value.trim();
    if (value === '') return;
    if (!this.people().includes(value)) this.people.update(people => [...people, value]);
    login.value = '';
  }

  protected removePerson(login: string): void {
    this.people.update(people => people.filter(p => p !== login));
  }

  protected async save(trigger: HTMLInputElement, model: HTMLInputElement, effort: HTMLSelectElement, limit: HTMLInputElement, prefix: HTMLInputElement, style: HTMLTextAreaElement): Promise<void> {
    const saved = await this.store.saveSettings({
      people: this.people(),
      trigger: trigger.value.trim(),
      model: model.value.trim(),
      effort: effort.value === '' ? null : effort.value,
      limit: Number(limit.value),
      prefix: prefix.value.trim(),
    });
    if (saved && style.value.trim() !== (this.view()?.style ?? '')) await this.store.saveStyle(style.value);
  }
}
