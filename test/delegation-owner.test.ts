/**
 * Regression test for issue #10 and the 0.2.2 flat activation spec: the
 * background delegation path must hand the exact live parent Agent and the
 * whole request body at the top level of `SubagentActivationSpec`. The old
 * `request` wrapper is not part of the 0.2.2+ host contract.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { createDelegationTool } from '../src/delegation-tool.js';
import { createCardService } from './card-fixtures.js';
import {
  clearResidentHandles,
  closeResident,
  noteAgentDisposed,
  noteSubagentEnd,
  noteSubagentStart,
  trackResident,
} from '../src/resident-handles.js';

describe('delegation background owner (issue #10, 0.2.x startActivation)', () => {
  beforeEach(() => {
    clearResidentHandles();
  });

  it('passes the calling parent and request body at the flat activation spec', async () => {
    const activations: Array<{
      provider: string;
      label: string;
      delivery: string;
      parent: unknown;
      prompt: unknown;
      maxDepth?: number;
      signal: AbortSignal;
      request?: unknown;
    }> = [];
    const ctx = {
      get(key: string) {
        if (key === 'llm') return undefined;
        if (key === 'settings') return undefined;
        return undefined;
      },
      subagents: {
        startActivation: async (spec: {
          provider: string;
          label: string;
          delivery: string;
          parent: unknown;
          prompt: unknown;
          maxDepth?: number;
          signal: AbortSignal;
          request?: unknown;
        }) => {
          activations.push({
            provider: spec.provider,
            label: spec.label,
            delivery: spec.delivery,
            parent: spec.parent,
            prompt: spec.prompt,
            maxDepth: spec.maxDepth,
            signal: spec.signal,
            request: spec.request,
          });
          return { childId: 'child-session-1', result: Promise.resolve({ stopReason: 'completed', output: [] }), dispose: async () => {} };
        },
      },
      logger: { info() {}, warn() {} },
    } as unknown as Context;

    const parentAgent = { id: 'parent-session-1', options: {} };
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      // Not continuable → one-shot external child → 'background' kind.
    };

    const tool = createDelegationTool({
      ctx,
      config: { subagentProvider: 'spawn', backgroundMode: 'one-shot', enableRunInBackground: true, maxDepth: 2 },
      provider: provider as never,
      getSettings: () => ({}),
    });

    const exec = {
      agent: parentAgent,
      signal: new AbortController().signal,
    };

    const result = await tool.execute(
      { description: 'demo task', prompt: 'do it', run_in_background: true },
      exec as never,
    );

    expect(result).toEqual({ kind: 'background', jobId: 'child-session-1' });
    expect(activations).toHaveLength(1);
    expect(activations[0].provider).toBe('spawn');
    expect(activations[0].label).toBe('demo task');
    expect(activations[0].delivery).toBe('parent');
    expect(activations[0].parent).toBe(parentAgent);
    expect(activations[0].prompt).toEqual([{ type: 'text', text: 'do it' }]);
    expect(activations[0].maxDepth).toBe(2);
    expect(activations[0].request).toBeUndefined();
    expect(activations[0].signal).toBe(exec.signal);
  });

  it('tracks the activation receipt when the provider is continuable', async () => {
    const dispose = vi.fn(async () => {});
    const ctx = {
      get: () => undefined,
      subagents: {
        startActivation: async () => ({
          childId: 'child-session-2',
          result: Promise.resolve({ stopReason: 'completed', output: [] }),
          dispose,
        }),
      },
      logger: { info() {}, warn() {} },
    } as unknown as Context;

    const parentAgent = { id: 'parent-session-2', options: {} };
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };

    const tool = createDelegationTool({
      ctx,
      config: { subagentProvider: 'spawn', backgroundMode: 'continuable', enableRunInBackground: true },
      provider: provider as never,
      getSettings: () => ({}),
    });

    const result = await tool.execute(
      { description: 'demo task', prompt: 'do it' },
      { agent: parentAgent, signal: new AbortController().signal } as never,
    );

    expect(result).toEqual({ kind: 'continuable', subagentId: 'child-session-2' });
    await expect(closeResident('parent-session-2', 'child-session-2')).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe('delegation activation registration with delayed card usage persistence', () => {
  interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T | PromiseLike<T>): void;
    reject(reason?: unknown): void;
  }

  const deferred = <T = void>(): Deferred<T> => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  it('does not let a delayed background receipt overwrite a later same-id start without a receipt', async () => {
    clearResidentHandles();
    const { service: cards } = createCardService();
    await cards.ready();
    await cards.put(
      { id: 'reviewer', name: 'Reviewer', delegationGuidance: 'Review.', systemPrompt: 'Prompt.' },
      { create: true },
    );
    const useStarted = deferred();
    const useRelease = deferred();
    vi.spyOn(cards, 'recordCardUse').mockImplementation(async () => {
      useStarted.resolve();
      await useRelease.promise;
      return undefined;
    });
    const disposeA = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    let childId = '';
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };
    const ctx = {
      logger: { info() {}, warn() {} },
      get: (key: string) => (key === 'llm' ? { listProviders: () => [{ id: 'p' }] } : key === 'settings' ? { describe: () => [] } : undefined),
      subagents: {
        getProvider: () => provider,
        startActivation: async (spec: { childId?: string; parent?: { id: string } }) => {
          childId = String(spec.childId);
          noteSubagentStart({ runId: 'run-a', id: childId, parentSessionId: 'parent-1', local: true }, agentA);
          return {
            childId,
            name: childId,
            messageId: 'message-a',
            result: Promise.resolve({ stopReason: 'completed', output: [] }),
            dispose: disposeA,
          };
        },
      },
    } as unknown as Context;
    const tool = createDelegationTool({
      ctx,
      config: { subagentProvider: 'spawn', backgroundMode: 'continuable', enableRunInBackground: true },
      provider: provider as never,
      getSettings: () => cards.settingsWithCards({}, {}),
      cards,
    });
    const running = tool.execute(
      { description: 'review', prompt: 'Do the work', role: 'reviewer' },
      { agent: { id: 'parent-1', options: {} }, signal: new AbortController().signal } as never,
    );
    await useStarted.promise;
    noteAgentDisposed(agentA);
    noteSubagentEnd({ runId: 'run-a', id: childId, parentSessionId: 'parent-1', local: true });
    // B is a host cold resume started without a new plugin receipt.
    noteSubagentStart({ runId: 'run-b', id: childId, parentSessionId: 'parent-1', local: true }, agentB);
    useRelease.resolve();
    await expect(running).resolves.toEqual({ kind: 'continuable', subagentId: childId });
    await expect(closeResident('parent-1', childId)).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
  });

  it('does not let a delayed background receipt overwrite a later same-id receipt', async () => {
    clearResidentHandles();
    const { service: cards } = createCardService();
    await cards.ready();
    await cards.put(
      { id: 'reviewer', name: 'Reviewer', delegationGuidance: 'Review.', systemPrompt: 'Prompt.' },
      { create: true },
    );
    const useStarted = deferred();
    const useRelease = deferred();
    vi.spyOn(cards, 'recordCardUse').mockImplementation(async () => {
      useStarted.resolve();
      await useRelease.promise;
      return undefined;
    });
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    let childId = '';
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };
    const ctx = {
      logger: { info() {}, warn() {} },
      get: (key: string) => (key === 'llm' ? { listProviders: () => [{ id: 'p' }] } : key === 'settings' ? { describe: () => [] } : undefined),
      subagents: {
        getProvider: () => provider,
        startActivation: async (spec: { childId?: string }) => {
          childId = String(spec.childId);
          noteSubagentStart({ runId: 'run-a', id: childId, parentSessionId: 'parent-1', local: true }, agentA);
          return {
            childId,
            name: childId,
            messageId: 'message-a',
            result: Promise.resolve({ stopReason: 'completed', output: [] }),
            dispose: disposeA,
          };
        },
      },
    } as unknown as Context;
    const tool = createDelegationTool({
      ctx,
      config: { subagentProvider: 'spawn', backgroundMode: 'continuable', enableRunInBackground: true },
      provider: provider as never,
      getSettings: () => cards.settingsWithCards({}, {}),
      cards,
    });
    const running = tool.execute(
      { description: 'review', prompt: 'Do the work', role: 'reviewer' },
      { agent: { id: 'parent-1', options: {} }, signal: new AbortController().signal } as never,
    );
    await useStarted.promise;
    noteAgentDisposed(agentA);
    noteSubagentEnd({ runId: 'run-a', id: childId, parentSessionId: 'parent-1', local: true });
    noteSubagentStart({ runId: 'run-b', id: childId, parentSessionId: 'parent-1', local: true }, agentB);
    const activationB = {
      childId,
      name: childId,
      messageId: 'message-b',
      result: Promise.resolve({ stopReason: 'completed', output: [] }),
      dispose: disposeB,
    };
    trackResident('parent-1', activationB as never, 'run-b');
    useRelease.resolve();
    await expect(running).resolves.toEqual({ kind: 'continuable', subagentId: childId });
    await expect(closeResident('parent-1', childId)).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
    await expect(closeResident('parent-1', childId)).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('verifies the exact public live Agent from agents.get before registering a captured receipt', async () => {
    const dispose = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    const childId = 'child-session-agent';
    let liveAgent: unknown = agentB;
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };
    const ctx = {
      logger: { info() {}, warn() {} },
      get: (key: string) => {
        if (key === 'llm') return { listProviders: () => [{ id: 'p' }] };
        if (key === 'settings') return { describe: () => [] };
        if (key === 'agents') return { get: (id: string) => (id === childId ? liveAgent : undefined) };
        return undefined;
      },
      subagents: {
        getProvider: () => provider,
        startActivation: async () => {
          noteSubagentStart({ runId: 'run-live', id: childId, parentSessionId: 'parent-agent', local: true }, agentA);
          return {
            childId,
            name: childId,
            messageId: 'message-live',
            result: Promise.resolve({ stopReason: 'completed', output: [] }),
            dispose,
          };
        },
      },
    } as unknown as Context;
    const tool = createDelegationTool({
      ctx,
      config: { subagentProvider: 'spawn', backgroundMode: 'continuable', enableRunInBackground: true },
      provider: provider as never,
      getSettings: () => ({}),
    });
    const exec = { agent: { id: 'parent-agent', options: {} }, signal: new AbortController().signal };
    await expect(tool.execute({ description: 'live check', prompt: 'do it' }, exec as never)).resolves.toEqual({
      kind: 'continuable',
      subagentId: childId,
    });
    await expect(closeResident('parent-agent', childId, agentA)).resolves.toBe('not-tracked');
    expect(dispose).not.toHaveBeenCalled();

    clearResidentHandles();
    liveAgent = agentA;
    await expect(tool.execute({ description: 'live check', prompt: 'do it' }, exec as never)).resolves.toEqual({
      kind: 'continuable',
      subagentId: childId,
    });
    await expect(closeResident('parent-agent', childId, agentA)).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('does not register a foreground child whose card usage write was delayed across disposal', async () => {
    clearResidentHandles();
    const { service: cards } = createCardService();
    await cards.ready();
    await cards.put(
      { id: 'reviewer', name: 'Reviewer', delegationGuidance: 'Review.', systemPrompt: 'Prompt.' },
      { create: true },
    );
    const useStarted = deferred();
    const useRelease = deferred();
    vi.spyOn(cards, 'recordCardUse').mockImplementation(async () => {
      useStarted.resolve();
      await useRelease.promise;
      return undefined;
    });
    const disposeA = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    let childId = '';
    const provider = {
      name: 'spawn',
      capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
      inheritsParentContext: false,
      continuable: true,
    };
    const ctx = {
      logger: { info() {}, warn() {} },
      get: (key: string) => (key === 'llm' ? { listProviders: () => [{ id: 'p' }] } : key === 'settings' ? { describe: () => [] } : undefined),
      subagents: {
        getProvider: () => provider,
        startActivation: async (spec: { childId?: string }) => {
          childId = String(spec.childId);
          noteSubagentStart({ runId: 'run-fg', id: childId, parentSessionId: 'parent-1', local: true }, agentA);
          return {
            childId,
            name: childId,
            messageId: 'message-fg',
            result: Promise.resolve({ stopReason: 'completed', output: [] }),
            dispose: async () => {
              disposeA();
              noteAgentDisposed(agentA);
              noteSubagentEnd({ runId: 'run-fg', id: childId, parentSessionId: 'parent-1', local: true });
            },
          };
        },
      },
    } as unknown as Context;
    const tool = createDelegationTool({
      ctx,
      config: { subagentProvider: 'spawn', backgroundMode: 'continuable', enableRunInBackground: true },
      provider: provider as never,
      getSettings: () => cards.settingsWithCards({}, {}),
      cards,
    });
    const running = tool.execute(
      { description: 'review', prompt: 'Do the work', role: 'reviewer', run_in_background: false },
      { agent: { id: 'parent-1', options: {} }, signal: new AbortController().signal } as never,
    );
    await useStarted.promise;
    noteSubagentStart({ runId: 'run-b', id: childId, parentSessionId: 'parent-1', local: true }, { id: 'agent-b' });
    useRelease.resolve();
    await expect(running).resolves.toMatchObject({ kind: 'foreground' });
    expect(disposeA).toHaveBeenCalledTimes(1);
    await expect(closeResident('parent-1', childId)).resolves.toBe('not-tracked');
  });
});
