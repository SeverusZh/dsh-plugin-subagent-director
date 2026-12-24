/**
 * Process-local registry of continuable subagent activations started by this
 * plugin. DSH 0.2.2 removed the per-child `drainChildren` API; the only public
 * per-activation teardown capability is the receipt returned by
 * `startActivation`, so close_subagent must retain and dispose that receipt.
 *
 * The registry is shared by the main entry and the settings bridge entry in the
 * same host process. It cannot survive a host restart: after restart a child is
 * cold rather than resident, so close_subagent reports it as untracked.
 *
 * Host lifecycle events identify one residency epoch by `runId` (both DSH
 * 0.3.0-rc.4 and 0.4.0-alpha.1 publish it on `subagent/start` and
 * `subagent/end`) and local disposal by the exact Agent identity. The durable
 * child id alone is never enough to overwrite a newer activation.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent';

/** Outcome of releasing one tracked activation. */
export type ResidentCloseOutcome = 'closed' | 'not-tracked' | 'unauthorized';

/** Identity shared by one host residency epoch's start/end pair. */
export interface ResidentRunInfo {
  readonly runId: string;
  readonly id: string;
  readonly parentSessionId: string;
  readonly local?: boolean;
}

/** One in-flight startActivation call collecting the host epoch it creates. */
export interface ResidentActivationCapture {
  readonly parentId: string;
  readonly childId?: string;
  runId?: string;
}

interface LifecycleRun {
  readonly runId: string;
  readonly childId: string;
  readonly parentId: string;
  readonly agent?: object;
  ended: boolean;
}

interface LiveResidentHandle {
  readonly kind: 'live';
  readonly parentId: string;
  readonly childId: string;
  readonly activation: SubagentActivation;
  readonly runId?: string;
  readonly agent?: object;
}

/** A lifecycle-ended activation retained so repeated close calls stay idempotent. */
interface EndedResidentHandle {
  readonly kind: 'ended';
  readonly parentId: string;
  readonly childId: string;
  readonly runId?: string;
}

type ResidentHandle = LiveResidentHandle | EndedResidentHandle;

const MAX_ENDED_HANDLES = 512;
const MAX_LIFECYCLE_RUNS = 1024;

const handles = new Map<string, ResidentHandle>();
const attempts = new WeakMap<LiveResidentHandle, Promise<'closed'>>();
let pendingByRun = new Map<string, Promise<'closed'>>();
let runs = new Map<string, LifecycleRun>();
let latestRunByChild = new Map<string, { readonly runId: string; readonly parentId: string }>();
let agentRuns = new WeakMap<object, LifecycleRun>();
let lifecycleObserved = false;
const captureStorage = new AsyncLocalStorage<ResidentActivationCapture>();

function rememberEnded(childId: string, parentId: string, runId?: string): void {
  handles.delete(childId);
  handles.set(childId, {
    kind: 'ended',
    parentId,
    childId,
    ...(runId === undefined ? {} : { runId }),
  });
  let ended = 0;
  for (const entry of handles.values()) if (entry.kind === 'ended') ended += 1;
  if (ended <= MAX_ENDED_HANDLES) return;
  for (const [id, entry] of handles) {
    if (entry.kind !== 'ended') continue;
    handles.delete(id);
    ended -= 1;
    if (ended <= MAX_ENDED_HANDLES) break;
  }
}

function rememberBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value as K | undefined;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function markRunEnded(run: LifecycleRun): void {
  run.ended = true;
  rememberBounded(runs, run.runId, run, MAX_LIFECYCLE_RUNS);
  const current = handles.get(run.childId);
  if (current === undefined || current.kind === 'ended') return;
  if (current.runId === undefined || current.runId !== run.runId) return;
  if (current.parentId !== run.parentId) return;
  rememberEnded(run.childId, current.parentId, current.runId);
}

/** Create a capture context for one startActivation call. */
export function createActivationCapture(parentId: string, childId?: string): ResidentActivationCapture {
  return {
    parentId: String(parentId),
    ...(childId === undefined ? {} : { childId: String(childId) }),
  };
}

