/**
 * Process-local registry of continuable subagent activations started by this
 * plugin. DSH 0.2.2 removed the per-child `drainChildren` API; the only public
 * per-activation teardown capability is the receipt returned by
 * `startActivation`, so close_subagent must retain and dispose that receipt.
 *
 * The registry is shared by the main entry and the settings bridge entry in the
 * same host process. It cannot survive a host restart: after restart a child is
 * cold rather than resident, so close_subagent reports it as untracked.
 */
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent';

/** Outcome of releasing one tracked activation. */
export type ResidentCloseOutcome = 'closed' | 'not-tracked' | 'unauthorized';

/** One live activation receipt plus the exact direct parent that created it. */
interface LiveResidentHandle {
  readonly parentId: string;
  readonly activation: SubagentActivation;
  readonly ended: false;
}

/** A lifecycle-ended activation retained so repeated close calls stay idempotent. */
interface EndedResidentHandle {
  readonly parentId: string;
  readonly ended: true;
}

type ResidentHandle = LiveResidentHandle | EndedResidentHandle;

const MAX_ENDED_HANDLES = 512;
const handles = new Map<string, ResidentHandle>();
const closing = new Map<string, Promise<void>>();

/** Record an ended activation and bound retained tombstones. */
function rememberEnded(childId: string, parentId: string): void {
  handles.delete(childId);
  handles.set(childId, { parentId, ended: true });
  let ended = 0;
  for (const entry of handles.values()) if (entry.ended) ended += 1;
  if (ended <= MAX_ENDED_HANDLES) return;
  for (const [id, entry] of handles) {
    if (!entry.ended) continue;
    handles.delete(id);
    ended -= 1;
    if (ended <= MAX_ENDED_HANDLES) break;
  }
}

/** Retain the activation receipt of one continuable child for later release. */
export function trackResident(parentId: string, activation: SubagentActivation): void {
  const childId = String(activation.childId);
  handles.delete(childId);
  handles.set(childId, { parentId, activation, ended: false });
}

/**
 * Mark a tracked activation ended so closing it again is an idempotent success.
 * The exact activation identity is checked when supplied.
 */
export function markResidentEnded(childId: string, activation?: SubagentActivation): void {
  const key = String(childId);
  if (closing.has(key)) return;
  const entry = handles.get(key);
  if (entry === undefined || entry.ended) return;
  if (activation !== undefined && entry.activation !== activation) return;
  rememberEnded(key, entry.parentId);
}

/** Drop a receipt without retaining an ended tombstone. */
export function forgetResident(childId: string): void {
  handles.delete(String(childId));
}

/**
 * Forget an ended receipt when a later activation of the same child id starts.
 * A cold resume is then untracked again rather than closing its predecessor.
 */
export function supersedeResident(childId: string): void {
  const key = String(childId);
  if (closing.has(key)) return;
  const entry = handles.get(key);
  if (entry?.ended === true) handles.delete(key);
}

/**
 * Release one tracked activation by durable child id.
 *
 * A target started by another plugin or before a host restart is untracked; a
 * target recorded under a different direct parent is unauthorized. The live
 * receipt is retained until disposal succeeds, so a failed teardown can be
 * retried; an activation that already ended is reported closed idempotently.
 */
export async function closeResident(parentId: string, childId: string): Promise<ResidentCloseOutcome> {
  const key = String(childId);
  const handle = handles.get(key);
  if (handle === undefined) {
    const pending = closing.get(key);
    if (pending !== undefined) {
      await pending;
      return 'closed';
    }
    return 'not-tracked';
  }
  if (handle.parentId !== parentId) return 'unauthorized';
  if (handle.ended) return 'closed';

  const pending = closing.get(key);
  if (pending !== undefined) {
    await pending;
    return 'closed';
  }

  const disposal = Promise.resolve().then(() => handle.activation.dispose());
  closing.set(key, disposal);
  try {
    await disposal;
    rememberEnded(key, handle.parentId);
    return 'closed';
  } finally {
    closing.delete(key);
  }
}

/** Drop every receipt; used by tests and by plugin unload. */
export function clearResidentHandles(): void {
  handles.clear();
  closing.clear();
}
