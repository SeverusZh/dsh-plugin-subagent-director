/**
 * Durable card receipt for one child session.
 *
 * The delegation tool writes the card prompt snapshot as a plugin record into
 * the child's own session log before the child runs. The record is ignored by
 * readers that do not know it, survives resume and compaction, and gives the
 * card prompt section a session-owned fact instead of a disposable binding.
 * A host-only projection folds the log into the current receipt.
 *
 * The session-store package exports the experimental record helpers; the
 * receipt degrades to the binding and committed-text fallbacks only when a
 * projection registry is absent.
 */
import type { Context } from '@deepseek-ai/cordis';
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store';
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session';
import { z } from 'zod';

import { renderCardPrompt } from './card-types.js';

/** Plugin record type carrying one child's card prompt snapshot. */
export const CARD_RECEIPT_RECORD_TYPE = 'plugin:subagent-director/card-prompt';

/** Host-only projection key for the receipt. */
export const CARD_RECEIPT_PROJECTION_KEY = 'subagent-director/card-prompt';

const CARD_RECEIPT_PROJECTION_STATE_VERSION = 3;

/** Receipt schema version. */
export const CARD_RECEIPT_VERSION = 1;

/** One child's durable card prompt snapshot. */
export const CardReceiptSchema = z.object({
  version: z.literal(CARD_RECEIPT_VERSION),
  cardId: z.string().trim().min(1).max(160),
  cardName: z.string().trim().min(1).max(160),
  systemPrompt: z.string().optional(),
  persona: z.string().optional(),
  parentSessionId: z.string().trim().max(160).optional(),
  boundAt: z.number().int().nonnegative(),
});

/** Inferred receipt shape. */
export type CardReceipt = z.infer<typeof CardReceiptSchema>;

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:subagent-director/card-prompt': CardReceipt;
  }
}

/** Outcome of one receipt write, with a reason for the caller's warning. */
export interface CardReceiptWriteResult {
  readonly ok: boolean;
  readonly reason?: string;
}

/** Reader face returned to the card prompt section. */
export interface CardReceiptReader {
  /** Receipt recorded in one session log, or undefined when none is known yet. */
  receiptOf(session: Session): CardReceipt | undefined;
  /** Resolves once registration has either yielded a handle or degraded. */
  readonly ready: Promise<void>;
}

interface CardReceiptProjectionState {
  readonly inheritedEventCount: number;
  readonly receipt: CardReceipt | null;
  readonly receiptSeq: number | null;
}

interface ProjectionHandleLike {
  stateOf(session: Session): CardReceiptProjectionState | null | undefined;
}

interface ProjectionRegistryLike {
  register(definition: {
    key: string;
    stateSchema: unknown;
    stateVersion: number;
    init(header: unknown, inheritedEventCount: unknown): CardReceiptProjectionState;
    apply(state: CardReceiptProjectionState, event: SessionEvent): CardReceiptProjectionState;
  }): Promise<ProjectionHandleLike> | ProjectionHandleLike;
}

const CardReceiptProjectionStateSchema = z.object({
  inheritedEventCount: z.number().int().nonnegative(),
  receipt: z.union([CardReceiptSchema, z.null()]),
  receiptSeq: z.number().int().nonnegative().nullable(),
});

/**
 * Append the card receipt to the child's log.
 * @param session - child session that receives the record.
 * @param receipt - snapshot taken at delegation time.
 * @returns success or the reason the caller should warn about.
 */
export function writeCardReceipt(session: Session, receipt: CardReceipt): CardReceiptWriteResult {
  const parsed = CardReceiptSchema.safeParse(receipt);
  if (!parsed.success) {
    return { ok: false, reason: 'the card receipt failed schema validation' };
  }
  try {
    appendPluginRecord(session, CARD_RECEIPT_RECORD_TYPE, parsed.data);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Render one receipt to the child prompt text. */
export function renderCardReceipt(receipt: CardReceipt): string {
  return renderCardPrompt({
    name: receipt.cardName,
    systemPrompt: receipt.systemPrompt,
    persona: receipt.persona,
  });
}

/**
 * Register the host-only receipt projection.
 * @param ctx - plugin context owning the registration.
 * @param audit - optional sink for an unavailable or failed registration.
 * @returns a synchronous reader that stays empty until the projection is ready.
 */
export function registerCardReceiptProjection(
  ctx: Context,
  audit?: (message: string) => void,
): CardReceiptReader {
  let handle: ProjectionHandleLike | undefined;
  let markReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const fail = (error: unknown): void => {
    audit?.(
      'card receipt projection was not registered: ' +
        (error instanceof Error ? error.message : String(error)),
    );
  };
  const registry = ctx.get('sessionProjections') as ProjectionRegistryLike | undefined;
  if (registry?.register === undefined) {
    audit?.('no session projection registry is mounted; card receipts resolve through bindings and committed text');
    markReady();
  } else {
    const definition = {
      key: CARD_RECEIPT_PROJECTION_KEY,
      stateVersion: CARD_RECEIPT_PROJECTION_STATE_VERSION,
      stateSchema: CardReceiptProjectionStateSchema,
      init: (_header: unknown, inheritedEventCount: unknown): CardReceiptProjectionState => ({
        inheritedEventCount:
          typeof inheritedEventCount === 'number'
          && Number.isSafeInteger(inheritedEventCount)
          && inheritedEventCount >= 0
            ? inheritedEventCount
            : 0,
        receipt: null,
        receiptSeq: null,
      }),
      apply: (state: CardReceiptProjectionState, event: SessionEvent): CardReceiptProjectionState => {
        if (event.seq < state.inheritedEventCount) return state;
        const record = pluginRecordOf(event);
        if (record === undefined || record.type !== CARD_RECEIPT_RECORD_TYPE) return state;
        const parsed = CardReceiptSchema.safeParse(record.data);
        if (!parsed.success) return state;
        if (state.receipt === null || state.receiptSeq === null) {
          return { ...state, receipt: parsed.data, receiptSeq: event.seq };
        }
        if (event.seq <= state.receiptSeq) return state;
        if (parsed.data.boundAt < state.receipt.boundAt) return state;
        return { ...state, receipt: parsed.data, receiptSeq: event.seq };
      },
    };
    try {
      const registration = registry.register(definition);
      void Promise.resolve(registration).then(
        (registered) => {
          if (typeof registered?.stateOf === 'function') {
            handle = registered;
          }
          markReady();
        },
        (error: unknown) => {
          fail(error);
          markReady();
        },
      );
    } catch (error) {
      fail(error);
      markReady();
    }
  }
  return {
    ready,
    receiptOf(session: Session): CardReceipt | undefined {
      if (handle === undefined) return undefined;
      try {
        const parsed = CardReceiptSchema.safeParse(handle.stateOf(session)?.receipt);
        return parsed.success ? parsed.data : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
