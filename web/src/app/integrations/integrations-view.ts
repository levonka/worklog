import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { Editor, IntegrationLine, IntegrationState, IntegrationTask, JenkinsLine, Platform, Terminal } from '@worklog/model';
import { AGENT_LABELS, RESET_RUN_TITLE, TERMINALS_BY_PLATFORM } from '@worklog/model';
import { inBackground } from '../core/background';
import { AgentAction } from './agent-action';
import { ChatConnect } from './chat-connect';
import { ChatBot } from './chat-bot';
import { JenkinsConnect } from './jenkins-connect';
import { IntegrationsStore } from './integrations-store';
import { JiraConnect } from './jira-connect';
import { TalkConnect } from './talk-connect';

export const STATE_LABELS: Record<IntegrationState, string> = { on: 'Подключено', none: 'Не подключено', off: 'Отключено', error: 'Ошибка' };
const TERMINAL_LABELS: Record<Terminal, string> = { warp: 'Warp', iterm: 'iTerm2', terminal: 'Терминал', 'windows-terminal': 'Windows Terminal', powershell: 'PowerShell' };
const EDITOR_LABELS: Record<Editor, string> = { jetbrains: 'JetBrains', vscode: 'VS Code', cursor: 'Cursor' };
const NO_EDITOR = 'none';

interface Choice {
  value: string;
  label: string;
}

/** Projected content goes to the end of the header: the pane puts its own controls there */
@Component({
  selector: 'wl-integrations-view',
  imports: [JiraConnect, TalkConnect, ChatConnect, ChatBot, JenkinsConnect, AgentAction],
  templateUrl: './integrations-view.html',
  styleUrl: './integrations-view.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-integrations-view' },
})
export class IntegrationsView {
  protected readonly store = inject(IntegrationsStore);
  protected readonly stateLabels = STATE_LABELS;
  protected readonly agentLabels = AGENT_LABELS;
  protected readonly resetTitle = RESET_RUN_TITLE;
  protected readonly transcribeTasks: readonly IntegrationTask[] = ['transcribe-connect', 'transcribe-fix', 'transcribe-remove'];
  protected readonly secondAgentTasks: readonly IntegrationTask[] = ['second-agent-connect', 'second-agent-fix'];
  /** «Удалить» of the transcription asks once more in its row */
  protected readonly confirmingRemove = signal(false);

  constructor() {
    inBackground(this.store.load());
  }

  protected check(): void {
    inBackground(this.store.load());
  }

  protected start(task: IntegrationTask): void {
    this.confirmingRemove.set(false);
    inBackground(this.store.start(task));
  }

  protected allJenkinsOn(lines: readonly JenkinsLine[]): boolean {
    return lines.every(line => line.state === 'on');
  }

  protected reset(tasks: readonly IntegrationTask[]): void {
    inBackground(this.store.reset(tasks));
  }

  protected switchOffSecondAgent(): void {
    inBackground(this.store.set('second-agent', 'off'));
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

  /** the same value as now sends nothing: the server would restart for nothing */
  protected async choose(setting: 'terminal' | 'editor', current: string, event: Event): Promise<void> {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.value === current) return;
    // a refusal leaves the saved value, and so does the list
    if (!(await this.store.set(setting, select.value))) select.value = current;
  }

  protected dotClass(line: IntegrationLine): string {
    return `iv__dot iv__dot_${line.state}`;
  }
}
