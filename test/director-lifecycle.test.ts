/**
 * Real-Cordis lifecycle probe: a Director agent gets the card-required
 * delegation shadow, the work-tool restriction, and the default Team selection;
 * switching the blank session to standard removes all three.
 */
import { describe, it, expect, vi } from 'vitest';
import { Context, type Fiber } from '@deepseek-ai/cordis';
import * as OfficialSubagent from '@deepseek-ai/dsh-tool-subagent';
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';
import { createScope } from '@deepseek-ai/dsh-scope';
import { apply, Config, DIRECTOR_POLICY_SECTION, inject, name } from '../src/index.js';
import { createMemoryDomain } from './card-fixtures.js';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));

describe('Director preset lifecycle', () => {
  it('mounts and removes Director-only tools, restrictions, and Team defaults on preset switches', async () => {
    const ctx = new Context();
    const memory = createMemoryDomain();
    const hostTools: string[] = [];
    const shadowTools: Array<{
      name: string;
      parameters: {
        required?: string[];
        properties?: { run_in_background?: { description?: string } };
      };
    }> = [];
    const restrictions: Array<{ allow?: string[]; deny?: string[] }> = [];
    let shadowDisposed = 0;
    let restrictionDisposed = 0;
    let teamEnabled = false;
    let currentPreset = 'director';
    let cardRegistry: { getAll(scope?: unknown): readonly { name: string }[] } | undefined;

    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };
    const agent = {
      id: 'agent-1',
      session: { header: {}, snapshotEvents: () => [] },
      ctx: {
        tools: {
          register: (definition: {
            name: string;
            parameters: {
              required?: string[];
              properties?: { run_in_background?: { description?: string } };
            };
          }) => {
            shadowTools.push(definition);
            return () => {
              shadowDisposed += 1;
            };
          },
          getAll: () => [{ name: 'bash' }, { name: 'read' }, { name: 'subagent_role' }],
          restrict: (filter: { allow?: string[]; deny?: string[] }) => {
            restrictions.push(filter);
            return () => {
              restrictionDisposed += 1;
            };
          },
        },
      },
    };

    ctx.provide('storageDomain', memory.facility as never);
    ctx.provide('tools', {
      register: (definition: { name: string }) => {
        hostTools.push(definition.name);
        return () => {};
      },
      restrict: () => () => {},
      guard: () => () => {},
      getAll: () => [{ name: 'bash' }],
      include: (registry: { getAll(scope?: unknown): readonly { name: string }[] }) => {
        cardRegistry = registry;
        return () => {};
      },
    } as never);
    ctx.provide('subagents', {
      getProvider: (name: string) => (name === 'spawn' ? provider : undefined),
      startActivation: async () => ({ childId: 'x', result: Promise.resolve({ stopReason: 'completed', output: [] }), dispose: async () => {} }),
    } as never);
    ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
    ctx.provide('settings', { configure: () => () => {}, describe: () => [], mutate: async () => {} } as never);
    ctx.provide('agents', { list: () => [], get: (id: string) => (id === 'agent-1' ? agent : undefined) } as never);
    ctx.provide('agentTeams', {
      setEnabled: async (_agent: unknown, enabled: boolean) => {
        teamEnabled = enabled;
      },
      isEnabled: () => teamEnabled,
    } as never);
    ctx.provide('agentPresets', {
      register: async () => async () => {},
      composedPreset: () => currentPreset,
      presetForSession: () => currentPreset,
    } as never);

    void ctx.plugin({ name, inject, apply, Config }, {});
    await settle();
    expect(hostTools).toContain('subagent_role');

    await ctx.emit('agent/created', { agent, source: 'startup' } as never);
    await settle();
    const shadow = shadowTools.find((tool) => tool.name === 'subagent_role');
    expect(shadow).toBeDefined();
    expect(shadow?.parameters.required).toContain('role');
    expect(shadow?.parameters.properties?.run_in_background?.description).toContain('Defaults to true');
    expect(restrictions).toHaveLength(1);
    expect(teamEnabled).toBe(true);
    expect(cardRegistry?.getAll(agent).map((tool) => tool.name).sort()).toEqual([
      'subagent_card_create',
      'subagent_card_get',
      'subagent_card_search',
      'subagent_card_update',
    ]);

    currentPreset = 'standard';
    await ctx.emit('agent-preset/selected', 'agent-1', 'standard');
    await settle();
    expect(shadowDisposed).toBe(1);
    expect(restrictionDisposed).toBe(1);
    expect(teamEnabled).toBe(true);
    expect(cardRegistry?.getAll(agent)).toEqual([]);
  });

  it('re-narrows the Director tool catalog when the Team mode changes', async () => {
    const ctx = new Context();
    const memory = createMemoryDomain();
    const restrictions: Array<{ allow?: string[]; deny?: string[] }> = [];
    let teamEnabled = true;
    const agent = {
      id: 'agent-1',
      session: { header: {}, snapshotEvents: () => [] },
      ctx: {
        tools: {
          register: () => () => {},
          getAll: () => [
            { name: 'subagent_role' },
            { name: 'team_task_create' },
            { name: 'bash' },
          ],
          restrict: (filter: { allow?: string[]; deny?: string[] }) => {
            restrictions.push(filter);
            return () => {};
          },
        },
      },
    };
    ctx.provide('storageDomain', memory.facility as never);
    ctx.provide('tools', {
      register: () => () => {},
      restrict: () => () => {},
      guard: () => () => {},
      getAll: () => [{ name: 'bash' }],
      include: () => () => {},
    } as never);
    ctx.provide('subagents', {
      getProvider: () => ({
        name: 'spawn',
        capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
        inheritsParentContext: false,
        continuable: true,
      }),
      startActivation: async () => ({
        childId: 'x',
        result: Promise.resolve({ stopReason: 'completed', output: [] }),
        dispose: async () => {},
      }),
    } as never);
    ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
    ctx.provide('settings', { configure: () => () => {}, describe: () => [], mutate: async () => {} } as never);
    ctx.provide('agents', { list: () => [agent], get: () => agent } as never);
    ctx.provide('agentTeams', {
      setEnabled: async () => {},
      isEnabled: () => teamEnabled,
    } as never);
    ctx.provide('agentPresets', {
      register: async () => async () => {},
      composedPreset: () => 'director',
      presetForSession: () => 'director',
    } as never);

    void ctx.plugin({ name, inject, apply, Config }, {});
    await settle();
    await ctx.emit('agent/created', { agent, source: 'startup' } as never);
    await settle();
    expect(restrictions.length).toBeGreaterThanOrEqual(1);
    expect(restrictions[restrictions.length - 1]?.allow).toContain('team_task_create');

    teamEnabled = false;
    const beforeModeChange = restrictions.length;
    await ctx.emit('session/event', { id: 'session-1' } as never, { type: 'team/mode', enabled: false } as never);
    await settle();
    expect(restrictions.length).toBeGreaterThan(beforeModeChange);
  });

  it('enables the board before the first catalog narrowing on a preset switch', async () => {
    const ctx = new Context();
    const memory = createMemoryDomain();
    const restrictions: Array<{ allow?: string[]; deny?: string[] }> = [];
    let teamEnabled = false;
    let currentPreset = 'standard';
    const agent = {
      id: 'agent-1',
      session: { header: {}, snapshotEvents: () => [] },
      ctx: {
        tools: {
          register: () => () => {},
          getAll: () => [
            { name: 'subagent_role' },
            ...(teamEnabled ? [{ name: 'team_task_create' }] : []),
            { name: 'bash' },
          ],
          restrict: (filter: { allow?: string[]; deny?: string[] }) => {
            restrictions.push(filter);
            return () => {};
          },
        },
      },
    };
    ctx.provide('storageDomain', memory.facility as never);
    ctx.provide('tools', {
      register: () => () => {},
      restrict: () => () => {},
      guard: () => () => {},
      getAll: () => [{ name: 'bash' }],
      include: () => () => {},
    } as never);
    ctx.provide('subagents', {
      getProvider: () => ({
        name: 'spawn',
        capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
        inheritsParentContext: false,
        continuable: true,
      }),
      startActivation: async () => ({
        childId: 'x',
        result: Promise.resolve({ stopReason: 'completed', output: [] }),
        dispose: async () => {},
      }),
    } as never);
    ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
    ctx.provide('settings', { configure: () => () => {}, describe: () => [], mutate: async () => {} } as never);
    ctx.provide('agents', { list: () => [agent], get: () => agent } as never);
    ctx.provide('agentTeams', {
      setEnabled: async (_agent: unknown, enabled: boolean) => {
        teamEnabled = enabled;
      },
      isEnabled: () => teamEnabled,
    } as never);
    ctx.provide('agentPresets', {
      register: async () => async () => {},
      composedPreset: () => currentPreset,
      presetForSession: () => currentPreset,
    } as never);

    void ctx.plugin({ name, inject, apply, Config }, {});
    await settle();
    expect(restrictions).toHaveLength(0);

    currentPreset = 'director';
    await ctx.emit('agent-preset/selected', 'agent-1', 'director');
    await settle();
    expect(teamEnabled).toBe(true);
    expect(restrictions).toHaveLength(1);
    expect(restrictions[0]?.allow).toContain('team_task_create');
  });
});
function raceHarness() {
  const ctx = new Context();
  const memory = createMemoryDomain();
  const restrictions: Array<{ allow?: string[]; deny?: string[] }> = [];
  const shadowTools: Array<{ name: string }> = [];
  let cardRegistry: { getAll(scope?: unknown): readonly { name: string }[] } | undefined;
  let currentPreset = 'standard';
  let releaseTeam!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseTeam = resolve;
  });
  const agent = {
    id: 'agent-1',
    session: { header: {}, snapshotEvents: () => [] },
    ctx: {
      tools: {
        register: (definition: { name: string }) => {
          shadowTools.push(definition);
          return () => {};
        },
        getAll: () => [{ name: 'subagent_role' }, { name: 'bash' }],
        restrict: (filter: { allow?: string[]; deny?: string[] }) => {
          restrictions.push(filter);
          return () => {};
        },
      },
    },
  };
  ctx.provide('storageDomain', memory.facility as never);
  ctx.provide('tools', {
    register: () => () => {},
    restrict: () => () => {},
    guard: () => () => {},
    getAll: () => [{ name: 'bash' }],
    include: (registry: { getAll(scope?: unknown): readonly { name: string }[] }) => {
      cardRegistry = registry;
      return () => {};
    },
  } as never);
  ctx.provide('subagents', {
    getProvider: () => ({
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    }),
    startActivation: async () => ({
      childId: 'x',
      result: Promise.resolve({ stopReason: 'completed', output: [] }),
      dispose: async () => {},
    }),
  } as never);
  ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
  ctx.provide('settings', { configure: () => () => {}, describe: () => [], mutate: async () => {} } as never);
  ctx.provide('agents', { list: () => [agent], get: () => agent } as never);
  ctx.provide('agentTeams', {
    setEnabled: async () => {
      await gate;
    },
    isEnabled: () => false,
  } as never);
  ctx.provide('agentPresets', {
    register: async () => async () => {},
    composedPreset: () => currentPreset,
    presetForSession: () => currentPreset,
  } as never);
  return {
    ctx,
    agent,
    restrictions,
    shadowTools,
    cardRegistry: () => cardRegistry,
    setPreset: (preset: string) => {
      currentPreset = preset;
    },
    release: () => releaseTeam(),
  };
}

