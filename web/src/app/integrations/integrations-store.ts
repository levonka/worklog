import { computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import type { IntegrationSetting, IntegrationsView, IntegrationTask, ProfileUpload, SecretKind } from '@worklog/model';
import { baseBranch, integrationFailures } from '@worklog/model';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../core/api';
import { Clock } from '../core/clock';
import { inBackground } from '../core/background';
import { messageOf } from '../core/error-message';
import { ProfileStore } from '../core/profile-store';
import { WorklogStore } from '../core/worklog-store';

const CHUNK = 0x8000;
/** a profile takes a few kilobytes; the server refuses a body over 1 MB */
const MAX_PROFILE_BYTES = 128 * 1024;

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
  private readonly clock = inject(Clock);
  private readonly current = signal<IntegrationsView | null>(null);
  private readonly busy = signal(false);
  private readonly waitingRestart = signal(false);
  private readonly error = signal<string | null>(null);
  private readonly uploaded = signal<ProfileUpload | null>(null);
  /** pressed, the run not in the data yet: a second press must not start a second agent */
  private readonly starting = signal<ReadonlySet<IntegrationTask>>(new Set());
  private watched = false;

  readonly view = this.current.asReadonly();
  readonly loading = this.busy.asReadonly();
  /** after a setting was sent, until the restarted server answers */
  readonly restarting = this.waitingRestart.asReadonly();
  readonly failure = this.error.asReadonly();
  /** what the last uploaded profile did to the sidebar links; outlives the restart, not a reload of the window */
  readonly profileUpload = this.uploaded.asReadonly();
  /** setup runs the agent has not finished yet */
  readonly running = computed<ReadonlySet<IntegrationTask>>(
    () => new Set([...this.starting(), ...this.worklog.activeRuns().flatMap(run => (run.integration === undefined ? [] : [run.integration]))]),
  );

  /** why the latest finished run of a task did not work out */
  readonly failures = computed(() => {
    this.clock.today();
    return integrationFailures(this.worklog.state().runs, new Date());
  });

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

  /** true once the server took it and restarts */
  async set(setting: IntegrationSetting, value: string): Promise<boolean> {
    this.error.set(null);
    try {
      await firstValueFrom(this.api.setIntegration(setting, value));
      this.waitingRestart.set(true);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось поменять настройку'));
      return false;
    }
  }

  /** true once the server saved the profile and restarts */
  async uploadProfile(file: File): Promise<boolean> {
    this.error.set(null);
    this.uploaded.set(null);
    if (file.size > MAX_PROFILE_BYTES) {
      this.error.set('Это не профиль компании: файл слишком большой');
      return false;
    }
    try {
      this.uploaded.set(await firstValueFrom(this.api.uploadProfile(await file.text())));
      this.waitingRestart.set(true);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось загрузить профиль'));
      return false;
    }
  }

  async saveCert(file: File): Promise<boolean> {
    this.error.set(null);
    try {
      const restarts = this.jiraPolls();
      const jira = await firstValueFrom(this.api.saveJiraCert(base64(new Uint8Array(await file.arrayBuffer()))));
      this.withJira(jira);
      if (restarts) this.waitingRestart.set(true);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось сохранить сертификат'));
      return false;
    }
  }

  /** true once the keychain has it; the value stays only in the field it was typed into */
  async saveSecret(kind: SecretKind, value: string): Promise<boolean> {
    this.error.set(null);
    // a running poller holds the old secret: the server restarts and the window waits for it
    const restarts = this.jiraPolls();
    try {
      // copying adds spaces around a token; a password is kept exactly as typed
      this.withJira(await firstValueFrom(this.api.saveJiraSecret(kind, kind === 'token' ? value.trim() : value)));
      if (restarts) this.waitingRestart.set(true);
      return true;
    } catch (error) {
      this.error.set(messageOf(error, kind === 'token' ? 'Не удалось сохранить токен' : 'Не удалось сохранить пароль'));
      return false;
    }
  }

  /** the space's address and, when typed, the personal key; true once saved */
  async saveTalk(url: string, key: string): Promise<boolean> {
    this.error.set(null);
    try {
      const talk = await firstValueFrom(this.api.saveTalk(url, key));
      const view = this.current();
      if (view !== null) this.current.set({ ...view, talk });
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось сохранить Толк'));
      return false;
    }
  }

  /** the chat's address, the user id and, when typed, the personal token; true once saved */
  async saveChat(url: string, userId: string, token: string): Promise<boolean> {
    this.error.set(null);
    try {
      const chat = await firstValueFrom(this.api.saveChat(url, userId, token));
      const view = this.current();
      if (view !== null) this.current.set({ ...view, chat });
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось сохранить Rocket.Chat'));
      return false;
    }
  }

  /** the login and API token of one Jenkins; true once the keychain has them */
  async saveJenkins(host: string, user: string, token: string): Promise<boolean> {
    this.error.set(null);
    try {
      const jenkins = await firstValueFrom(this.api.saveJenkins(host, user, token));
      const view = this.current();
      if (view !== null) this.current.set({ ...view, jenkins });
      return true;
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось сохранить токен Jenkins'));
      return false;
    }
  }

  /** the agent in a terminal tab with the setup phrase; a second press while it works starts nothing */
  async start(task: IntegrationTask): Promise<void> {
    if (this.running().has(task)) return;
    this.error.set(null);
    this.starting.update(tasks => new Set([...tasks, task]));
    try {
      await this.worklog.startAgent({ template: 'integration', integration: task, include: [], extra: '', branch: baseBranch(this.profiles.profile()) });
    } catch (error) {
      this.error.set(messageOf(error, 'Не удалось запустить агента'));
    } finally {
      this.starting.update(tasks => new Set([...tasks].filter(other => other !== task)));
    }
  }

  /** runs of these tasks stuck after their tab was closed: finished with an unknown result */
  async reset(tasks: readonly IntegrationTask[]): Promise<void> {
    const stuck = this.worklog.activeRuns().filter(run => run.integration !== undefined && tasks.includes(run.integration));
    await Promise.all(stuck.map(run => this.worklog.finishAgent(run.id, true)));
  }

  /** Jira on, working or not: the server restarts after a new secret or certificate */
  private jiraPolls(): boolean {
    const state = this.current()?.jira?.state;
    return state === 'on' || state === 'error';
  }

  private withJira(jira: IntegrationsView['jira']): void {
    const view = this.current();
    if (view !== null) this.current.set({ ...view, jira });
  }
}
