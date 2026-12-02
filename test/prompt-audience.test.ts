/**
 * Audience facts decide which card-facing sections one assembly may carry.
 * The tests read the facts from Host-shaped session headers and tool catalogs:
 * Director sessions keep the pool, ordinary children get none by default, and
 * an unreadable or program-entry catalog falls back conservatively.
 */
import { describe, expect, it } from 'vitest';
import { readAudienceFacts } from '../src/prompt-audience.js';

interface HeaderLike {
  origin?: 'subagent' | 'side';
  delegationDepth?: number;
  parentSession?: string;
  agentPreset?: string;
}

function factsOf(
  header: HeaderLike | undefined,
  tools: readonly string[] | undefined,
  director = false,
) {
  return readAudienceFacts(
    { session: { id: 'session-1', header } } as never,
    {
      isDirector: () => director,
      delegationTool: 'subagent_role',
      probeTools: () => tools,
    },
  );
}

describe('readAudienceFacts', () => {
  it('keeps the pool for a Director root session', () => {
    const facts = factsOf({}, [], true);
    expect(facts.isDirector).toBe(true);
    expect(facts.audience).toBe('root');
    expect(facts.hasCardConsumer).toBe(true);
  });

  it('reports a non-Director root that can delegate through the configured tool', () => {
    const facts = factsOf({}, ['read', 'subagent_role']);
    expect(facts.audience).toBe('root');
    expect(facts.hasDelegationTool).toBe(true);
    expect(facts.hasCardConsumer).toBe(true);
  });

  it('reports no card consumer for a root without card tools', () => {
    const facts = factsOf({}, ['read', 'write']);
    expect(facts.audience).toBe('root');
    expect(facts.hasCardConsumer).toBe(false);
    expect(facts.catalogReadable).toBe(true);
  });

  it('classifies an ordinary child even when the delegation tool is visible', () => {
    const facts = factsOf({ origin: 'subagent', delegationDepth: 1 }, ['subagent_role']);
    expect(facts.audience).toBe('subagent');
    // The tool is a real consumption surface; the audience policy, not this
    // fact, keeps the pool out of an ordinary child.
    expect(facts.hasDelegationTool).toBe(true);
    expect(facts.hasCardConsumer).toBe(true);
  });

  it('classifies a Director child as a Director audience', () => {
    const facts = factsOf({ origin: 'subagent', delegationDepth: 1 }, ['subagent_card_get'], true);
    expect(facts.audience).toBe('subagent');
    expect(facts.hasCardManagementTool).toBe(true);
    expect(facts.hasCardConsumer).toBe(true);
  });

  it('classifies a side conversation as its own audience', () => {
    const facts = factsOf({ origin: 'side' }, ['subagent_role']);
    expect(facts.audience).toBe('side');
    expect(facts.hasCardConsumer).toBe(true);
  });

  it('falls back to delegation depth when origin is missing', () => {
    expect(factsOf({ delegationDepth: 2 }, []).audience).toBe('subagent');
  });

  it('falls back to a worker preset with a recorded parent when depth is missing', () => {
    expect(factsOf({ parentSession: 'parent', agentPreset: 'standard' }, []).audience).toBe('subagent');
    expect(factsOf({ parentSession: 'parent', agentPreset: 'ptc' }, []).audience).toBe('subagent');
    expect(factsOf({ parentSession: 'parent', agentPreset: 'director' }, []).audience).toBe('root');
  });

  it('keeps a conservative consumer for a root when the catalog is unreadable', () => {
    expect(factsOf({}, undefined).hasCardConsumer).toBe(true);
    expect(factsOf({}, undefined).catalogReadable).toBe(false);
  });

  it('keeps a child without a pool when the catalog is unreadable', () => {
    expect(factsOf({ origin: 'subagent' }, undefined).hasCardConsumer).toBe(false);
  });

  it('treats a PTC program-entry catalog as unreadable for a root', () => {
    expect(factsOf({}, ['run_code']).hasCardConsumer).toBe(true);
    expect(factsOf({ origin: 'subagent' }, ['run_code']).hasCardConsumer).toBe(false);
  });

  it('reports the card tool prefix independently from the delegation tool', () => {
    const facts = factsOf({}, ['subagent_card_get']);
    expect(facts.hasCardManagementTool).toBe(true);
    expect(facts.hasDelegationTool).toBe(false);
  });
});
