/**
 * Real-host layered-injection probe.
 *
 * Mounts the plugin entry beside the real storage domain and the real
 * system-prompt registry, then snapshots assemblies for a Director root, a
 * Director child, an ordinary child, and a root without a card surface. The
 * committed first assembly is replayed into the Session so the second assembly
 * proves the Host emits no withdrawal notice and no replacement.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import { apply as applyJson, Config as JsonConfig, inject as jsonInject, name as jsonName } from '@deepseek-ai/dsh-storage-json';
import { apply as applyDomain, Config as DomainConfig, inject as domainInject, name as domainName } from '@deepseek-ai/dsh-storage-domain';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { Session } from '@deepseek-ai/dsh-session';
import { name as pluginName, inject as pluginInject, apply, Config } from '../src/index.js';
import type { CardService } from '../src/card-store.js';
import { CARD_PROMPT_SECTION_NAME } from '../src/card-prompt.js';
import {
  CARDS_POLICY_SECTION_NAME,
  GUIDANCE_SECTION_NAME,
  COMPACT_CARDS_MAX_CHARS,
} from '../src/guidance.js';
import { CARD_RECEIPT_RECORD_TYPE } from '../src/card-receipt.js';
import { createTestSession } from './session-fixture.js';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 25));

interface SectionSnapshot {
  name: string;
  text: string;
}

interface AssemblyLike {
  sections: SectionSnapshot[];
  systemUpdates(retry: boolean): readonly { message: { content: readonly { type?: string; text?: string }[] } ; intent: unknown }[];
}

let root: string;
let ctx: Context;
let cards: CardService;
let systemPrompt: {
  assemble(context: { session?: unknown; agent?: unknown }): Promise<AssemblyLike>;
};

const directorContexts = new WeakSet<object>();

function rootSession(id: string) {
  return createTestSession(id);
}

function childSession(id: string) {
  return createTestSession(id, {
    origin: 'subagent',
    delegationDepth: 1,
    agentPreset: 'standard',
    parentSession: SessionId('parent'),
  });
}

function agentOf(session: Session, tools: readonly string[], director = false) {
  const agentCtx: Record<string, unknown> = {
    tools: { getAll: () => tools.map((name) => ({ name })) },
  };
  if (director) directorContexts.add(agentCtx);
  return { id: session.id, session, ctx: agentCtx };
}

function sectionText(assembly: AssemblyLike, name: string): string {
  return assembly.sections.find((section) => section.name === name)?.text ?? '';
}

function commit(session: Session, assembly: AssemblyLike): void {
  for (const update of assembly.systemUpdates(false)) {
    (session as unknown as {
      append(inputs: readonly unknown[]): unknown;
    }).append([['system/message', { turn: 1, step: 1, message: update.message }, update.intent]]);
  }
}

function derivedSystemText(session: Session): string {
  return (session.deriveMessages() as unknown as { role?: string; content?: readonly { type?: string; text?: string }[] }[])
    .filter((message) => message.role === 'system')
    .map((message) => (message.content ?? []).map((block) => block.text ?? '').join(''))
    .join('\n');
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'sd-layering-probe-'));
  ctx = new Context();
  ctx.plugin(Storage);
  ctx.plugin({ name: jsonName, inject: jsonInject, apply: applyJson, Config: JsonConfig }, { root });
  ctx.plugin({ name: domainName, inject: domainInject, apply: applyDomain, Config: DomainConfig }, { backend: 'json' });
  // Host-only projection stand-in: fold the definition over the session log.
  ctx.provide('sessionProjections', {
    register: async (definition: {
      init(header: unknown, inherited: number): unknown;
      apply(state: unknown, event: unknown): unknown;
    }) => ({
      stateOf: (session: Session) => {
        let state = definition.init(session.header, session.inheritedEventCount);
        for (const event of session.snapshotEvents()) state = definition.apply(state, event);
        return state;
      },
    }),
  } as never);
  ctx.provide('agentPresets', {
    composedPreset: (agentCtx: object) => (directorContexts.has(agentCtx) ? 'director' : undefined),
  } as never);
  ctx.plugin(SystemPrompt);

  const provider = {
    name: 'spawn',
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: false, depthLimit: true },
    inheritsParentContext: false,
    continuable: true,
  };
  ctx.provide('tools', { register: () => () => {}, include: () => () => {} });
  ctx.provide('subagents', {
    getProvider: (name: string) => (name === 'spawn' ? provider : undefined),
    startActivation: async () => ({
      childId: 'generated',
      result: Promise.resolve({ stopReason: 'completed', output: [] }),
      dispose: async () => {},
    }),
  } as never);
  ctx.provide('llm', { listProviders: () => [{ id: 'p' }] });
  ctx.provide('settings', {
    configure: () => () => {},
    describe: () => [],
    mutate: async () => {},
  } as never);

  for (let i = 0; i < 40 && (ctx as unknown as { get(name: string): unknown }).get('systemPrompt') === undefined; i += 1) {
    await settle();
  }
  void ctx.plugin({ name: pluginName, inject: pluginInject, apply, Config }, {});
  await settle();
  systemPrompt = (ctx as unknown as { get(name: string): unknown }).get('systemPrompt') as typeof systemPrompt;

  const service = (ctx as unknown as { get(name: string): unknown }).get('subagentDirectorCards') as CardService | undefined;
  expect(service).toBeDefined();
  cards = service!;
  for (let i = 0; i < 60 && cards.status().state !== 'ready'; i += 1) await settle();
  expect(cards.status().state).toBe('ready');

  await cards.put(
    { id: 'zeta', name: 'Zeta', delegationGuidance: 'Use when zeta work.', systemPrompt: 'ZETA ROLE' },
    { create: true },
  );
  await cards.put(
    { id: 'alpha', name: 'Alpha', delegationGuidance: 'Use when alpha work.', systemPrompt: 'ALPHA ROLE' },
    { create: true },
  );
});

afterAll(async () => {
  await cards?.dispose();
  await rm(root, { recursive: true, force: true });
});

describe('layered prompt injection on the real host registry', () => {
  it('keeps a compact id-ordered card index for a Director root', async () => {
    const session = rootSession('director-root');
    const agent = agentOf(session, ['subagent_role', 'subagent_card_get', 'subagent_card_search'], true);
    const assembly = await systemPrompt.assemble({ session, agent });

    expect(sectionText(assembly, CARDS_POLICY_SECTION_NAME)).toContain('Character cards');
    const index = sectionText(assembly, GUIDANCE_SECTION_NAME);
    expect(index).toContain('Card library: 3 card(s) total');
    expect(index.length).toBeLessThanOrEqual(COMPACT_CARDS_MAX_CHARS);
    expect(index.indexOf('[alpha]')).toBeGreaterThan(-1);
    expect(index.indexOf('[alpha]')).toBeLessThan(index.indexOf('[zeta]'));
  });

  it('keeps the compact index for a Director child', async () => {
    const session = childSession('director-child');
    const agent = agentOf(session, ['subagent_role', 'subagent_card_get'], true);
    const assembly = await systemPrompt.assemble({ session, agent });
    expect(sectionText(assembly, CARDS_POLICY_SECTION_NAME)).toContain('Character cards');
    const index = sectionText(assembly, GUIDANCE_SECTION_NAME);
    expect(index).toContain('Card library: 3 card(s) total');
    expect(index.length).toBeLessThanOrEqual(COMPACT_CARDS_MAX_CHARS);
  });

  it('gives an ordinary child no card pool even when the delegation tool is visible', async () => {
    const session = childSession('standard-child');
    const agent = agentOf(session, ['subagent_role', 'read', 'write']);
    const assembly = await systemPrompt.assemble({ session, agent });
    expect(sectionText(assembly, CARDS_POLICY_SECTION_NAME)).toBe('');
    expect(sectionText(assembly, GUIDANCE_SECTION_NAME)).toBe('');
    expect(assembly.sections.filter((section) => section.name === GUIDANCE_SECTION_NAME)).toHaveLength(1);
  });

  it('gives a root without a card surface no card pool', async () => {
    const session = rootSession('plain-root');
    const agent = agentOf(session, ['read', 'write']);
    const assembly = await systemPrompt.assemble({ session, agent });
    expect(sectionText(assembly, CARDS_POLICY_SECTION_NAME)).toBe('');
    expect(sectionText(assembly, GUIDANCE_SECTION_NAME)).toBe('');
  });

  it('gives a root with an unreadable tool catalog no card pool', async () => {
    const session = rootSession('unreadable-root');
    const agent = {
      id: session.id,
      session,
      ctx: {
        tools: {
          getAll: () => {
            throw new Error('catalog unavailable');
          },
        },
      },
    };
    const assembly = await systemPrompt.assemble({ session, agent });
    expect(sectionText(assembly, CARDS_POLICY_SECTION_NAME)).toBe('');
    expect(sectionText(assembly, GUIDANCE_SECTION_NAME)).toBe('');
  });

  it('gives a root with a partial catalog no card pool', async () => {
    const session = rootSession('partial-root');
    const agent = agentOf(session, ['read', 'edit', 'glob']);
    const assembly = await systemPrompt.assemble({ session, agent });
    expect(sectionText(assembly, CARDS_POLICY_SECTION_NAME)).toBe('');
    expect(sectionText(assembly, GUIDANCE_SECTION_NAME)).toBe('');
  });

  it('keeps the child card section byte-identical across turns and after the binding is released', async () => {
    const session = childSession('bound-child');
    await cards.beginBinding({
      sessionId: 'bound-child',
      cardId: 'alpha',
      cardName: 'Alpha',
      systemPrompt: 'ALPHA ROLE',
      persona: 'ALPHA PERSONA',
    });
    const agent = agentOf(session, ['subagent_role']);
    ctx.emit('agent/created', { agent } as never);
    await settle();

    const first = await systemPrompt.assemble({ session, agent });
    const firstCard = sectionText(first, CARD_PROMPT_SECTION_NAME);
    expect(firstCard).toContain('ALPHA ROLE');
    expect(firstCard).toContain('ALPHA PERSONA');
    commit(session, first);

    const second = await systemPrompt.assemble({ session, agent });
    expect(sectionText(second, CARD_PROMPT_SECTION_NAME)).toBe(firstCard);
    expect(second.systemUpdates(false)).toHaveLength(0);

    // The pre-layering foreground path released the binding after the run settled.
    await cards.endBinding('bound-child');
    const third = await systemPrompt.assemble({ session, agent });
    expect(sectionText(third, CARD_PROMPT_SECTION_NAME)).toBe(firstCard);
    const notices = third.systemUpdates(false);
    expect(notices).toHaveLength(0);

    commit(session, third);
    const fourth = await systemPrompt.assemble({ session, agent });
    expect(fourth.systemUpdates(false)).toHaveLength(0);
    const derived = derivedSystemText(session);
    expect(derived).toContain('ALPHA ROLE');
    expect(derived).not.toContain('no longer apply');

    const log = session.snapshotEvents();
    expect(log.some((event) => (event.type as string) === CARD_RECEIPT_RECORD_TYPE)).toBe(true);
  });

  it('keeps a newer confirmed receipt when a late resume binding is older', async () => {
    const session = childSession('resume-child');
    const agent = agentOf(session, ['subagent_role']);
    await cards.beginBinding({
      sessionId: 'resume-child',
      cardId: 'zeta',
      cardName: 'Zeta',
      systemPrompt: 'ZETA ROLE',
      createdAt: 200,
    });
    ctx.emit('agent/created', { agent } as never);
    await settle();
    const first = await systemPrompt.assemble({ session, agent });
    expect(sectionText(first, CARD_PROMPT_SECTION_NAME)).toContain('ZETA ROLE');
    expect(session.snapshotEvents().filter((event) => (event.type as string) === CARD_RECEIPT_RECORD_TYPE)).toHaveLength(1);

    await cards.beginBinding({
      sessionId: 'resume-child',
      cardId: 'alpha',
      cardName: 'Alpha',
      systemPrompt: 'ALPHA ROLE',
      createdAt: 100,
    });
    ctx.emit('agent/created', { agent, source: 'resume' } as never);
    await settle();
    const second = await systemPrompt.assemble({ session, agent });
    expect(sectionText(second, CARD_PROMPT_SECTION_NAME)).toContain('ZETA ROLE');
    expect(sectionText(second, CARD_PROMPT_SECTION_NAME)).not.toContain('ALPHA ROLE');
    expect(session.snapshotEvents().filter((event) => (event.type as string) === CARD_RECEIPT_RECORD_TYPE)).toHaveLength(1);
  });
});