describe('Director preset switch race', () => {
  it('drops a selection continuation that a later standard selection superseded', async () => {
    const h = raceHarness();
    void h.ctx.plugin({ name, inject, apply, Config }, {});
    await settle();

    h.setPreset('director');
    await h.ctx.emit('agent-preset/selected', 'agent-1', 'director');
    await settle();
    expect(h.shadowTools).toHaveLength(0);

    h.setPreset('standard');
    await h.ctx.emit('agent-preset/selected', 'agent-1', 'standard');
    await settle();
    expect(h.restrictions).toHaveLength(0);

    h.release();
    await settle();
    expect(h.shadowTools).toHaveLength(0);
    expect(h.restrictions).toHaveLength(0);
    expect(h.cardRegistry()?.getAll(h.agent)).toEqual([]);
  });

  it('drops a creation continuation that a later standard selection superseded', async () => {
    const h = raceHarness();
    void h.ctx.plugin({ name, inject, apply, Config }, {});
    await settle();

    h.setPreset('director');
    await h.ctx.emit('agent/created', { agent: h.agent, source: 'startup' } as never);
    await settle();
    expect(h.shadowTools).toHaveLength(0);

    h.setPreset('standard');
    await h.ctx.emit('agent-preset/selected', 'agent-1', 'standard');
    await settle();

    h.release();
    await settle();
    expect(h.shadowTools).toHaveLength(0);
    expect(h.restrictions).toHaveLength(0);
    expect(h.cardRegistry()?.getAll(h.agent)).toEqual([]);
  });
});

