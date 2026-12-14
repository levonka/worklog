import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import type { IntegrationsView, IntegrationTask, JiraStepState, Platform, SecretKind } from '@worklog/model';
import { jiraStepsDone, RESET_RUN_TITLE, SECRET_STORE_LABEL } from '@worklog/model';
import { inBackground } from '../core/background';
import { IntegrationsStore } from './integrations-store';

type Jira = NonNullable<IntegrationsView['jira']>;

const JIRA_TASKS: readonly IntegrationTask[] = ['jira-repack', 'jira-fix', 'jira-connect'];

/** Jira on the page: the certificate file, its password and the token go straight to the server, never through an agent */
@Component({
  selector: 'wl-jira-connect',
  templateUrl: './jira-connect.html',
  styleUrl: './jira-connect.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-jira-connect' },
})
export class JiraConnect {
  protected readonly store = inject(IntegrationsStore);

  readonly jira = input.required<Jira>();
  readonly platform = input.required<Platform>();

  protected readonly resetTitle = RESET_RUN_TITLE;
  protected readonly storeLabel = SECRET_STORE_LABEL;

  private readonly unfolded = signal(false);
  /** a step done already, shown again to replace what it holds */
  protected readonly replacing = signal<ReadonlySet<'cert' | 'password' | 'token'>>(new Set());
  protected readonly sending = signal(false);

  /** one Jira run at a time: its line and «Сбросить» stand in the actions */
  protected readonly agentWorks = computed(() => JIRA_TASKS.some(task => this.store.running().has(task)));
  /** «не подключена» with a step done opens unfolded: the colleague came back to finish */
  protected readonly open = computed(() => {
    const jira = this.jira();
    // the agent sends the colleague here for the password and the token
    if (jira.state === 'error' || this.agentWorks()) return true;
    if (jira.state !== 'none') return this.unfolded();
    return this.unfolded() || Object.values(jira.steps).some(step => step === 'done' || step === 'legacy');
  });
  protected readonly ready = computed(() => jiraStepsDone(this.jira().steps));

  protected unfold(): void {
    this.unfolded.set(true);
  }

  protected shows(step: 'cert' | 'password' | 'token', state: JiraStepState): boolean {
    return state === 'todo' || this.replacing().has(step);
  }

  protected replace(step: 'cert' | 'password' | 'token'): void {
    this.unfolded.set(true);
    this.replacing.update(steps => new Set([...steps, step]));
  }

  private replaced(step: 'cert' | 'password' | 'token'): void {
    this.replacing.update(steps => new Set([...steps].filter(other => other !== step)));
  }

  protected async pickCert(event: Event): Promise<void> {
    const field = event.target;
    if (!(field instanceof HTMLInputElement)) return;
    const file = field.files?.[0];
    if (file === undefined) return;
    this.sending.set(true);
    try {
      if (await this.store.saveCert(file)) this.replaced('cert');
    } finally {
      field.value = '';
      this.sending.set(false);
    }
  }

  /** the field is emptied only once the keychain has the value */
  protected async saveSecret(kind: SecretKind, field: HTMLInputElement): Promise<void> {
    const value = field.value;
    if (value.trim() === '' || this.sending()) return;
    this.sending.set(true);
    try {
      if (await this.store.saveSecret(kind, value)) {
        field.value = '';
        this.replaced(kind === 'token' ? 'token' : 'password');
      }
    } finally {
      this.sending.set(false);
    }
  }

  protected turn(on: boolean): void {
    inBackground(this.store.set('jira', on ? 'on' : 'off'));
  }

  protected repack(): void {
    inBackground(this.store.start('jira-repack'));
  }

  protected reset(): void {
    inBackground(this.store.reset(JIRA_TASKS));
  }

  protected connect(): void {
    inBackground(this.store.start('jira-connect'));
  }

  protected fix(): void {
    inBackground(this.store.start('jira-fix'));
  }
}
