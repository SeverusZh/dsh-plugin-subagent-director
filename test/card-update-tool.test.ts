import { describe, it, expect } from 'vitest';
import {
  applyCardUpdate,
  changedUpdateFields,
  createCardUpdateTool,
  normalizeUpdateTags,
} from '../src/card-update-tool.js';
import { isMainAgentEditable, type CharacterCard } from '../src/card-types.js';
import { card, createCardService } from './card-fixtures.js';

function updateTool(service: ReturnType<typeof createCardService>['service']) {
  return createCardUpdateTool({ cards: service }) as unknown as {
    execute: (args: unknown) => Promise<{ cardId: string; name: string; changed: string[] }>;
  };
}

async function seededService(overrides: Record<string, unknown> = {}) {
  const created = createCardService();
  await created.service.ready();
  await created.service.put(
    card('reviewer', {
      enabled: false,
      neverClose: true,
      mainAgentEditable: true,
      model: { provider: 'p', model: 'm' },
      createdAt: '2026-01-01T00:00:00.000Z',
      ...overrides,
    }),
    { create: true },
  );
  return created;
}

describe('subagent_card_update patch', () => {
  it('applies content changes and clears optional fields', () => {
    const base: CharacterCard = {
      id: 'reviewer',
      name: 'Reviewer',
      delegationGuidance: 'Old guidance.',
      avoidGuidance: 'Old avoid.',
      systemPrompt: 'Old prompt.',
      tags: ['old'],
      enabled: false,
    };
    const next = applyCardUpdate(base, {
      id: 'reviewer',
      delegation_guidance: 'New guidance.',
      avoid_guidance: '',
      tags: [' a ', 'a', 'b'],
    });
    expect(next.delegationGuidance).toBe('New guidance.');
    expect(next.avoidGuidance).toBeUndefined();
    expect(next.tags).toEqual(['a', 'b']);
    expect(next.systemPrompt).toBe('Old prompt.');
    expect(next.enabled).toBe(false);
  });

  it('reports only the supplied fields in order', () => {
    expect(changedUpdateFields({ id: 'x', notes: 'n', name: 'N' })).toEqual(['name', 'notes']);
    expect(changedUpdateFields({ id: 'x' })).toEqual([]);
    expect(normalizeUpdateTags([' ', 'a', ' a '])).toEqual(['a']);
  });

  it('treats a record without the flag as editable', () => {
    expect(isMainAgentEditable({})).toBe(true);
    expect(isMainAgentEditable({ mainAgentEditable: undefined })).toBe(true);
    expect(isMainAgentEditable({ mainAgentEditable: false })).toBe(false);
  });
});

describe('subagent_card_update tool', () => {
  it('updates a stored card and preserves identity, availability, and route', async () => {
    const created = await seededService();
    const tool = updateTool(created.service);
    const result = await tool.execute({
      id: 'reviewer',
      delegation_guidance: 'Use when auth changes.',
      avoid_guidance: '',
      system_prompt: 'Review security-sensitive changes.',
      tags: ['security', 'security', 'auth'],
      notes: 'Curated by the main agent.',
    });
    expect(result).toEqual({
      cardId: 'reviewer',
      name: 'Card reviewer',
      changed: ['delegation_guidance', 'avoid_guidance', 'system_prompt', 'tags', 'notes'],
    });
    const stored = created.service.get('reviewer');
    expect(stored?.delegationGuidance).toBe('Use when auth changes.');
    expect(stored?.avoidGuidance).toBeUndefined();
    expect(stored?.tags).toEqual(['security', 'auth']);
    expect(stored?.enabled).toBe(false);
    expect(stored?.neverClose).toBe(true);
    expect(stored?.mainAgentEditable).toBe(true);
    expect(stored?.model).toEqual({ provider: 'p', model: 'm' });
    expect(stored?.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('accepts an exact display name that matches one card', async () => {
    const created = await seededService();
    const result = await updateTool(created.service).execute({ id: 'Card reviewer', notes: 'Renamed note.' });
    expect(result.cardId).toBe('reviewer');
    expect(created.service.get('reviewer')?.notes).toBe('Renamed note.');
  });

  it('rejects a display name shared by several cards and lists the candidates', async () => {
    const created = await seededService();
    await created.service.put(card('twin', { name: 'Card reviewer' }), { create: true });
    await expect(updateTool(created.service).execute({ id: 'Card reviewer', notes: 'x' })).rejects.toThrow(
      /matches 2 cards \(reviewer, twin\)/,
    );
  });

  it('rejects a card the user locked against main-agent edits', async () => {
    const created = await seededService({ mainAgentEditable: false });
    await expect(updateTool(created.service).execute({ id: 'reviewer', notes: 'x' })).rejects.toThrow(
      /disallows main-agent edits/,
    );
    expect(created.service.get('reviewer')?.notes).toBeUndefined();
  });

  it('rejects the code-defined built-in card', async () => {
    const created = await seededService();
    await expect(updateTool(created.service).execute({ id: 'director', notes: 'x' })).rejects.toThrow(
      /code-defined/,
    );
  });

  it('rejects an unknown card', async () => {
    const created = await seededService();
    await expect(updateTool(created.service).execute({ id: 'missing', notes: 'x' })).rejects.toThrow(
      /was not found/,
    );
  });

  it('rejects an empty patch and a blank required field', async () => {
    const created = await seededService();
    const tool = updateTool(created.service);
    await expect(tool.execute({ id: 'reviewer' })).rejects.toThrow(/at least one field/);
    await expect(tool.execute({ id: 'reviewer', name: '   ' })).rejects.toThrow(/name must not be blank/);
    await expect(tool.execute({ id: 'reviewer', delegation_guidance: '' })).rejects.toThrow(
      /delegation_guidance must not be blank/,
    );
  });

  it('fails honestly when card storage is unavailable', async () => {
    const { CardService } = await import('../src/card-store.js');
    const offline = new CardService({
      ctx: { logger: { info: () => {}, warn: () => {}, debug: () => {} } } as never,
      getSettings: () => ({}),
    });
    await offline.ready();
    await expect(updateTool(offline).execute({ id: 'x', notes: 'y' })).rejects.toThrow(
      /storage is unavailable/,
    );
  });
});