function toolDefinition(toolName: string) {
  return defineTool({
    name: toolName,
    description: toolName,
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

function namesOf(definitions: readonly { name: string }[]): string[] {
  return definitions.map((definition) => definition.name);
}

async function realToolsHarness(header: Record<string, unknown> = {}) {
  const ctx = new Context();
  const memory = createMemoryDomain();
  const provider = {
    name: 'spawn',
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
    inheritsParentContext: false,
    continuable: true,
  };
  const currentPreset = 'director';
  let teamEnabled = false;
  let listCalls = 0;
  let policy: (context: unknown) => string = () => '';
  const hostEntries: Array<{ options: { name: string }; fiber: Pick<Fiber, 'state' | 'effectiveConfig'> }> = [];
  for (const providerName of ['codex', 'codex-luna', 'codex-sol', 'claude-code']) {
    const family = providerName === 'claude-code' ? 'claude-code' : 'codex';
    hostEntries.push({
      options: { name: `@deepseek-ai/dsh-subagent-${family}` },
      fiber: { state: 2, effectiveConfig: { providerName } },
    });
  }
  ctx.provide('loader', { entries: () => hostEntries } as never);

  ctx.provide('systemPrompt', {
    tools: () => () => {},
    section: (section: { name: string; text: typeof policy }) => {
      if (section.name === DIRECTOR_POLICY_SECTION) policy = section.text;
      return () => {};
    },
    context: () => () => {},
    getSectionOrder: () => 10,
    getContextOrder: () => 10,
  } as never);
  void ctx.plugin(ToolsService);
  await settle();
  const tools = ctx.get('tools') as ToolsService;
  tools.setRoot(new NativeToolRegistry());
  for (const toolName of ['bash', 'read', 'send_message', 'subagent', 'subagent_fork']) {
    tools.register(toolDefinition(toolName));
  }

  const agent = {
    id: 'director-1',
    session: { header, snapshotEvents: () => [] },
    options: {},
    model: { current: () => ({ provider: 'parent', model: 'parent-model' }) },
    ctx: undefined as Context | undefined,
  };
  const scope = createScope(ctx, agent);
  let injected: Context | undefined;
  scope.ctx.inject(['tools'], (child) => {
    injected = child;
  });
  await settle();
  if (injected === undefined) throw new Error('tools injection missing');
  agent.ctx = injected;

  ctx.provide('storageDomain', memory.facility as never);
  const startActivation = vi.fn(async (spec: { name?: string }) => ({
    name: spec.name ?? 'worker',
    childId: 'x',
    result: Promise.resolve({ stopReason: 'completed', output: [] }),
    dispose: async () => {},
  }));
  ctx.provide('subagents', {
    getProvider: (providerName: string) => providerName === 'spawn' ? provider : {
      name: providerName,
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      inheritsParentContext: false,
    },
    resolveMaxDepth: () => undefined,
    startActivation,
  } as never);
  ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
  ctx.provide('settings', { configure: () => () => {}, describe: () => [], mutate: async () => {} } as never);
  ctx.provide('agents', {
    list: () => {
      listCalls += 1;
      return [agent];
    },
    get: (id: string) => (id === agent.id ? agent : undefined),
  } as never);
  ctx.provide('agentTeams', {
    setEnabled: async (_agent: unknown, enabled: boolean) => {
      teamEnabled = enabled;
    },
    isEnabled: () => teamEnabled,
  } as never);
  ctx.provide('agentPresets', {
    register: async () => async () => {},
    composedPreset: () => currentPreset,
    presetForSession: () => currentPreset,
  } as never);

  return {
    ctx,
    tools,
    agent,
    scope,
    startActivation,
    hostEntries,
    policy: () => policy({ agent }),
    official: (toolName: string, provider: string) => {
      const fiber = ctx.plugin(OfficialSubagent, { provider, toolName, maxDepth: 'provider-managed' });
      hostEntries.push({ options: { name: '@deepseek-ai/dsh-tool-subagent' }, fiber });
      return fiber;
    },
    guard: (name: string, definition = tools.get(name, agent)) =>
      tools.checkGuards({ name, definition, agent } as never),
    listCalls: () => listCalls,
    visible: () => tools.getAll(agent),
  };
}

describe('Director dynamic tool catalog', () => {
  it('accepts exact native tool names and rejects wildcard or unrelated names', () => {
    expect(Config({ directorNativeTools: [] }).directorNativeTools).toEqual([]);
    for (const invalid of ['bash', 'subagent', 'subagent_fork', 'subagent_codex_*', 'subagent_claude_code_', null]) {
      expect(() => Config({ directorNativeTools: [invalid] })).toThrow();
    }
  });

  it('keeps the other provider and the card path when one binding disappears', async () => {
    const h = await realToolsHarness();
    const codex = await h.official('subagent_codex', 'codex');
    const claude = await h.official('subagent_claude_code', 'claude-code');
    const director = await h.ctx.plugin({ name, inject, apply, Config }, {});
    expect(h.policy()).toContain('subagent_codex');
    expect(h.policy()).toContain('subagent_claude_code');
    const provider = h.hostEntries.find(({ options }) => options.name.endsWith('subagent-claude-code'))!;
    provider.fiber = { state: 4, effectiveConfig: {} };
    expect(h.guard('subagent_claude_code')).toBeDefined();
    expect(h.policy()).not.toContain('subagent_claude_code');
    expect(h.guard('subagent_codex')).toBeUndefined();
    expect(h.guard('subagent_role')).toBeUndefined();
    await director.dispose();
    await codex.dispose();
    await claude.dispose();
    await h.scope.dispose();
  });

  it('mentions per-call effort only for visible fixed-model Codex definitions that advertise it', async () => {
    const h = await realToolsHarness();
    const legacy = await h.official('subagent_codex', 'codex');
    const provider = 'codex-sol';
    const toolName = 'subagent_codex_sol';
    const tool = defineTool({
      name: toolName,
      description: 'Fixed model',
      guidance: h.tools.get('subagent_codex')!.guidance!,
      parameters: { reasoning_effort: { type: 'string', enum: ['high', 'xhigh'] } },
      output: { schema: { type: 'object', properties: {}, additionalProperties: false }, render: () => [] },
      async execute() { return {}; },
    });
    h.hostEntries.push({
      options: { name: '@deepseek-ai/dsh-tool-subagent' },
      fiber: { state: 2, effectiveConfig: { toolName, provider, maxDepth: 'provider-managed' } },
    });
    const release = h.tools.register(tool);
    const director = await h.ctx.plugin({ name, inject, apply, Config }, {});
    expect(h.policy().split('\n').filter(line => line.includes('reasoning_effort'))).toEqual([
      expect.stringContaining('For subagent_codex_sol, honor'),
    ]);
    expect(h.guard(toolName)).toBeUndefined();
    const unshadow = h.agent.ctx!.tools.register({ ...tool });
    expect(h.guard(toolName)).toBeDefined();
    expect(h.policy()).not.toContain('reasoning_effort');
    unshadow();
    release();
    expect(h.policy()).not.toContain('reasoning_effort');
    await director.dispose();
    await legacy.dispose();
    await h.scope.dispose();
  });

  it('rejects a global replacement pointing to a local, unrelated or wrong-family backend', async () => {
    const h = await realToolsHarness();
    const toolName = 'subagent_codex';
    const original = h.official(toolName, 'codex');
    await original;
    const director = h.ctx.plugin({ name, inject, apply, Config }, {});
    await director;
    expect(h.guard(toolName)).toBeUndefined();
    await original.dispose();
    for (const provider of ['spawn', 'fork', 'other', 'claude-code']) {
      const replacement = h.official(toolName, provider);
      await replacement;
      expect(h.guard(toolName, h.tools.get(toolName))).toBeDefined();
      expect(h.policy()).not.toContain(toolName);
      await vi.waitFor(() => expect(namesOf(h.visible())).not.toContain(toolName));
      await replacement.dispose();
    }
    await director.dispose();
    await h.scope.dispose();
  });

  it.each([
    ['subagent_codex', 'codex'],
    ['subagent_claude_code', 'claude-code'],
    ['subagent_codex_sol', 'codex-sol'],
    ['subagent_codex_luna', 'codex-luna'],
  ])('routes %s through the Host tool without card overrides', async (toolName, provider) => {
    const h = await realToolsHarness();
    const director = h.ctx.plugin({ name, inject, apply, Config }, {});
    await director;
    expect(h.policy()).not.toContain('one-shot');
    const external = h.official(toolName, provider);
    await external;
    await vi.waitFor(() => expect(namesOf(h.visible())).toContain(toolName));
    const tool = h.tools.get(toolName, h.agent)!;
    expect(tool).toBe(h.tools.get(toolName));
    expect(h.guard(toolName)).toBeUndefined();
    expect(h.policy()).toContain(toolName);
    expect(h.policy()).toContain('one-shot');
    expect(h.policy()).not.toContain(provider === 'claude-code' ? 'Codex' : 'Claude Code');
    expect(h.tools.get('subagent_role', h.agent)?.parameters.required).toContain('role');
    const signal = new AbortController().signal;
    const result = await tool.execute({ name: 'audit', description: 'Independent review', prompt: 'Review the diff.' }, { agent: h.agent, signal } as never);
    expect(result).toEqual({ kind: 'activation', name: 'audit' });
    expect(h.startActivation).toHaveBeenCalledExactlyOnceWith({
      name: 'audit', provider, parent: h.agent, delivery: 'parent', signal,
      label: 'Independent review', prompt: [{ type: 'text', text: 'Review the diff.' }],
    });
    await external.dispose();
    expect(namesOf(h.visible())).not.toContain(toolName);
    expect(h.policy()).not.toContain(toolName);
    expect(h.guard(toolName, tool)).toBeDefined();
    await director.dispose();
    await h.scope.dispose();
  });

  it('admits only explicitly configured names and denies a scoped replacement', async () => {
    const h = await realToolsHarness();
    const alias = 'subagent_claude_code_custom';
    const custom = h.official(alias, 'claude-code');
    await custom;
    const codex = h.official('subagent_codex', 'codex');
    await codex;
    const director = h.ctx.plugin({ name, inject, apply, Config }, { directorNativeTools: [alias] });
    await director;
    expect(h.guard(alias)).toBeUndefined();
    expect(h.policy()).toContain(alias);
    for (const blocked of ['subagent_codex', 'subagent', 'subagent_fork', 'bash', 'read']) {
      expect(namesOf(h.visible())).not.toContain(blocked);
      expect(h.guard(blocked, h.tools.get(blocked))).toBeDefined();
    }
    const original = h.tools.get(alias)!;
    const lift = h.agent.ctx!.tools.register({ ...original, execute: async () => ({}) });
    expect(h.guard(alias)).toBeDefined();
    expect(h.policy()).not.toContain(alias);
    lift();
    await vi.waitFor(() => expect(h.guard(alias)).toBeUndefined());
    await director.dispose();
    await custom.dispose();
    await codex.dispose();
    await h.scope.dispose();
  });

  it.each([
    [{ origin: 'subagent' }, {}],
    [{ delegationDepth: 1 }, {}],
    [{ origin: 'side' }, {}],
    [{}, { directorNativeTools: [] }],
  ])('preserves card-only routing for %j with %j', async (header, config) => {
    const h = await realToolsHarness(header);
    const external = h.official('subagent_codex', 'codex');
    await external;
    const director = h.ctx.plugin({ name, inject, apply, Config }, config);
    await director;
    expect(namesOf(h.visible())).toContain('subagent_role');
    expect(namesOf(h.visible())).not.toContain('subagent_codex');
    expect(h.guard('subagent_codex', h.tools.get('subagent_codex'))).toBeDefined();
    expect(h.policy()).not.toContain('Codex');
    expect(h.policy()).toContain('Start every subagent through subagent_role');
    await director.dispose();
    await external.dispose();
    await h.scope.dispose();
  });

  it('rejects a non-delegation tool using a bundle name and unlisted aliases', async () => {
    const h = await realToolsHarness();
    const external = h.official('subagent_codex_other', 'codex-other');
    await external;
    h.tools.register(toolDefinition('subagent_claude_code'));
    const director = h.ctx.plugin({ name, inject, apply, Config }, {});
    await director;
    for (const toolName of ['subagent_codex_other', 'subagent_claude_code']) {
      expect(namesOf(h.visible())).not.toContain(toolName);
      expect(h.guard(toolName, h.tools.get(toolName))).toBeDefined();
      expect(h.policy()).not.toContain(toolName);
    }
    await director.dispose();
    await external.dispose();
    await h.scope.dispose();
  });

  it('re-narrows when an allowlisted tool appears in the same turn as mount', async () => {
    const h = await realToolsHarness();
    const fiber = h.ctx.plugin({ name, inject, apply, Config }, {});
    await fiber;
    expect(namesOf(h.visible())).not.toContain('bash');
    expect(namesOf(h.visible())).not.toContain('timeline_tree');

    let changes = 0;
    h.ctx.on('tools/change', () => {
      changes += 1;
    });
    h.tools.register(toolDefinition('timeline_tree'));
    await settle();
    const visible = namesOf(h.visible());
    expect(visible).toContain('timeline_tree');
    expect(visible).not.toContain('bash');
    expect(visible).not.toContain('read');
    const converged = changes;
    expect(converged).toBeGreaterThan(1);
    await settle();
    expect(changes).toBe(converged);

    await fiber.dispose();
    await h.scope.dispose();
  });

  it('re-narrows when an allowlisted tool appears right after a scheduled refresh', async () => {
    const h = await realToolsHarness();
    const fiber = h.ctx.plugin({ name, inject, apply, Config }, {});
    await fiber;
    await settle();
    h.tools.register(toolDefinition('timeline_tree'));
    const refreshed = new Promise<void>((resolve) => {
      const dispose = h.ctx.on('tools/change', () => {
        dispose();
        resolve();
      });
    });
    await refreshed;
    h.tools.register(toolDefinition('timeline_tasks'));
    await settle();
    const visible = namesOf(h.visible());
    expect(visible).toContain('timeline_tasks');
    expect(visible).not.toContain('bash');

    await fiber.dispose();
    await h.scope.dispose();
  });

  it('catches a registration made synchronously by another restriction listener', async () => {
    const h = await realToolsHarness();
    const director = h.ctx.plugin({ name, inject, apply, Config }, {});
    await director;
    let lifted = false;
    let registered = false;
    const unlisten = h.ctx.on('tools/change', () => {
      if (namesOf(h.visible()).includes('bash')) lifted = true;
      else if (lifted && !registered) {
        registered = true;
        h.tools.register(toolDefinition('timeline_tasks'));
      }
    });
    h.tools.register(toolDefinition('timeline_tree'));
    await vi.waitFor(() => expect(namesOf(h.visible())).toContain('timeline_tasks'));
    expect(registered).toBe(true);
    expect(namesOf(h.visible())).not.toContain('bash');
    unlisten();
    await director.dispose();
    await h.scope.dispose();
  });

  it('cancels a pending refresh on unload and leaves no restriction behind', async () => {
    const h = await realToolsHarness();
    const fiber = h.ctx.plugin({ name, inject, apply, Config }, {});
    await fiber;
    await settle();
    expect(namesOf(h.visible())).not.toContain('bash');

    h.tools.register(toolDefinition('timeline_tree'));
    await fiber.dispose();
    const callsAfterDispose = h.listCalls();
    await settle();
    expect(h.listCalls()).toBe(callsAfterDispose);
    const visible = namesOf(h.visible());
    expect(visible).toContain('bash');
    expect(visible).toContain('read');

    await h.scope.dispose();
  });
});
