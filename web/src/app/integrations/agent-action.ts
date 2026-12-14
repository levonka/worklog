import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import type { IntegrationTask } from '@worklog/model';
import { RESET_RUN_TITLE } from '@worklog/model';
import { inBackground } from '../core/background';
import { IntegrationsStore } from './integrations-store';

/** an integration handed to the agent in a terminal at any moment: the button, the running line with «Сбросить», the last failure */
@Component({
  selector: 'wl-agent-action',
  templateUrl: './agent-action.html',
  styleUrl: './agent-action.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'wl-agent-action' },
})
export class AgentAction {
  protected readonly store = inject(IntegrationsStore);

  readonly task = input.required<IntegrationTask>();
  readonly hint = input('');

  protected readonly resetTitle = RESET_RUN_TITLE;

  protected start(): void {
    inBackground(this.store.start(this.task()));
  }

  protected reset(): void {
    inBackground(this.store.reset([this.task()]));
  }
}
