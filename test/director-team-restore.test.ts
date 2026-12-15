/**
 * Restored Director sessions narrow inherited tools to the orchestration
 * allowlist before the Agent Teams provider adds its four task tools to the
 * Agent. The allowlist therefore follows the known inherited catalog, not the
 * transient visible set; a later per-Agent set must remain allowed.
 */
import { describe, it, expect } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import ToolsService from '@deepseek-ai/dsh-tools';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { AgentToolRegistry, NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { createScope } from '@deepseek-ai/dsh-scope';
import { restrictDirectorWorkTools } from '../src/director-policy.js';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

const TEAM_TOOLS = [
  'team_task_create',
  'team_task_get',
  'team_task_list',
  'team_task_update',
] as const;

function definition(name: string) {
  return defineTool({
    name,
    description: name,
    parameters: {},
    output: {
      schema: { type: 'object', properties: {}, additionalProperties: false },
      render: () => [{ type: 'text', text: '' }],
    },
    async execute() {
      return {};
    },
  });
}

interface HostOptions {
  teamRegistry: boolean;
}

async function host({ teamRegistry }: HostOptions) {
  const ctx = new Context();
  ctx.provide('systemPrompt', { tools: () => () => {} } as never);
  ctx.plugin(ToolsService);
  await settle();
  const tools = ctx.get('tools') as ToolsService;
  tools.setRoot(new NativeToolRegistry());
  for (const name of ['bash', 'read', 'subagent_role', 'send_message']) tools.register(definition(name));
  let team: AgentToolRegistry | undefined;
  if (teamRegistry) {
    team = new AgentToolRegistry();
    for (const name of TEAM_TOOLS) team.register(definition(name));
    tools.include(team);
  }
  const agent: { id: string; session: unknown; ctx?: unknown } = { id: 'director-1', session: {} };
  const scope = createScope(ctx, agent);
  let injected: Context | undefined;
  scope.ctx.inject(['tools'], (child) => {
    injected = child;
  });
  await settle();
  if (injected === undefined) throw new Error('tools injection missing');
  agent.ctx = injected;
  const agentTools = (injected as unknown as {
    tools: { getAll(scope?: unknown): readonly { name: string }[] };
  }).tools;
  return { tools, agent, scope, team, agentTools };
}

const namesOf = (definitions: readonly { name: string }[]): string[] => definitions.map((item) => item.name);

describe('restored Director session tool narrowing', () => {
  it('keeps Team task tools allowed when the provider adds them after the restriction', async () => {
    const h = await host({ teamRegistry: true });
    expect(namesOf(h.tools.getAll(undefined))).toEqual(expect.arrayContaining([...TEAM_TOOLS]));

    const dispose = restrictDirectorWorkTools(h.agent as never, 'subagent_role');
    expect(typeof dispose).toBe('function');
    expect(namesOf(h.agentTools.getAll(h.agent))).not.toContain('team_task_create');

    h.team!.set(h.agent as never, [...TEAM_TOOLS]);
    const visible = namesOf(h.agentTools.getAll(h.agent));
    expect(visible).toEqual(expect.arrayContaining([...TEAM_TOOLS]));
    expect(visible).not.toContain('bash');
    expect(visible).not.toContain('read');

    dispose?.();
    await h.scope.dispose();
  });

  it('does not name unregistered Team tools and keeps the restriction installed', async () => {
    const h = await host({ teamRegistry: false });
    let dispose: (() => void) | undefined;
    expect(() => {
      dispose = restrictDirectorWorkTools(h.agent as never, 'subagent_role');
    }).not.toThrow();
    expect(typeof dispose).toBe('function');
    const visible = namesOf(h.agentTools.getAll(h.agent));
    expect(visible).toEqual(expect.arrayContaining(['subagent_role', 'send_message']));
    expect(visible.some((name) => name.startsWith('team_task_'))).toBe(false);
    expect(visible).not.toContain('bash');
    expect(visible).not.toContain('read');

    dispose?.();
    await h.scope.dispose();
  });

  it('keeps Team task tools hidden while the provider has not added them', async () => {
    const h = await host({ teamRegistry: true });
    const dispose = restrictDirectorWorkTools(h.agent as never, 'subagent_role');
    const visible = namesOf(h.agentTools.getAll(h.agent));
    expect(visible).not.toContain('team_task_create');
    expect(visible).not.toContain('bash');
    expect(visible).not.toContain('read');

    dispose?.();
    await h.scope.dispose();
  });
});
