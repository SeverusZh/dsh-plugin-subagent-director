/**
 * Real-Cordis lifecycle probe: a Director agent gets the card-required
 * delegation shadow, the work-tool restriction, and the default Team selection;
 * switching the blank session to standard removes all three.
 */
import { describe, it, expect } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { apply, Config, inject, name } from '../src/index.js';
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
      prepareContinuable: async () => ({}),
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
        prepareContinuable: async () => ({}),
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
        prepareContinuable: async () => ({}),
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
      prepareContinuable: async () => ({}),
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
