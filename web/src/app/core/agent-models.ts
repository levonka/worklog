import type { AgentModelView } from '@worklog/model';
import { AGENT_APP_LABELS, AGENT_EFFORTS, CLAUDE_MODELS } from '@worklog/model';

export interface ModelChoice {
  value: string;
  label: string;
}

/** the empty value: Worklog names nothing, the agent runs as its own settings say */
function asAgent(view: AgentModelView, own: string | undefined): ModelChoice {
  return { value: '', label: `Как в ${AGENT_APP_LABELS[view.agent]}${own === undefined ? '' : ` (${own})`}` };
}

/** Claude's aliases; a full name kept in the settings stays among them */
export function claudeModelChoices(view: AgentModelView): ModelChoice[] {
  const chosen = view.chosen.model;
  const names: readonly string[] = chosen === undefined || CLAUDE_MODELS.some(alias => alias === chosen) ? CLAUDE_MODELS : [...CLAUDE_MODELS, chosen];
  return [asAgent(view, view.own.model), ...names.map(name => ({ value: name, label: name }))];
}

export function effortChoices(view: AgentModelView): ModelChoice[] {
  return [asAgent(view, view.own.effort), ...AGENT_EFFORTS[view.agent].map(level => ({ value: level, label: level }))];
}

/** what the Codex field shows while empty */
export function codexModelPlaceholder(view: AgentModelView): string {
  return `Как в Codex${view.own.model === undefined ? '' : ` (${view.own.model})`}`;
}
