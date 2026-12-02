/**
 * Durable card receipt for one child session.
 *
 * The delegation tool writes the card prompt snapshot as a plugin record into
 * the child's own session log before the child runs. The record is ignored by
 * readers that do not know it, survives resume and compaction, and gives the
 * card prompt section a session-owned fact instead of a disposable binding.
 * A host-only projection folds the log into the current receipt.
 */
import type { Context } from '@deepseek-ai/cordis';
import {
  appendPluginRecord,
  pluginRecordOf,
  type Session,
  type SessionEvent,
} from '@deepseek-ai/dsh-session';
import { z } from 'zod';

import { renderCardPrompt } from './card-types.js';

/** Plugin record type carrying one child's card prompt snapshot. */
export const CARD_RECEIPT_RECORD_TYPE = 'plugin:subagent-director/card-prompt';

/** Host-only projection key for the receipt. */
export const CARD_RECEIPT_PROJECTION_KEY = 'subagent-director/card-prompt';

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

/** Reader face returned to the card prompt section. */
export interface CardReceiptReader {
  /** Receipt recorded in one session log, or undefined when none is known yet. */
  receiptOf(session: Session): CardReceipt | undefined;
}

interface ProjectionHandleLike {
  stateOf(session: Session): unknown;
}

interface ProjectionRegistryLike {
  register(definition: {
    key: string;
    stateSchema: unknown;
    stateVersion: number;
    init(header: unknown, inheritedEventCount: unknown): CardReceipt | null;
    apply(state: CardReceipt | null, event: SessionEvent): CardReceipt | null;
  }): unknown;
}

const appendRecord = appendPluginRecord as unknown as (
  session: Session,
  type: string,
  data: CardReceipt,
) => unknown;

/**
 * Append the card receipt to the child's log.
 * @param session - child session that receives the record.
 * @param receipt - snapshot taken at delegation time.
 * @returns whether the record was accepted; an unavailable API only skips it.
 */
export function writeCardReceipt(session: Session, receipt: CardReceipt): boolean {
  try {
    appendRecord(session, CARD_RECEIPT_RECORD_TYPE, CardReceiptSchema.parse(receipt));
    return true;
  } catch {
    return false;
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
  const registry = ctx.get('sessionProjections') as ProjectionRegistryLike | undefined;
  if (registry?.register !== undefined) {
    const definition = {
      key: CARD_RECEIPT_PROJECTION_KEY,
      stateVersion: CARD_RECEIPT_VERSION,
      stateSchema: z.union([CardReceiptSchema, z.null()]),
      init: () => null,
      apply: (state: CardReceipt | null, event: SessionEvent): CardReceipt | null => {
        const record = pluginRecordOf(event);
        if (record === undefined || record.type !== CARD_RECEIPT_RECORD_TYPE) return state;
        const parsed = CardReceiptSchema.safeParse(record.data);
        return parsed.success ? parsed.data : state;
      },
    };
    try {
      void Promise.resolve(registry.register(definition)).then(
        (registered) => {
          if (typeof (registered as ProjectionHandleLike | undefined)?.stateOf === 'function') {
            handle = registered as ProjectionHandleLike;
          }
        },
        (error: unknown) => {
          audit?.(
            'card receipt projection was not registered: ' +
              (error instanceof Error ? error.message : String(error)),
          );
        },
      );
    } catch (error) {
      audit?.(
        'card receipt projection was not registered: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  return {
    receiptOf(session: Session): CardReceipt | undefined {
      if (handle === undefined) return undefined;
      try {
        const state = handle.stateOf(session);
        const parsed = CardReceiptSchema.safeParse(state);
        return parsed.success ? parsed.data : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