/** Run one startActivation call so its host start event binds the exact epoch. */
export function runWithActivationCapture<T>(
  capture: ResidentActivationCapture,
  start: () => Promise<T>,
): Promise<T> {
  return captureStorage.run(capture, start);
}

/** Drop an uncommitted capture after startActivation failed before returning a receipt. */
export function discardActivationCapture(capture: ResidentActivationCapture): void {
  const runId = capture.runId;
  if (runId === undefined) return;
  const run = runs.get(runId);
  runs.delete(runId);
  const childId = run?.childId ?? capture.childId;
  if (childId !== undefined && latestRunByChild.get(childId)?.runId === runId) latestRunByChild.delete(childId);
  if (run?.agent !== undefined) agentRuns.delete(run.agent);
}

/** Observe one published host subagent epoch. */
export function noteSubagentStart(info: ResidentRunInfo, agent?: unknown): void {
  lifecycleObserved = true;
  const runId = String(info.runId);
  const childId = String(info.id);
  const parentId = String(info.parentSessionId);
  // A start for an already observed epoch is a duplicate/replay; it must
  // neither rebind a capture nor reset ended state nor displace a newer
  // same-id activation.
  if (runs.has(runId)) return;
  const capture = captureStorage.getStore();
  if (
    capture !== undefined
    && capture.runId === undefined
    && capture.parentId === parentId
    && (capture.childId === undefined || capture.childId === childId)
  ) {
    capture.runId = runId;
  }
  const existing = handles.get(childId);
  if (existing !== undefined && existing.runId !== runId) {
    // A newer start may be recorded while the previous live receipt is kept
    // until the newer startActivation returns its own receipt. A close in
    // flight cannot outlive its activation, and an ended tombstone is already
    // superseded, so those are removed immediately.
    if (existing.kind === 'ended' || attempts.has(existing)) handles.delete(childId);
  }
  const agentRef = (typeof agent === 'object' && agent !== null) || typeof agent === 'function'
    ? agent
    : undefined;
  const run: LifecycleRun = {
    runId,
    childId,
    parentId,
    ...(agentRef === undefined ? {} : { agent: agentRef }),
    ended: false,
  };
  rememberBounded(runs, runId, run, MAX_LIFECYCLE_RUNS);
  rememberBounded(latestRunByChild, childId, { runId, parentId }, MAX_LIFECYCLE_RUNS);
  if (run.agent !== undefined) agentRuns.set(run.agent, run);
}

/** Observe one ended host subagent epoch. */
export function noteSubagentEnd(info: ResidentRunInfo): void {
  lifecycleObserved = true;
  const runId = String(info.runId);
  const existing = runs.get(runId);
  const run: LifecycleRun = existing === undefined
    ? {
      runId,
      childId: String(info.id),
      parentId: String(info.parentSessionId),
      ended: true,
    }
    : { ...existing, ended: true };
  // Preserve the exact-agent mapping for late disposed events.
  if (existing?.agent !== undefined) agentRuns.set(existing.agent, run);
  markRunEnded(run);
}

/** Observe one exact disposed Agent; only an epoch observed at start matches. */
export function noteAgentDisposed(agent: unknown): void {
  if (typeof agent !== 'object' || agent === null) return;
  lifecycleObserved = true;
  const run = agentRuns.get(agent);
  if (run === undefined || run.ended) return;
  markRunEnded(run);
}

