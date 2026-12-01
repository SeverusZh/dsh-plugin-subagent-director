/**
 * Real-cordis probes for the host-half redesign (double-write removal
 * + authorized-model constraint). Unlike the hand-rolled fakes in other unit
 * tests, these boot a GENUINE cordis Context and mount the real entry:
 *
 *   a) seam removal: applying the plugin registers `subagent_role` on the
 *      real `tools` seam while leaving the ORIGINAL `ctx.subagents.startActivation`
 *      function untouched — the former default-route seam must never wrap it
 *      again (double-write avoidance with the official dsh-tool-subagent);
 *   b) settings (0.1.7): the plugin's Config schema resolves the settings fields
 *      as volatile handles, the instance page policy registers with auto:false,
 *      and delegation resolution consults the official model-selection section
 *      through `settings.describe()`'s descriptor for
 *      `subagent-model-selection-settings`;
 *   c) delegation execute: an unlisted explicit provider/model rejects with a
 *      'subagent-director:' hard error; a listed pair (plus an explicit
 *      reasoningEffort) flows through to `subagents.startActivation` agentOptions; an
 *      unlisted plugin default is dropped (inherit); a disabled official
 *      selection leaves plugin behavior unconstrained.
 */
import { describe, it, expect } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { name as pluginName, inject as pluginInject, apply, Config } from '../src/index.js';

/** Let cordis fiber loads / reactivations settle (they resolve in microtasks). */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

/** Fake foreground activation the fake subagents service resolves. */
function fakeActivation() {
  return {
    childId: 'run-1',
    result: Promise.resolve({ stopReason: 'completed' as const, output: [] }),
    dispose: async () => {},
  };
}

/**
 * Minimal 0.1.7-shaped settings stub: the plugin's own settings come from its
 * Config schema (passed to ctx.plugin), so the seam only needs `configure`
 * (page policy) and `describe` (reads the official model-selection value).
 */
function settingsStub(options: {
  selection?:
    | { enabled: boolean; allowedModels: Array<{ provider: string; model: string }> }
    | undefined;
} = {}) {
  const configured: Array<{ auto?: boolean }> = [];
  const describeCalls: string[][] = [];
  const descriptors: Array<{ ns: string; value?: unknown }> = [];
  if (options.selection !== undefined) {
    descriptors.push({ ns: 'subagent-model-selection-settings', value: options.selection });
  }
  return {
    configured,
    describeCalls,
    writable: true,
    configure(presentation: { auto?: boolean }) {
      configured.push(presentation);
      return () => {};
    },
    describe(_options?: { redactSecrets?: boolean }) {
      describeCalls.push(descriptors.map((d) => d.ns));
      return descriptors;
    },
    mutate: async () => {},
  };
}

/** Fake subagents service whose startActivation records calls and keeps a marker. */
function subagentsStub() {
  const calls: Array<{ provider: string; spec: Record<string, unknown>; delivery: string }> = [];
  const provider = {
    name: 'spawn',
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
    inheritsParentContext: false,
  };
  const startActivation = Object.assign(
    async (spec: { provider: string; delivery: string; request?: unknown }) => {
      calls.push({ provider: spec.provider, spec: spec as unknown as Record<string, unknown>, delivery: spec.delivery });
      return fakeActivation();
    },
    { seamMarker: 'original-startActivation' },
  );
  return {
    calls,
    provider,
    startActivation,
    getProvider: () => provider,
  };
}

/** Capture tool definitions registered through the real tools seam. */
function captureTools() {
  const defs: Array<{ name?: string; execute?: (args: unknown, exec: unknown) => unknown }> = [];
  const included: Array<{
    getAll(scope?: unknown): readonly { name: string }[];
    set(agent: unknown, names: readonly string[]): void;
  }> = [];
  return {
    defs,
    included,
    register: (def: unknown) => {
      defs.push(def as { name?: string; execute?: (args: unknown, exec: unknown) => unknown });
      return () => {};
    },
    include: (registry: (typeof included)[number]) => {
      included.push(registry);
      return () => {};
    },
  };
}

/** Mount the plugin entry on a real Context with the stub services. */
function loadPlugin(
  ctx: Context,
  settings: ReturnType<typeof settingsStub>,
  tools: ReturnType<typeof captureTools>,
  subagents: ReturnType<typeof subagentsStub>,
  config: Record<string, unknown> = {},
): void {
  ctx.provide('tools', { register: tools.register, include: tools.include });
  ctx.provide('subagents', subagents);
  ctx.provide('llm', { listProviders: () => [{ id: 'cli' }, { id: 'rogue' }] });
  ctx.provide('settings', settings);
  void ctx.plugin({ name: pluginName, inject: pluginInject, apply, Config }, config);
}

/** The bare ToolRunContext-shaped execution object for direct execute calls. */
function execContext() {
  return {
    agent: { name: 'parent', options: {} },
    signal: new AbortController().signal,
  };
}

describe('real cordis probe — seam removal (no default-route double write)', () => {
  it('mounts subagent_role and leaves the ORIGINAL ctx.subagents.start untouched', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub();
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents);

    await settle();
    expect(tools.defs.map((d) => d.name)).toContain('subagent_role');
    expect(tools.defs.map((d) => d.name)).toContain('close_subagent');
    // The plugin must never have replaced/wrapped the service method: identity
    // and the marker survive apply().
    const live = ctx.get('subagents') as { startActivation: typeof subagents.startActivation };
    expect(live.startActivation).toBe(subagents.startActivation);
    expect((live.startActivation as unknown as { seamMarker: string }).seamMarker).toBe('original-startActivation');
  });
});

