/**
 * Unit tests for the close_subagent tool (issue #1, DSH 0.2.2+ contract).
 *
 * DSH 0.2.2 removed `drainChildren`; the plugin retains each continuable
 * activation receipt and disposes that exact receipt. These tests cover the
 * registry-backed execute contract and the model-visible schema.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SubagentActivation } from '@deepseek-ai/dsh-subagent';
import {
  CLOSE_SUBAGENT_TOOL_NAME,
  createCloseSubagentOutputSchema,
  createCloseSubagentParameters,
  createCloseSubagentTool,
} from '../src/close-tool.js';
import {
  clearResidentHandles,
  closeResident,
  forgetResident,
  markResidentEnded,
  noteSubagentEnd,
  noteSubagentStart,
  supersedeResident,
  trackResident,
} from '../src/resident-handles.js';
import { createCardService } from './card-fixtures.js';

function fakeActivation(childId: string, dispose: () => Promise<void> = async () => {}): SubagentActivation {
  return {
    childId,
    name: childId,
    messageId: 'message-1',
    result: Promise.resolve({ stopReason: 'completed', output: [] }),
    dispose,
  } as unknown as SubagentActivation;
}

describe('createCloseSubagentParameters', () => {
  it('requires subagent_id as a string', () => {
    const schema = createCloseSubagentParameters();
    expect(schema.subagent_id).toMatchObject({ type: 'string', required: true });
  });
});

describe('createCloseSubagentOutputSchema', () => {
  it('returns exactly { closed: boolean }', () => {
    const schema = createCloseSubagentOutputSchema();
    expect(schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: { closed: { type: 'boolean', required: true } },
    });
  });
});

describe('createCloseSubagentTool', () => {
  beforeEach(() => {
    clearResidentHandles();
  });

  it('registers under the stable close_subagent name with lifecycle copy', () => {
    const tool = createCloseSubagentTool({ ctx: {} as never });
    expect(tool.name).toBe(CLOSE_SUBAGENT_TOOL_NAME);
    expect(tool.description).toContain('continuable');
    expect(tool.description).toContain('direct child');
  });

  it('disposes the tracked activation of a direct child', async () => {
    const dispose = vi.fn(async () => {});
    trackResident('agent-1', fakeActivation('child-9', dispose));
    const tool = createCloseSubagentTool({ ctx: {} as never });

    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('closes only the selected sibling activation', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    trackResident('agent-1', fakeActivation('child-a', disposeA));
    trackResident('agent-1', fakeActivation('child-b', disposeB));
    const tool = createCloseSubagentTool({ ctx: {} as never });

    await expect(tool.execute({ subagent_id: 'child-a' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();
    await expect(tool.execute({ subagent_id: 'child-b' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(disposeB).toHaveBeenCalledTimes(1);
  });

  it('treats an activation that already ended as an idempotent close', async () => {
    const dispose = vi.fn(async () => {});
    trackResident('agent-1', fakeActivation('child-9', dispose));
    markResidentEnded('child-9');
    const tool = createCloseSubagentTool({ ctx: {} as never });

    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(dispose).not.toHaveBeenCalled();
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
  });

  it('keeps an ended marker unauthorized for another parent', async () => {
    trackResident('agent-2', fakeActivation('child-9'));
    markResidentEnded('child-9');
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /is not a direct child of the calling agent/,
    );
  });

  it('forgets an ended marker when a new activation of the same child starts', async () => {
    trackResident('agent-1', fakeActivation('child-9'));
    markResidentEnded('child-9');
    supersedeResident('child-9');
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "child-9"/,
    );
  });

  it('coalesces concurrent releases into one disposal', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dispose = vi.fn(() => gate);
    trackResident('agent-1', fakeActivation('child-9', dispose));
    const first = closeResident('agent-1', 'child-9');
    const second = closeResident('agent-1', 'child-9');
    expect(dispose).toHaveBeenCalledTimes(1);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual(['closed', 'closed']);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps the card binding after release in layered mode', async () => {
    const { service } = createCardService();
    await service.ready();
    await service.beginBinding({ sessionId: 'child-9', cardId: 'a', cardName: 'A', retained: true });
    trackResident('agent-1', fakeActivation('child-9'));
    const tool = createCloseSubagentTool({ ctx: {} as never, cards: service, retainBinding: true });
    await tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never);
    expect(service.binding('child-9')).toBeDefined();
  });

  it('removes the card binding after release without retainBinding', async () => {
    const { service } = createCardService();
    await service.ready();
    await service.beginBinding({ sessionId: 'child-9', cardId: 'a', cardName: 'A' });
    trackResident('agent-1', fakeActivation('child-9'));
    const tool = createCloseSubagentTool({ ctx: {} as never, cards: service });
    await tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never);
    expect(service.binding('child-9')).toBeUndefined();
  });

  it('refuses an unresolved conflict without disposing either target or clearing the card binding', async () => {
    const { service } = createCardService();
    await service.ready();
    await service.beginBinding({ sessionId: 'child-9', cardId: 'a', cardName: 'A' });
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    noteSubagentStart({ runId: 'run-a', id: 'child-9', parentSessionId: 'agent-1', local: true }, { id: 'agent-a' });
    trackResident('agent-1', fakeActivation('child-9', disposeA), 'run-a');
    noteSubagentStart({ runId: 'run-b', id: 'child-9', parentSessionId: 'agent-1', local: true }, { id: 'agent-b' });
    const tool = createCloseSubagentTool({ ctx: {} as never, cards: service });
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "child-9"/,
    );
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
    expect(service.binding('child-9')).toBeDefined();
  });

  it('refuses a cross-parent unresolved conflict for both callers without disposal', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    noteSubagentStart({ runId: 'run-a', id: 'child-9', parentSessionId: 'agent-1', local: true }, { id: 'agent-a' });
    trackResident('agent-1', fakeActivation('child-9', disposeA), 'run-a');
    noteSubagentStart({ runId: 'run-b', id: 'child-9', parentSessionId: 'agent-2', local: true }, { id: 'agent-b' });
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "child-9"/,
    );
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-2' } } as never)).rejects.toThrow(
      /cannot release "child-9"/,
    );
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
  });

  it('uses the exact public Agent to resolve a conflict and refuses a mismatched Agent', async () => {
    const disposeA = vi.fn(async () => {});
    const disposeB = vi.fn(async () => {});
    const agentA = { id: 'agent-a' };
    const agentB = { id: 'agent-b' };
    noteSubagentStart({ runId: 'run-a', id: 'child-9', parentSessionId: 'agent-1', local: true }, agentA);
    trackResident('agent-1', fakeActivation('child-9', disposeA), 'run-a');
    noteSubagentStart({ runId: 'run-b', id: 'child-9', parentSessionId: 'agent-1', local: true }, agentB);
    const toolFor = (live: unknown) => createCloseSubagentTool({
      ctx: { get: (name: string) => (name === 'agents' ? { get: (id: string) => (id === 'child-9' ? live : undefined) } : undefined) } as never,
    });
    await expect(toolFor(agentB).execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "child-9"/,
    );
    expect(disposeA).not.toHaveBeenCalled();
    expect(disposeB).not.toHaveBeenCalled();
    await expect(toolFor(agentA).execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();
  });

  it('forgets a receipt after the host disposes the child', async () => {
    trackResident('agent-1', fakeActivation('child-9'));
    forgetResident('child-9');
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "child-9"/,
    );
  });

  it('rejects a target recorded under another direct parent without disposing it', async () => {
    const dispose = vi.fn(async () => {});
    trackResident('agent-2', fakeActivation('child-9', dispose));
    const tool = createCloseSubagentTool({ ctx: {} as never });

    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /is not a direct child of the calling agent/,
    );
    expect(dispose).not.toHaveBeenCalled();
  });

  it('rejects a late evicted receipt instead of closing through it', async () => {
    const dispose = vi.fn(async () => {});
    noteSubagentStart({ runId: 'run-a', id: 'child-evicted', parentSessionId: 'agent-1', local: true });
    noteSubagentEnd({ runId: 'run-a', id: 'child-evicted', parentSessionId: 'agent-1', local: true });
    noteSubagentStart({ runId: 'run-b', id: 'child-evicted', parentSessionId: 'agent-1', local: true });
    for (let index = 0; index < 1024; index += 1) {
      noteSubagentStart({ runId: `run-${index}`, id: `other-${index}`, parentSessionId: 'agent-1', local: true });
    }
    trackResident('agent-1', fakeActivation('child-evicted', dispose), 'run-a');
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'child-evicted' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "child-evicted"/,
    );
    expect(dispose).not.toHaveBeenCalled();
  });

  it('rejects an untracked target instead of claiming a release', async () => {
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'other' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /cannot release "other"/,
    );
  });

  it('keeps the receipt after a disposal failure so a retry can succeed', async () => {
    let attempts = 0;
    const dispose = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('teardown failed');
    });
    trackResident('agent-1', fakeActivation('child-9', dispose));
    const tool = createCloseSubagentTool({ ctx: {} as never });

    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).rejects.toThrow(
      /close_subagent failed to release "child-9".*teardown failed/,
    );
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it('throws a structured error when no calling agent is present', async () => {
    const tool = createCloseSubagentTool({ ctx: {} as never });
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: undefined } as never)).rejects.toThrow(
      /close_subagent requires a calling agent/,
    );
  });

  it('reports a host-shaped failure once and then closes idempotently as ended', async () => {
    let rejectDispose!: (reason?: unknown) => void;
    const pending = new Promise<void>((_resolve, reject) => {
      rejectDispose = reject;
    });
    const dispose = vi.fn(() => pending);
    noteSubagentStart({ runId: 'run-9', id: 'child-9', parentSessionId: 'agent-1', local: true }, { id: 'agent-child-9' });
    trackResident('agent-1', fakeActivation('child-9', dispose), 'run-9');
    const tool = createCloseSubagentTool({ ctx: {} as never });
    const first = tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never);
    noteSubagentEnd({ runId: 'run-9', id: 'child-9', parentSessionId: 'agent-1', local: true });
    rejectDispose(new Error('activation handle disposal failed'));
    await expect(first).rejects.toThrow(/close_subagent failed to release "child-9".*activation handle disposal failed/);
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('closes a newer same-id activation after an older close settles late', async () => {
    let releaseA!: () => void;
    const pendingA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    const disposeA = vi.fn(() => pendingA);
    const disposeB = vi.fn(async () => {});
    noteSubagentStart({ runId: 'run-a', id: 'child-9', parentSessionId: 'agent-1', local: true }, { id: 'agent-a' });
    trackResident('agent-1', fakeActivation('child-9', disposeA), 'run-a');
    const tool = createCloseSubagentTool({ ctx: {} as never });
    const closingA = tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never);
    noteSubagentStart({ runId: 'run-b', id: 'child-9', parentSessionId: 'agent-1', local: true }, { id: 'agent-b' });
    trackResident('agent-1', fakeActivation('child-9', disposeB), 'run-b');
    await expect(tool.execute({ subagent_id: 'child-9' }, { agent: { id: 'agent-1' } } as never)).resolves.toEqual({
      closed: true,
    });
    expect(disposeB).toHaveBeenCalledTimes(1);
    releaseA();
    await expect(closingA).resolves.toEqual({ closed: true });
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).toHaveBeenCalledTimes(1);
  });
});
