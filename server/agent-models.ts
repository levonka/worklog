import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Agent, AgentModel, AgentModelView } from '../shared/model.ts';

const CODEX_SECTION = /^\s*\[/;
const CODEX_MODEL = /^\s*model\s*=\s*"([^"]+)"/;
const CODEX_EFFORT = /^\s*model_reasoning_effort\s*=\s*"([^"]+)"/;

function modelOf(model: unknown, effort: unknown): AgentModel {
  return { ...(typeof model === 'string' && model !== '' ? { model } : {}), ...(typeof effort === 'string' && effort !== '' ? { effort } : {}) };
}

/** what the agent runs with when Worklog names nothing: its own user settings; unreadable — nothing known */
export async function ownAgentModel(agent: Agent, home: string): Promise<AgentModel> {
  try {
    if (agent === 'claude') {
      const settings: unknown = JSON.parse(await readFile(path.join(home, '.claude', 'settings.json'), 'utf8'));
      if (typeof settings !== 'object' || settings === null) return {};
      return modelOf('model' in settings ? settings.model : undefined, 'effortLevel' in settings ? settings.effortLevel : undefined);
    }
    const lines = (await readFile(path.join(home, '.codex', 'config.toml'), 'utf8')).split('\n');
    // only the top: a section below sets its own profile
    const end = lines.findIndex(line => CODEX_SECTION.test(line));
    const top = end === -1 ? lines : lines.slice(0, end);
    return modelOf(top.map(line => CODEX_MODEL.exec(line)?.[1]).find(Boolean), top.map(line => CODEX_EFFORT.exec(line)?.[1]).find(Boolean));
  } catch {
    return {};
  }
}

export async function agentModelViews(agents: readonly Agent[], chosen: Partial<Record<Agent, AgentModel>>, home: string): Promise<AgentModelView[]> {
  return Promise.all(agents.map(async agent => ({ agent, chosen: chosen[agent] ?? {}, own: await ownAgentModel(agent, home) })));
}
