import { describe, it, expect } from 'vitest';
import { applyCardPromptSection, CARD_PROMPT_SECTION_NAME, CARD_PROMPT_SECTION_ORDER } from '../src/card-prompt.js';

function fakeContext() {
  const sections: Array<{ name: string; order: number; text: string | ((context: { session?: { id: string } }) => string) }> = [];
  return {
    sections,
    ctx: {
      get: (name: string) =>
        name === 'systemPrompt'
          ? {
              section: (definition: { name: string; order: number; text: string | ((context: { session?: { id: string } }) => string) }) => {
                sections.push(definition);
                return () => {};
              },
            }
          : undefined,
    } as never,
  };
}

describe('card prompt section', () => {
  it('registers one section with the card order and renders only the bound child', () => {
    const fake = fakeContext();
    const dispose = applyCardPromptSection(fake.ctx, (sessionId) => (sessionId === 'child-1' ? 'CARD PROMPT' : ''));
    expect(typeof dispose).toBe('function');
    expect(fake.sections).toHaveLength(1);
    expect(fake.sections[0]?.name).toBe(CARD_PROMPT_SECTION_NAME);
    expect(fake.sections[0]?.order).toBe(CARD_PROMPT_SECTION_ORDER);
    const text = fake.sections[0]!.text as (context: { session?: { id: string } }) => string;
    expect(text({ session: { id: 'child-1' } })).toBe('CARD PROMPT');
    expect(text({ session: { id: 'parent' } })).toBe('');
    expect(text({})).toBe('');
  });

  it('degrades to no registration when the prompt service is absent', () => {
    const ctx = { get: () => undefined, inject: () => {} } as never;
    expect(applyCardPromptSection(ctx, () => 'x')).toBeUndefined();
  });
});

import { lastCommittedCardText } from '../src/card-prompt.js';

interface SectionLike {
  name?: string;
  state?: 'active' | 'retired';
  contentIndex?: number;
}

function systemMessage(text: string, section: SectionLike = { name: CARD_PROMPT_SECTION_NAME, state: 'active', contentIndex: 0 }) {
  return {
    role: 'system',
    content: [{ type: 'text', text }],
    source: { kind: 'system-prompt', sections: [section] },
  };
}

function sessionOf(id: string, messages: ReturnType<typeof systemMessage>[]) {
  return { id, deriveMessages: () => messages };
}

describe('card prompt resolution order', () => {
  function sectionText(resolution: Parameters<typeof applyCardPromptSection>[1]) {
    const fake = fakeContext();
    applyCardPromptSection(fake.ctx, resolution);
    return fake.sections[0]!.text as (context: { session?: { id: string } }) => string;
  }

  it('prefers the durable receipt over the binding and the committed text', () => {
    const text = sectionText({
      boundText: () => 'BOUND',
      receiptText: () => 'RECEIPT',
      committedFallback: true,
    });
    expect(text({ session: sessionOf('child-1', [systemMessage('COMMITTED')]) })).toBe('RECEIPT');
  });

  it('falls back to the binding when no receipt exists yet', () => {
    const text = sectionText({
      boundText: (id) => (id === 'child-1' ? 'BOUND' : ''),
      receiptText: () => '',
      committedFallback: true,
    });
    expect(text({ session: sessionOf('child-1', [systemMessage('COMMITTED')]) })).toBe('BOUND');
    expect(text({ session: sessionOf('other', [systemMessage('COMMITTED')]) })).toBe('COMMITTED');
  });

  it('uses the latest non-empty committed text when receipt and binding are gone', () => {
    const text = sectionText({
      boundText: () => '',
      committedFallback: true,
    });
    const messages = [systemMessage('OLD'), systemMessage('NEW')];
    expect(text({ session: sessionOf('child-1', messages) })).toBe('NEW');
  });

  it('ignores a retirement record and keeps the last effective text', () => {
    const retired = systemMessage('', { name: CARD_PROMPT_SECTION_NAME, state: 'retired' });
    expect(lastCommittedCardText(sessionOf('child-1', [retired, systemMessage('OLD')]))).toBe('OLD');
  });

  it('returns an empty string when the committed fallback is disabled', () => {
    const text = sectionText({ boundText: () => '', committedFallback: false });
    expect(text({ session: sessionOf('child-1', [systemMessage('COMMITTED')]) })).toBe('');
  });

  it('ignores committed messages from another section', () => {
    const other = systemMessage('OTHER', { name: 'subagent-director:cards', state: 'active', contentIndex: 0 });
    expect(lastCommittedCardText(sessionOf('child-1', [other]))).toBe('');
  });
});