describe('real cordis probe — settings page policy + selection consultation', () => {
  it('registers the auto:false page policy and consults subagent-model-selection-settings', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub({
      selection: { enabled: true, allowedModels: [{ provider: 'cli', model: 'claude' }] },
    });
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents);
    await settle();

    // The plugin ships its own Web settings page → auto:false page policy.
    expect(settings.configured).toHaveLength(1);
    expect(settings.configured[0].auto).toBe(false);

    // Drive one bare delegation: the execute path must read the official
    // selection section through settings.describe().
    const tool = tools.defs.find((d) => d.name === 'subagent_role');
    expect(tool).toBeDefined();
    await tool!.execute!(
      { description: 'probe', prompt: 'no route fields' },
      execContext(),
    );
    expect(settings.describeCalls.flat()).toContain('subagent-model-selection-settings');
  });
});

describe('real cordis probe — delegation constraints wired to the authorized list', () => {
  const SELECTION = { enabled: true, allowedModels: [{ provider: 'cli', model: 'claude' }] };

  it('rejects an unlisted explicit provider/model without starting a subagent', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub({ selection: SELECTION });
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents);
    await settle();

    const tool = tools.defs.find((d) => d.name === 'subagent_role')!;
    await expect(
      tool.execute!({ description: 'x', prompt: 'y', provider: 'rogue', model: 'x' }, execContext()),
    ).rejects.toThrow(/subagent-director:.*not in the authorized model list/);
    expect(subagents.calls).toHaveLength(0);
  });

  it('passes a listed pair (and explicit effort) through to subagents.start agentOptions', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub({ selection: SELECTION });
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents);
    await settle();

    const tool = tools.defs.find((d) => d.name === 'subagent_role')!;
    const result = await tool.execute!(
      { description: 'x', prompt: 'y', provider: 'cli', model: 'claude', reasoningEffort: 'high' },
      execContext(),
    );
    expect(subagents.calls).toHaveLength(1);
    expect(subagents.calls[0].provider).toBe('spawn');
    expect(subagents.calls[0].spec.agentOptions).toEqual({
      provider: 'cli',
      model: 'claude',
      reasoningEffort: 'high',
    });
    expect(result).toEqual({ kind: 'foreground', runId: 'run-1', output: [] });
  });

  it('drops an unlisted plugin default (inherit) under an enabled official list', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub({ selection: SELECTION });
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents, { defaultProvider: 'rogue', defaultModel: 'x' });
    await settle();

    const tool = tools.defs.find((d) => d.name === 'subagent_role')!;
    await tool.execute!({ description: 'x', prompt: 'y' }, execContext());
    expect(subagents.calls).toHaveLength(1);
    expect(subagents.calls[0].spec.agentOptions).toBeUndefined();
  });

  it('keeps plugin behavior unconstrained when the official selection is disabled', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub({
      selection: { enabled: false, allowedModels: [{ provider: 'cli', model: 'claude' }] },
    });
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents, { defaultProvider: 'rogue', defaultModel: 'x' });
    await settle();

    const tool = tools.defs.find((d) => d.name === 'subagent_role')!;
    await tool.execute!({ description: 'x', prompt: 'y' }, execContext());
    expect(subagents.calls).toHaveLength(1);
    expect(subagents.calls[0].spec.agentOptions).toEqual({ provider: 'rogue', model: 'x' });
  });

  it('forwards a role agentPreset and never the removed persona/toolFilter', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub();
    const subagents = subagentsStub();
    loadPlugin(ctx, settings, tools, subagents, {
      roles: {
        reviewer: {
          displayName: 'Reviewer',
          description: 'Review changes',
          agentPreset: 'reviewer-preset',
          // Legacy fields still present in a pre-0.2.1 settings document.
          persona: 'You are a reviewer.',
          toolFilter: { allow: ['apply_patch'], deny: [] },
        },
      },
    });
    await settle();

    const tool = tools.defs.find((d) => d.name === 'subagent_role')!;
    await tool.execute!({ description: 'x', prompt: 'y', role: 'reviewer' }, execContext());
    expect(subagents.calls).toHaveLength(1);
    expect(subagents.calls[0].spec.agentPreset).toBe('reviewer-preset');
    expect(subagents.calls[0].spec.persona).toBeUndefined();
    expect(subagents.calls[0].spec.toolFilter).toBeUndefined();
  });
});
describe('real cordis probe — card search tools are Director-gated', () => {
  it('registers create, search, and get behind the live Director condition', async () => {
    const ctx = new Context();
    const tools = captureTools();
    const settings = settingsStub();
    const subagents = subagentsStub();
    ctx.provide('agentPresets', {
      composedPreset: (scope: object) => ((scope as { director?: boolean }).director === true ? 'director' : undefined),
    });
    loadPlugin(ctx, settings, tools, subagents);
    await settle();

    const registry = tools.included[0];
    expect(registry).toBeDefined();
    const names = registry!.getAll().map((definition) => definition.name);
    for (const name of ['subagent_card_create', 'subagent_card_search', 'subagent_card_get', 'subagent_card_update']) {
      expect(names).toContain(name);
    }
    const directorAgent = { id: 'director-1', ctx: { director: true }, session: { header: {} } };
    const workerAgent = { id: 'worker-1', ctx: { director: false }, session: { header: {} } };
    await ctx.emit('agent/created', { agent: directorAgent, source: 'startup' } as never);
    await ctx.emit('agent/created', { agent: workerAgent, source: 'startup' } as never);
    await settle();
    expect(registry!.getAll(directorAgent).map((definition) => definition.name).sort()).toEqual([
      'subagent_card_create',
      'subagent_card_get',
      'subagent_card_search',
      'subagent_card_update',
    ]);
    expect(registry!.getAll(workerAgent)).toEqual([]);
  });
});
