import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent';
import {
  clearResidentHandles,
  closeResident,
  createActivationCapture,
  discardActivationCapture,
  markResidentEnded,
  noteAgentDisposed,
  noteSubagentEnd,
  noteSubagentStart,
  runWithActivationCapture,
  trackResident,
} from '../src/resident-handles.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeActivation(childId: string, dispose: () => Promise<void> = async () => {}): SubagentActivation {
  return {
    childId,
    name: childId,
    messageId: 'message-1',
    result: Promise.resolve({ stopReason: 'completed', output: [] }),
    dispose,
  } as unknown as SubagentActivation;
}

function runInfo(runId: string, id: string, parentSessionId = 'parent-1') {
  return { runId, id, parentSessionId, local: true };
}

function startRun(runId: string, id: string, parent = 'parent-1', agent?: object): void {
  noteSubagentStart(runInfo(runId, id, parent), agent);
}

function endRun(runId: string, id: string, parent = 'parent-1'): void {
  noteSubagentEnd(runInfo(runId, id, parent));
}

function startOtherChildren(count: number, prefix = 'other'): void {
  for (let index = 0; index < count; index += 1) {
    startRun(`run-${prefix}-${index}`, `child-${prefix}-${index}`, 'parent-1');
  }
}

describe('resident activation identities', () => {
  beforeEach(() => {
    clearResidentHandles();
  });

  it('captures the runId emitted inside one startActivation scope', async () => {
    const dispose = vi.fn(async () => {});
    const capture = createActivationCapture('parent-1', 'child-1');
    const activation = await runWithActivationCapture(capture, async () => {
      noteSubagentStart(runInfo('run-a', 'child-1'), { id: 'agent-a' });
      return fakeActivation('child-1', dispose);
    });
    expect(capture.runId).toBe('run-a');
    trackResident('parent-1', activation, capture.runId);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('drops an uncommitted start capture after a failed startActivation', async () => {
    const capture = createActivationCapture('parent-1', 'child-1');
    await expect(
      runWithActivationCapture(capture, async () => {
        noteSubagentStart(runInfo('run-a', 'child-1'));
        throw new Error('start failed');
      }),
    ).rejects.toThrow('start failed');
    expect(capture.runId).toBe('run-a');
    discardActivationCapture(capture);
    startRun('run-b', 'child-1');
    trackResident('parent-1', fakeActivation('child-1'), 'run-a');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    trackResident('parent-1', fakeActivation('child-1'), 'run-b');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
  });

  it('does not let an old receipt register over a newer same-id activation', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    endRun('run-a', 'child-1', 'parent-1');
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    // A was disposed while noteCardUse was pending; its delayed registration
    // must not revive A or displace B.
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('marks an activation that ended before registration as ended, not live', async () => {
    const dispose = vi.fn(async () => {});
    const agent = { id: 'agent-a' };
    startRun('run-a', 'child-1', 'parent-1', agent);
    noteAgentDisposed(agent);
    endRun('run-a', 'child-1', 'parent-1');
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(dispose).not.toHaveBeenCalled();
  });


  it('captures a Cordis-delivered start event within the in-flight activation call', async () => {
    const ctx = new Context();
    ctx.on('subagent/start', (info) => {
      noteSubagentStart(info, { id: 'agent-a' });
    }, { global: true });
    const capture = createActivationCapture('parent-1', 'child-1');
    const activation = await runWithActivationCapture(capture, async () => {
      await Promise.resolve();
      ctx.emit('subagent/start', { runId: 'run-a', id: 'child-1', parentSessionId: 'parent-1', local: true } as never);
      return fakeActivation('child-1');
    });
    expect(capture.runId).toBe('run-a');
    trackResident('parent-1', activation, capture.runId);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
  });

  it('marks an early end edge before registration as ended without an agent reference', async () => {
    const dispose = vi.fn(async () => {});
    startRun('run-a', 'child-1');
    endRun('run-a', 'child-1');
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(dispose).not.toHaveBeenCalled();
  });

  it('ignores a stale duplicate start for an already-ended old epoch after B started', async () => {
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    endRun('run-a', 'child-1', 'parent-1');
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a-again' });
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('ignores late end and disposed edges from an old activation after a new one started', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    startRun('run-a', 'child-1', 'parent-1', agentA);
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const captureB = createActivationCapture('parent-1', 'child-1');
    const activationB = await runWithActivationCapture(captureB, async () => {
      startRun('run-b', 'child-1', 'parent-1', agentB);
      return fakeActivation('child-1', disposeB);
    });
    trackResident('parent-1', activationB, captureB.runId);
    endRun('run-a', 'child-1', 'parent-1');
    noteAgentDisposed(agentA);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('keeps B intact when an in-flight A close settles after B started with a new receipt', async () => {
    const pendingA = deferred<void>();
    const disposeA = vi.fn(() => pendingA.promise);
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const closingA = closeResident('parent-1', 'child-1');
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
    pendingA.resolve();
    await expect(closingA).resolves.toBe('closed');
    expect(disposeA).toHaveBeenCalledTimes(1);
    // The late A success did not turn B into a live activation again.
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('reports A close failure truthfully while B remains the current target', async () => {
    const pendingA = deferred<void>();
    const disposeA = vi.fn(() => pendingA.promise);
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const closingA = closeResident('parent-1', 'child-1');
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    pendingA.reject(new Error('A teardown failed'));
    await expect(closingA).rejects.toThrow('A teardown failed');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('does not let a late A close make an unknown same-id B look closeable or closed', async () => {
    const pendingA = deferred<void>();
    const disposeA = vi.fn(() => pendingA.promise);
    const agentA = { id: 'agent-a' };
    startRun('run-a', 'child-1', 'parent-1', agentA);
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const closingA = closeResident('parent-1', 'child-1');
    // B is a host cold resume not started by this plugin (no tracked receipt).
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    pendingA.resolve();
    await expect(closingA).resolves.toBe('closed');
    endRun('run-a', 'child-1', 'parent-1');
    noteAgentDisposed(agentA);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    endRun('run-b', 'child-1', 'parent-1');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
  });

  it('reports a host-shaped rejection once, then closes idempotently when disposed already ended it', async () => {
    const pending = deferred<void>();
    const dispose = vi.fn(() => pending.promise);
    const agent = { id: 'agent-a' };
    startRun('run-a', 'child-1', 'parent-1', agent);
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    const first = closeResident('parent-1', 'child-1');
    // Exact host manager order: agent/disposed and subagent/end publish before
    // finishDisposal returns its failure through the cached closing promise.
    noteAgentDisposed(agent);
    endRun('run-a', 'child-1', 'parent-1');
    pending.reject(new Error('activation handle disposal failed'));
    await expect(first).rejects.toThrow('activation handle disposal failed');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('shares a pending rejection across duplicate callers even after the end edge arrives', async () => {
    const pending = deferred<void>();
    const dispose = vi.fn(() => pending.promise);
    startRun('run-a', 'child-1', 'parent-1');
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    const first = closeResident('parent-1', 'child-1');
    endRun('run-a', 'child-1', 'parent-1');
    const duplicate = closeResident('parent-1', 'child-1');
    pending.reject(new Error('shared host teardown failure'));
    await expect(first).rejects.toThrow('shared host teardown failure');
    await expect(duplicate).rejects.toThrow('shared host teardown failure');
    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('retries a rejection that did not publish an end edge', async () => {
    const firstAttempt = deferred<void>();
    const secondAttempt = deferred<void>();
    const dispose = vi.fn()
      .mockImplementationOnce(() => firstAttempt.promise)
      .mockImplementationOnce(() => secondAttempt.promise);
    startRun('run-a', 'child-1', 'parent-1');
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    const first = closeResident('parent-1', 'child-1');
    firstAttempt.reject(new Error('retryable teardown failure'));
    await expect(first).rejects.toThrow('retryable teardown failure');
    const second = closeResident('parent-1', 'child-1');
    expect(dispose).toHaveBeenCalledTimes(2);
    secondAttempt.resolve();
    await expect(second).resolves.toBe('closed');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('shares one pending rejection across concurrent callers and allows a retry', async () => {
    const firstAttempt = deferred<void>();
    const secondAttempt = deferred<void>();
    const dispose = vi.fn()
      .mockImplementationOnce(() => firstAttempt.promise)
      .mockImplementationOnce(() => secondAttempt.promise);
    startRun('run-a', 'child-1', 'parent-1');
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    const first = closeResident('parent-1', 'child-1');
    const duplicate = closeResident('parent-1', 'child-1');
    firstAttempt.reject(new Error('shared teardown failure'));
    await expect(first).rejects.toThrow('shared teardown failure');
    await expect(duplicate).rejects.toThrow('shared teardown failure');
    expect(dispose).toHaveBeenCalledTimes(1);
    const retry = closeResident('parent-1', 'child-1');
    expect(dispose).toHaveBeenCalledTimes(2);
    secondAttempt.resolve();
    await expect(retry).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('rejects another parent and keeps siblings isolated', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-a', 'parent-1');
    startRun('run-b', 'child-b', 'parent-1');
    trackResident('parent-1', fakeActivation('child-a', disposeA), 'run-a');
    trackResident('parent-1', fakeActivation('child-b', disposeB), 'run-b');
    await expect(closeResident('parent-2', 'child-a')).resolves.toBe('unauthorized');
    await expect(closeResident('parent-1', 'child-a')).resolves.toBe('closed');
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();
    await expect(closeResident('parent-1', 'child-b')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('bounds ended tombstones without evicting live receipts', async () => {
    const liveDispose = vi.fn(async () => {});
    startRun('run-live', 'child-live', 'parent-1');
    trackResident('parent-1', fakeActivation('child-live', liveDispose), 'run-live');
    for (let index = 0; index < 513; index += 1) {
      startRun(`run-${index}`, `child-${index}`, 'parent-1');
      trackResident('parent-1', fakeActivation(`child-${index}`), `run-${index}`);
      endRun(`run-${index}`, `child-${index}`, 'parent-1');
    }
    await expect(closeResident('parent-1', 'child-0')).resolves.toBe('not-tracked');
    await expect(closeResident('parent-1', 'child-512')).resolves.toBe('closed');
    await expect(closeResident('parent-1', 'child-live')).resolves.toBe('closed');
    expect(liveDispose).toHaveBeenCalledTimes(1);
  });

  it('keeps legacy two-argument tracking isolated from identified events', async () => {
    const dispose = vi.fn(async () => {});
    trackResident('parent-1', fakeActivation('child-legacy', dispose));
    markResidentEnded('child-legacy');
    await expect(closeResident('parent-1', 'child-legacy')).resolves.toBe('closed');
    expect(dispose).not.toHaveBeenCalled();
  });

  it('rejects a late receipt after both lifecycle tables evicted its old epoch and B started', async () => {
    const disposeA = vi.fn(async () => {});
    const captureA = createActivationCapture('parent-1', 'child-1');
    const activationA = await runWithActivationCapture(captureA, async () => {
      startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
      return fakeActivation('child-1', disposeA);
    });
    expect(captureA.runId).toBe('run-a');
    endRun('run-a', 'child-1', 'parent-1');
    // B cold-resumes the same durable child id without a plugin receipt.
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    startOtherChildren(1024);
    trackResident('parent-1', activationA, captureA.runId);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
  });

  it('keeps a still-active late receipt while its proof remains, and rejects after eviction', async () => {
    const disposeKeep = vi.fn(async () => {});
    const captureKeep = createActivationCapture('parent-1', 'child-keep');
    const activationKeep = await runWithActivationCapture(captureKeep, async () => {
      startRun('run-keep', 'child-keep', 'parent-1');
      return fakeActivation('child-keep', disposeKeep);
    });
    startOtherChildren(1023, 'keep');
    trackResident('parent-1', activationKeep, captureKeep.runId);
    await expect(closeResident('parent-1', 'child-keep')).resolves.toBe('closed');
    expect(disposeKeep).toHaveBeenCalledTimes(1);

    clearResidentHandles();
    const disposeDrop = vi.fn(async () => {});
    const captureDrop = createActivationCapture('parent-1', 'child-drop');
    const activationDrop = await runWithActivationCapture(captureDrop, async () => {
      startRun('run-drop', 'child-drop', 'parent-1');
      return fakeActivation('child-drop', disposeDrop);
    });
    startOtherChildren(1024, 'drop');
    trackResident('parent-1', activationDrop, captureDrop.runId);
    await expect(closeResident('parent-1', 'child-drop')).resolves.toBe('not-tracked');
    expect(disposeDrop).not.toHaveBeenCalled();
  });

  it('preserves a registered B receipt when an older evicted receipt returns late', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    endRun('run-a', 'child-1', 'parent-1');
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    startOtherChildren(1024);
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('rejects an old late receipt on both sides of its eviction boundary when B started', async () => {
    for (const otherStarts of [1022, 1023]) {
      clearResidentHandles();
      const disposeA = vi.fn(async () => {});
      startRun('run-a', 'child-1', 'parent-1');
      endRun('run-a', 'child-1', 'parent-1');
      startRun('run-b', 'child-1', 'parent-1');
      startOtherChildren(otherStarts);
      trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
      await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
      expect(disposeA).not.toHaveBeenCalled();
    }
  });

  it('treats two unidentified same-child receipts as an unresolved conflict', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    trackResident('parent-1', fakeActivation('child-legacy', disposeB));
    trackResident('parent-1', fakeActivation('child-legacy', disposeA));
    await expect(closeResident('parent-1', 'child-legacy')).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
    await expect(closeResident('parent-1', 'child-legacy')).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
  });

  it('ignores a replayed start for a known active epoch after B became current', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const captureB = createActivationCapture('parent-1', 'child-1');
    const activationB = await runWithActivationCapture(captureB, async () => {
      startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
      return fakeActivation('child-1', disposeB);
    });
    trackResident('parent-1', activationB, captureB.runId);
    // Old A start is replayed while A is known to be unended; B was confirmed.
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('refuses unresolved conflict when an unknown same-child start arrives after idle B', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    // The old A start is observed for the first time after B is current, but
    // without a captured receipt it is indistinguishable from a new activation.
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    await expect(closeResident('parent-2', 'child-1')).resolves.toBe('not-tracked');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
  });

  it('refuses a cold same-child start over an idle live handle without disposing the old activation', async () => {
    const disposeA = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
  });

  it('lets a captured receipt resolve an idle-live conflict and disposes only the new activation', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1', { id: 'agent-a' });
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const captureB = createActivationCapture('parent-1', 'child-1');
    const activationB = await runWithActivationCapture(captureB, async () => {
      startRun('run-b', 'child-1', 'parent-1', { id: 'agent-b' });
      return fakeActivation('child-1', disposeB);
    });
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    trackResident('parent-1', activationB, captureB.runId);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('refuses a captured conflict receipt when public agents.get mismatches the captured run agent', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    startRun('run-a', 'child-1', 'parent-1', agentA);
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    const captureB = createActivationCapture('parent-1', 'child-1');
    const activationB = await runWithActivationCapture(captureB, async () => {
      startRun('run-b', 'child-1', 'parent-1', agentB);
      return fakeActivation('child-1', disposeB);
    });
    trackResident('parent-1', activationB, captureB.runId, agentA);
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
    trackResident('parent-1', activationB, captureB.runId, agentB);
    await expect(closeResident('parent-1', 'child-1', agentB)).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('resolves an idle-live conflict only with the exact captured Agent from public agents.get', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    startRun('run-a', 'child-1', 'parent-1', agentA);
    trackResident('parent-1', fakeActivation('child-1', disposeA), 'run-a');
    startRun('run-b', 'child-1', 'parent-1', agentB);
    await expect(closeResident('parent-1', 'child-1', agentB)).resolves.toBe('not-tracked');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('not-tracked');
    await expect(closeResident('parent-1', 'child-1', agentA)).resolves.toBe('closed');
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();
    await expect(closeResident('parent-1', 'child-1', agentA)).resolves.toBe('closed');
  });

  it('treats unknown end and disposed edges against an unidentified legacy handle as conflict', async () => {
    const dispose = vi.fn(async () => {});
    trackResident('parent-1', fakeActivation('child-legacy', dispose));
    endRun('run-unknown', 'child-legacy', 'parent-1');
    await expect(closeResident('parent-1', 'child-legacy')).resolves.toBe('not-tracked');
    expect(dispose).not.toHaveBeenCalled();

    clearResidentHandles();
    const dispose2 = vi.fn(async () => {});
    trackResident('parent-1', fakeActivation('child-legacy-2', dispose2));
    noteAgentDisposed({ id: 'child-legacy-2' });
    await expect(closeResident('parent-1', 'child-legacy-2')).resolves.toBe('not-tracked');
    expect(dispose2).not.toHaveBeenCalled();
  });

  it('refuses closing a live handle when the exact current Agent differs from its captured run agent', async () => {
    const dispose = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    startRun('run-a', 'child-1', 'parent-1', agentA);
    trackResident('parent-1', fakeActivation('child-1', dispose), 'run-a');
    await expect(closeResident('parent-1', 'child-1', { id: 'another-agent' })).resolves.toBe('not-tracked');
    expect(dispose).not.toHaveBeenCalled();
    await expect(closeResident('parent-1', 'child-1', agentA)).resolves.toBe('closed');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('ignores a replayed active start before the newer receipt returns', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    startRun('run-a', 'child-1', 'parent-1');
    startRun('run-b', 'child-1', 'parent-1');
    startRun('run-a', 'child-1', 'parent-1');
    trackResident('parent-1', fakeActivation('child-1', disposeB), 'run-b');
    await expect(closeResident('parent-1', 'child-1')).resolves.toBe('closed');
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).toHaveBeenCalledTimes(1);
  });
});
