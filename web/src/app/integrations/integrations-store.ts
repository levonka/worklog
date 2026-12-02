import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { IntegrationSetting, IntegrationsView, IntegrationTask, SecretKind } from '@worklog/model';
import { baseBranch } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { inBackground } from '../core/background';
import { messageOf } from '../core/error-message';
import { ProfileStore } from '../core/profile-store';
import { WorklogStore } from '../core/worklog-store';

const CHUNK = 0x8000;

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += CHUNK) text += String.fromCharCode(...bytes.subarray(start, start + CHUNK));
  return btoa(text);
}

/** The «Интеграции» page: loaded once the page is opened, read again after a restart and when an agent's setup run ends */
@Injectable({ providedIn: 'root' })
export class IntegrationsStore {
  private readonly api = inject(ApiClient);
  private readonly worklog = inject(WorklogStore);
  private readonly profiles = inject(ProfileStore);
  private readonly current = signal<IntegrationsView | null>(null);
  private readonly busy = signal(false);
  private readonly waitingRestart = signal(false);
  private readonly error = signal<string | null>(null);
  private watched = false;

  readonly view = this.current.asReadonly();
  readonly loading = this.busy.asReadonly();
  /** after a setting was sent, until the restarted server answers */
  readonly restarting = this.waitingRestart.asReadonly();
  readonly failure = this.error.asReadonly();
  /** setup runs the agent has not finished yet */
  readonly running = computed<ReadonlySet<IntegrationTask>>(
    () => new Set(this.worklog.activeRuns().flatMap(run => (run.integration === undefined ? [] : [run.integration]))),
  );

  constructor() {
    // a run that ended may have connected something
    let before = 0;
    effect(() => {
      const now = this.running().size;
      if (now < before && this.watched) untracked(() => inBackground(this.load()));
      before = now;
    });
  }

  async load(): Promise<void> {
    this.watched = true;
    this.busy.set(true);
    try {
      this.current.set(await firstValueFrom(this.api.integrations()));
      this.error.set(null);
      this.waitingRestart.set(false);
    } catch (error) {
      // while the server restarts the window waits for the reconnect, not for an answer
      if (!this.waitingRestart()) this.error.set(messageOf(error, 'Интеграции недоступны'));
    } finally {
      this.busy.set(false);
    }
  }

  /** after a reconnect: a restarted server has the new settings */
  reloadIfWatched(): void {
    if (this.watched) inBackground(this.load());
  }

  async set(setting: IntegrationSetting, value: string): Promise<void> {
    this.error.set(null);
    try {
      await firstValueFrom(this.api.setIntegration(setting, value));
      this.waitingRestart.set(true);
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось поменять настройку'));
    }
  }

  async saveCert(file: File): Promise<boolean> {
    this.error.set(null);
    try {
      const jira = await firstValueFrom(this.api.saveJiraCert(base64(new Uint8Array(await file.arrayBuffer()))));
      this.withJira(jira);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось сохранить сертификат'));
      return false;
    }
  }

  /** true once the keychain has it; the value stays only in the field it was typed into */
  async saveSecret(kind: SecretKind, value: string): Promise<boolean> {
    this.error.set(null);
    try {
      this.withJira(await firstValueFrom(this.api.saveJiraSecret(kind, value)));
      return true;
    } catch (error) {
      this.error.set(messageOf(error, kind === 'token' ? 'Не удалось сохранить токен' : 'Не удалось сохранить пароль'));
      return false;
    }
  }

  /** the agent in a terminal tab with the setup phrase; a second press while it works starts nothing */
  async start(task: IntegrationTask): Promise<void> {
    if (this.running().has(task)) return;
    this.error.set(null);
    try {
      await this.worklog.startAgent({ template: 'integration', integration: task, include: [], extra: '', branch: baseBranch(this.profiles.profile()) });
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось запустить агента'));
    }
  }

  private withJira(jira: IntegrationsView['jira']): void {
    const view = this.current();
    if (view !== null) this.current.set({ ...view, jira });
  }
}
