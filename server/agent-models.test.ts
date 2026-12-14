import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { agentModelViews, ownAgentModel } from './agent-models.ts';

async function home(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'worklog-agent-models-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('ownAgentModel читает модель и effort из настроек Claude Code', async t => {
  const dir = await home(t);
  await mkdir(path.join(dir, '.claude'));
  await writeFile(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', effortLevel: 'xhigh', theme: 'dark' }));
  assert.deepEqual(await ownAgentModel('claude', dir), { model: 'opus', effort: 'xhigh' });
});

test('ownAgentModel читает верх config.toml Codex, разделы ниже не трогает', async t => {
  const dir = await home(t);
  await mkdir(path.join(dir, '.codex'));
  await writeFile(path.join(dir, '.codex', 'config.toml'), 'model = "gpt-6.1-sol"\nmodel_reasoning_effort = "high"\n\n[profiles.fast]\nmodel = "gpt-mini"\n');
  assert.deepEqual(await ownAgentModel('codex', dir), { model: 'gpt-6.1-sol', effort: 'high' });
});

test('ownAgentModel без файлов или с испорченным файлом — пусто', async t => {
  const dir = await home(t);
  assert.deepEqual(await ownAgentModel('claude', dir), {});
  assert.deepEqual(await ownAgentModel('codex', dir), {});
  await mkdir(path.join(dir, '.claude'));
  await writeFile(path.join(dir, '.claude', 'settings.json'), '{ не json');
  assert.deepEqual(await ownAgentModel('claude', dir), {});
});

test('agentModelViews: по каждому установленному агенту — выбранное в Worklog и своё у агента', async t => {
  const dir = await home(t);
  assert.deepEqual(await agentModelViews(['claude', 'codex'], { claude: { effort: 'high' } }, dir), [
    { agent: 'claude', chosen: { effort: 'high' }, own: {} },
    { agent: 'codex', chosen: {}, own: {} },
  ]);
});
