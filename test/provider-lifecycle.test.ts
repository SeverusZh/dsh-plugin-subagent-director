import { describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { apply, Config, inject, name } from '../src/index.js';
import { createMemoryDomain } from './card-fixtures.js';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 40));

describe('subagent provider lifecycle', () => {
  it('mounts and unwinds the delegation tool and Director shadow across provider events', async () => {
    const ctx = new Context();
    const memory = createMemoryDomain();
    let registered = false;
    let currentPreset = 'standard';
    let roleMounts = 0;
    let roleDisposals = 0;
    let shadowActive = 0;
    let shadowDisposed = 0;
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };
    const agent = {
      id: 'agent-1',
      session: { header: { origin: 'root' }, snapshotEvents: () => [] },
      ctx: {
        tools: {
          register: (definition: { name: string }) => {
            expect(definition.name).toBe('subagent_role');
            shadowActive += 1;
            let active = true;
            return () => {
              if (!active) return;
              active = false;
              shadowActive -= 1;
              shadowDisposed += 1;
            };
          },
          getAll: () => [{ name: 'bash' }, { name: 'read' }, { name: 'subagent_role' }],
          restrict: () => () => {},
        },
      },
    };

    ctx.provide('storageDomain', memory.facility as never);
    ctx.provide('tools', {
      register: (definition: { name: string }) => {
        if (definition.name !== 'subagent_role') return () => {};
        roleMounts += 1;
        let active = true;
        return () => {
          if (!active) return;
          active = false;
          roleDisposals += 1;
        };
      },
      restrict: () => () => {},
      guard: () => () => {},
      getAll: () => [{ name: 'bash' }],
      include: () => () => {},
    } as never);
    ctx.provide('subagents', {
      getProvider: (providerName: string) => (providerName === 'spawn' && registered ? provider : undefined),
      startActivation: async () => ({
        childId: 'x',
        result: Promise.resolve({ stopReason: 'completed', output: [] }),
        dispose: async () => {},
      }),
    } as never);
    ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
    ctx.provide('settings', { configure: () => () => {}, describe: () => [], mutate: async () => {} } as never);
    ctx.provide('agents', {
      list: () => [agent],
      get: (id: string) => (id === 'agent-1' ? agent : undefined),
    } as never);
    ctx.provide('agentPresets', {
      register: async () => async () => {},
      composedPreset: () => currentPreset,
      presetForSession: () => currentPreset,
    } as never);

    void ctx.plugin({ name, inject, apply, Config }, {});
    await settle();
    expect(roleMounts).toBe(0);
    expect(shadowActive).toBe(0);

    registered = true;
    await ctx.emit('subagent/provider-added', provider as never);
    await settle();
    expect(roleMounts).toBe(1);
    expect(roleDisposals).toBe(0);

    currentPreset = 'director';
    await ctx.emit('agent/created', { agent, source: 'startup' } as never);
    await settle();
    expect(shadowActive).toBe(1);

    await ctx.emit('subagent/provider-removed', 'other' as never);
    await settle();
    expect(roleDisposals).toBe(0);
    expect(shadowActive).toBe(1);

    await ctx.emit('subagent/provider-removed', 'spawn' as never);
    await settle();
    expect(roleDisposals).toBe(1);
    expect(shadowDisposed).toBe(1);
    expect(shadowActive).toBe(0);
    expect(roleMounts).toBe(1);

    await ctx.emit('subagent/provider-added', provider as never);
    await settle();
    expect(roleMounts).toBe(2);
    expect(shadowActive).toBe(1);
  });
});
