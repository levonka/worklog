import { ChangeDetectionStrategy, Component, computed, inject, linkedSignal, signal } from '@angular/core';
import type { AgentModelView, Editor, IntegrationLine, IntegrationSetting, IntegrationsView, Platform, Terminal } from '@worklog/model';
import { AGENT_APP_LABELS, agentModelProblem, BRANCH_KEYS, branchFromTemplate, isBranchSeparator, isBranchTemplate, TERMINALS_BY_PLATFORM, profileUploadText, ticketKeyExamples } from '@worklog/model';
import { claudeModelChoices, codexModelPlaceholder, effortChoices } from '../core/agent-models';
import type { ModelChoice } from '../core/agent-models';
import { inBackground } from '../core/background';
import { ProfileStore } from '../core/profile-store';
import { IntegrationsStore } from '../integrations/integrations-store';

const TERMINAL_LABELS: Record<Terminal, string> = { warp: 'Warp', iterm: 'iTerm2', terminal: 'Терминал', 'windows-terminal': 'Windows Terminal', powershell: 'PowerShell' };
const EDITOR_LABELS: Record<Editor, string> = { jetbrains: 'JetBrains', vscode: 'VS Code', cursor: 'Cursor' };
const NO_EDITOR = 'none';

type BranchView = NonNullable<IntegrationsView['branch']>;

interface Choice {
  value: string;
  label: string;
}

/** Projected content goes to the end of the header: the pane puts its own controls there */
@Component({
  selector: 'wl-settings-view',
  templateUrl: './settings-view.html',
  styleUrl: './settings-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-settings-view' },
})
export class SettingsView {
  protected readonly store = inject(IntegrationsStore);
  private readonly profiles = inject(ProfileStore);

  protected readonly keysMark = BRANCH_KEYS;
  protected readonly agentApps = AGENT_APP_LABELS;
  private readonly branch = computed(() => this.store.view()?.branch ?? null);
  protected readonly template = linkedSignal(() => this.branch()?.template ?? '');
  protected readonly separator = linkedSignal(() => this.branch()?.separator ?? '');
  protected readonly templateValid = computed(() => this.template() === '' || isBranchTemplate(this.template()));
  protected readonly separatorValid = computed(() => this.separator() === '' || isBranchSeparator(this.separator()));
  protected readonly example = computed(() => {
    const branch = this.branch();
    if (branch === null) return '';
    const template = this.template() !== '' && this.templateValid() ? this.template() : profileTemplate(branch);
    const separator = this.separator() !== '' && this.separatorValid() ? this.separator() : branch.profile.separator;
    return branchFromTemplate(template, separator, ticketKeyExamples(this.profiles.profile()));
  });

  protected readonly sendingProfile = signal(false);
  protected readonly uploadText = profileUploadText;

  constructor() {
    inBackground(this.store.load());
  }

  protected profileState(profile: IntegrationLine): string {
    if (profile.state === 'error') return profile.detail;
    if (profile.state !== 'on') return 'Не загружен';
    return profile.detail === '' ? 'Загружен' : `Загружен · ${profile.detail}`;
  }

  /** the field is emptied: the same file, corrected, must be a change again */
  protected async pickProfile(field: HTMLInputElement): Promise<void> {
    const file = field.files?.[0];
    if (file === undefined || this.sendingProfile()) return;
    this.sendingProfile.set(true);
    try {
      await this.store.uploadProfile(file);
    } finally {
      field.value = '';
      this.sendingProfile.set(false);
    }
  }

  protected profileTemplate(branch: BranchView): string {
    return profileTemplate(branch);
  }

  /** a value the server already holds sends nothing: it would restart for nothing */
  protected async saveTemplate(branch: BranchView): Promise<void> {
    if (!this.templateValid() || this.template() === (branch.template ?? '')) return;
    if (!(await this.store.set('branch-template', this.template()))) this.template.set(branch.template ?? '');
  }

  protected async saveSeparator(branch: BranchView): Promise<void> {
    if (!this.separatorValid() || this.separator() === (branch.separator ?? '')) return;
    if (!(await this.store.set('branch-separator', this.separator()))) this.separator.set(branch.separator ?? '');
  }

  protected async resetBranch(): Promise<void> {
    if (await this.store.set('branch-template', '')) await this.store.set('branch-separator', '');
  }

  /** only this system's terminals */
  protected terminals(value: Terminal, installed: readonly Terminal[], platform: Platform): Choice[] {
    const own = TERMINALS_BY_PLATFORM[platform];
    const found = installed.filter(name => own.includes(name));
    const names = found.includes(value) || !own.includes(value) ? found : [value, ...found];
    return names.map(name => ({ value: name, label: found.includes(name) ? TERMINAL_LABELS[name] : `${TERMINAL_LABELS[name]} — не найден` }));
  }

  protected editors(value: Editor | null, installed: readonly Editor[]): Choice[] {
    const names = value === null || installed.includes(value) ? installed : [value, ...installed];
    return [...names.map(name => ({ value: name, label: installed.includes(name) ? EDITOR_LABELS[name] : `${EDITOR_LABELS[name]} — не найден` })), { value: NO_EDITOR, label: 'Нет' }];
  }

  protected editorValue(value: Editor | null): string {
    return value ?? NO_EDITOR;
  }

  protected claudeModels(line: AgentModelView): ModelChoice[] {
    return claudeModelChoices(line);
  }

  protected efforts(line: AgentModelView): ModelChoice[] {
    return effortChoices(line);
  }

  protected codexPlaceholder(line: AgentModelView): string {
    return codexModelPlaceholder(line);
  }

  protected async chooseModel(setting: IntegrationSetting, current: string, event: Event): Promise<void> {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.value === current) return;
    if (!(await this.store.set(setting, select.value))) select.value = current;
  }

  /** a name the server would refuse goes back at once, with the reason as the field's hint */
  protected async saveCodexModel(field: HTMLInputElement, current: string): Promise<void> {
    const value = field.value.trim();
    if (value === current) return;
    const problem = value === '' ? null : agentModelProblem('codex', { model: value });
    field.title = problem ?? '';
    if (problem !== null || !(await this.store.set('codex-model', value))) field.value = current;
  }

  /** the same value as now sends nothing: the server would restart for nothing */
  protected async choose(setting: 'terminal' | 'editor', current: string, event: Event): Promise<void> {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.value === current) return;
    // a refusal leaves the saved value, and so does the list
    if (!(await this.store.set(setting, select.value))) select.value = current;
  }
}

function profileTemplate(branch: BranchView): string {
  return `${branch.profile.prefix}${BRANCH_KEYS}`;
}
