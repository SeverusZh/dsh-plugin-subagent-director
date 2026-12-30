/**
 * Contract tests for the durable card receipt: the plugin record write, the
 * host-only projection fold, and the reader used by the card prompt section.
 */
import { describe, expect, it } from 'vitest';
import type { Session } from '@deepseek-ai/dsh-session';
import {
  CARD_RECEIPT_PROJECTION_KEY,
  CARD_RECEIPT_RECORD_TYPE,
  registerCardReceiptProjection,
  renderCardReceipt,
  writeCardReceipt,
  type CardReceipt,
} from '../src/card-receipt.js';
import { createTestSession } from './session-fixture.js';

const receipt: CardReceipt = {
  version: 1,
  cardId: 'alpha',
  cardName: 'Alpha',
  systemPrompt: 'ALPHA ROLE',
  persona: 'ALPHA PERSONA',
  boundAt: 1000,
};

function sessionOf(id: string): Session {
  return createTestSession(id);
}

function eventOf(type: string, data: unknown, seq = 0): unknown {
  return { type, seq, time: 1, data, ignorable: true };
}

async function projectionHarness() {
  let definition: {
    key: string;
    init(header: unknown, inherited: unknown): unknown;
    apply(state: unknown, event: unknown): unknown;
  } | undefined;
  let current: unknown = null;
  const audits: string[] = [];
  const ctx = {
    get: (name: string) =>
      name === 'sessionProjections'
        ? {
            register: async (candidate: typeof definition) => {
              definition = candidate;
              return { stateOf: () => current };
            },
          }
        : undefined,
  } as never;
  const reader = registerCardReceiptProjection(ctx, (message) => audits.push(message));
  await reader.ready;
  return {
    reader,
    definition: () => definition,
    setState: (value: unknown) => {
      current = value;
    },
    audits,
  };
}

describe('card receipt record', () => {
  it('appends exactly one plugin record to the child log', () => {
    const session = sessionOf('child-1');
    expect(writeCardReceipt(session, receipt)).toEqual({ ok: true });
    const log = session.snapshotEvents();
    expect(log.filter((event) => (event.type as string) === CARD_RECEIPT_RECORD_TYPE)).toHaveLength(1);
    expect(log[0]?.data).toMatchObject({ cardId: 'alpha', systemPrompt: 'ALPHA ROLE' });
  });

  it('rejects a receipt that fails schema validation with a reason', () => {
    const result = writeCardReceipt(sessionOf('child-2'), { ...receipt, version: 2 } as unknown as CardReceipt);
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('schema');
  });

  it('renders the fixed child prompt from a receipt', () => {
    const text = renderCardReceipt(receipt);
    expect(text).toContain('Character card: Alpha');
    expect(text).toContain('ALPHA ROLE');
    expect(text).toContain('ALPHA PERSONA');
  });
});

describe('card receipt projection', () => {
  it('registers under the host-only key and folds the matching record', async () => {
    const harness = await projectionHarness();
    const definition = harness.definition()!;
    expect(definition.key).toBe(CARD_RECEIPT_PROJECTION_KEY);
    const initial = definition.init({}, 0) as { inheritedEventCount: number; receipt: unknown };
    expect(initial).toEqual({ inheritedEventCount: 0, receipt: null });
    const folded = definition.apply(initial, eventOf(CARD_RECEIPT_RECORD_TYPE, receipt)) as {
      inheritedEventCount: number;
      receipt: unknown;
    };
    expect(folded.receipt).toMatchObject({ cardId: 'alpha', boundAt: 1000 });
    expect(definition.apply(folded, eventOf('user/message', receipt))).toBe(folded);
  });

  it('ignores a malformed record payload', async () => {
    const harness = await projectionHarness();
    const definition = harness.definition()!;
    const initial = definition.init({}, 0) as { inheritedEventCount: number; receipt: unknown };
    const folded = definition.apply(initial, eventOf(CARD_RECEIPT_RECORD_TYPE, { cardId: 'alpha' })) as {
      receipt: unknown;
    };
    expect(folded.receipt).toBeNull();
  });

  it('ignores receipts inherited from a forked parent prefix', async () => {
    const harness = await projectionHarness();
    const definition = harness.definition()!;
    const initial = definition.init({ agentPreset: 'standard' }, 2) as {
      inheritedEventCount: number;
      receipt: unknown;
    };
    expect(initial).toEqual({ inheritedEventCount: 2, receipt: null });
    const inherited = definition.apply(initial, eventOf(CARD_RECEIPT_RECORD_TYPE, receipt, 1)) as {
      inheritedEventCount: number;
      receipt: unknown;
    };
    expect(inherited).toBe(initial);
    expect(inherited.receipt).toBeNull();
    const own = definition.apply(inherited, eventOf(CARD_RECEIPT_RECORD_TYPE, receipt, 2)) as {
      inheritedEventCount: number;
      receipt: unknown;
    };
    expect(own.receipt).toMatchObject({ cardId: 'alpha' });
    expect(own.inheritedEventCount).toBe(2);
  });

  it('reads the projected receipt once the handle is ready', async () => {
    const harness = await projectionHarness();
    harness.setState({ inheritedEventCount: 0, receipt });
    expect(harness.reader.receiptOf(sessionOf('child-1'))).toMatchObject({ cardId: 'alpha' });
    harness.setState({ inheritedEventCount: 0, receipt: { cardId: 'broken' } });
    expect(harness.reader.receiptOf(sessionOf('child-1'))).toBeUndefined();
  });

  it('audits an absent projection registry and still settles readiness', async () => {
    const audits: string[] = [];
    const reader = registerCardReceiptProjection({ get: () => undefined } as never, (message) => audits.push(message));
    await expect(reader.ready).resolves.toBeUndefined();
    expect(reader.receiptOf(sessionOf('child-1'))).toBeUndefined();
    expect(audits.some((message) => message.includes('projection registry'))).toBe(true);
  });

  it('settles readiness and audits when registration rejects', async () => {
    const audits: string[] = [];
    const reader = registerCardReceiptProjection(
      { get: () => ({ register: () => Promise.reject(new Error('projection unavailable')) }) } as never,
      (message) => audits.push(message),
    );
    await expect(reader.ready).resolves.toBeUndefined();
    expect(reader.receiptOf(sessionOf('child-1'))).toBeUndefined();
    expect(audits.some((message) => message.includes('projection unavailable'))).toBe(true);
  });
});