/** Retain the activation receipt of one continuable child for later release. */
export function trackResident(parentId: string, activation: SubagentActivation, runId?: string): void {
  const childId = String(activation.childId);
  const parent = String(parentId);
  if (runId !== undefined) {
    const key = String(runId);
    const run = runs.get(key);
    const latest = latestRunByChild.get(childId);
    // A delayed receipt is valid only while the bounded lifecycle history
    // still proves this exact epoch is both known and the current generation
    // of this durable child id. Missing/evicted history is uncertainty, not
    // proof of a closeable activation.
    if (run === undefined || latest === undefined) return;
    if (run.childId !== childId || run.parentId !== parent) return;
    if (latest.runId !== key || latest.parentId !== parent) return;
    const current = handles.get(childId);
    if (run.ended === true) {
      if (current?.kind === 'ended' && current.runId === key) return;
      if (current?.kind === 'live' && current.runId !== key) return;
      rememberEnded(childId, parent, key);
      return;
    }
    if (current?.runId === key) return;
    if (current?.kind === 'live' && attempts.has(current)) return;
    handles.delete(childId);
    handles.set(childId, {
      kind: 'live',
      parentId: parent,
      childId,
      activation,
      runId: key,
      ...(run.agent === undefined ? {} : { agent: run.agent }),
    });
    return;
  }
  // Without an identified lifecycle epoch, an unverified legacy receipt may
  // register only on a clean slate; it must never replace an existing receipt
  // (live or ended) or run after any host lifecycle history was observed.
  if (lifecycleObserved) return;
  if (handles.has(childId) || latestRunByChild.has(childId)) return;
  handles.set(childId, { kind: 'live', parentId: parent, childId, activation });
}

/**
 * Mark a tracked activation ended so closing it again is an idempotent success.
 * The exact activation identity is checked when supplied.
 */
export function markResidentEnded(childId: string, activation?: SubagentActivation): void {
  const key = String(childId);
  const entry = handles.get(key);
  if (entry === undefined || entry.kind === 'ended') return;
  if (activation !== undefined && entry.activation !== activation) return;
  rememberEnded(key, entry.parentId, entry.runId);
}

/** Drop a receipt without retaining an ended tombstone. */
export function forgetResident(childId: string): void {
  handles.delete(String(childId));
}

/**
 * Forget an ended receipt when no newer activation was observed through
 * lifecycle events; an observed start already replaces the entry itself.
 */
export function supersedeResident(childId: string): void {
  const key = String(childId);
  const entry = handles.get(key);
  if (entry?.kind === 'ended') handles.delete(key);
}

/**
 * Release one tracked activation by durable child id.
 *
 * A target started by another plugin or before a host restart is untracked; a
 * target recorded under a different direct parent is unauthorized. The first
 * disposal rejection is reported truthfully. A later close reports only what
 * the lifecycle proves: ended activations (including a host teardown that
 * emitted its end edge before rejecting the cached closing promise) close
 * idempotently, while a live activation whose teardown failed without ending
 * stays retryable.
 */
export async function closeResident(parentId: string, childId: string): Promise<ResidentCloseOutcome> {
  const key = String(childId);
  const handle = handles.get(key);
  if (handle === undefined) return 'not-tracked';
  if (handle.parentId !== String(parentId)) return 'unauthorized';
  if (handle.kind === 'ended') {
    const pending = handle.runId === undefined ? undefined : pendingByRun.get(handle.runId);
    if (pending !== undefined) await pending;
    return 'closed';
  }

  const pending = attempts.get(handle);
  if (pending !== undefined) {
    await pending;
    return 'closed';
  }

  let resolveAttempt!: (value: 'closed') => void;
  let rejectAttempt!: (reason?: unknown) => void;
  const attempt = new Promise<'closed'>((resolve, reject) => {
    resolveAttempt = resolve;
    rejectAttempt = reject;
  });
  attempts.set(handle, attempt);
  if (handle.runId !== undefined) pendingByRun.set(handle.runId, attempt);
  void (async () => {
    try {
      await handle.activation.dispose();
      if (handles.get(key) === handle) rememberEnded(key, handle.parentId, handle.runId);
      resolveAttempt('closed');
    } catch (error) {
      rejectAttempt(error);
    } finally {
      attempts.delete(handle);
      if (handle.runId !== undefined && pendingByRun.get(handle.runId) === attempt) pendingByRun.delete(handle.runId);
    }
  })();
  await attempt;
  return 'closed';
}

/** Drop every receipt; used by tests and by plugin unload. */
export function clearResidentHandles(): void {
  handles.clear();
  pendingByRun = new Map<string, Promise<'closed'>>();
  runs = new Map<string, LifecycleRun>();
  latestRunByChild = new Map<string, { readonly runId: string; readonly parentId: string }>();
  agentRuns = new WeakMap<object, LifecycleRun>();
  lifecycleObserved = false;
}
