import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import type { IntegrationLine, IntegrationState, IntegrationTask, JenkinsLine } from '@worklog/model';
import { AGENT_LABELS, RESET_RUN_TITLE } from '@worklog/model';
import { inBackground } from '../core/background';
import { TabsStore } from '../core/tabs-store';
import { AgentAction } from './agent-action';
import { ChatConnect } from './chat-connect';
import { ChatBot } from './chat-bot';
import { JenkinsConnect } from './jenkins-connect';
import { IntegrationsStore } from './integrations-store';
import { JiraConnect } from './jira-connect';
import { TalkConnect } from './talk-connect';

export const STATE_LABELS: Record<IntegrationState, string> = { on: 'Подключено', none: 'Не подключено', off: 'Отключено', error: 'Ошибка' };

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
  protected readonly tabs = inject(TabsStore);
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

  protected dotClass(line: IntegrationLine): string {
    return `iv__dot iv__dot_${line.state}`;
  }
}
