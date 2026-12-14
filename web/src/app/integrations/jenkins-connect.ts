import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { IntegrationState, JenkinsLine, Platform } from '@worklog/model';
import { SECRET_STORE_TARGET } from '@worklog/model';
import { IntegrationsStore } from './integrations-store';

const STATE_LABELS: Record<IntegrationState, string> = { on: 'Подключено', off: 'Отключено', none: 'Не подключено', error: 'Ошибка' };

/** Jenkins of the profile's builds: a login and an API token per host; the token stays only in the field it was typed into and the keychain */
@Component({
  selector: 'wl-jenkins-connect',
  templateUrl: './jenkins-connect.html',
  styleUrl: './jenkins-connect.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-jenkins-connect' },
})
export class JenkinsConnect {
  private readonly store = inject(IntegrationsStore);

  readonly jenkins = input.required<readonly JenkinsLine[]>();
  readonly platform = input.required<Platform>();

  protected readonly storeTarget = SECRET_STORE_TARGET;
  protected readonly changing = signal<string | null>(null);
  protected readonly sending = signal(false);
  protected readonly stateLabels = STATE_LABELS;
  protected readonly state = computed<IntegrationState>(() => {
    const lines = this.jenkins();
    if (lines.some(line => line.state === 'error')) return 'error';
    return lines.length > 0 && lines.every(line => line.state === 'on') ? 'on' : 'none';
  });
  /** the login of another host is the likely one: one company account */
  protected readonly knownUser = computed(() => this.jenkins().find(line => line.user !== null)?.user ?? '');

  protected editing(line: JenkinsLine): boolean {
    return line.state !== 'on' || this.changing() === line.host;
  }

  protected async save(host: string, user: HTMLInputElement, token: HTMLInputElement): Promise<void> {
    if (this.sending()) return;
    this.sending.set(true);
    try {
      if (await this.store.saveJenkins(host, user.value.trim(), token.value.trim())) {
        token.value = '';
        this.changing.set(null);
      }
    } finally {
      this.sending.set(false);
    }
  }
}
