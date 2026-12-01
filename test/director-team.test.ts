import { describe, it, expect } from 'vitest';
import {
  TEAM_PROBE_TOOL,
  hasTeamSelection,
  hasTeamTools,
  isTeamEnabled,
  shouldEnableDirectorTeam,
  teamEventCount,
} from '../src/director-team.js';

function agent(origin: 'subagent' | undefined, events: Array<{ type: string }>) {
  return {
    session: {
      header: origin === undefined ? {} : { origin },
      snapshotEvents: () => events,
    },
  } as never;
}

describe('Director Agent Teams defaults', () => {
  it('counts explicit team/mode selections', () => {
    expect(teamEventCount(agent(undefined, []))).toBe(0);
    expect(hasTeamSelection(agent(undefined, [{ type: 'team/mode' }]))).toBe(true);
    expect(hasTeamSelection(agent(undefined, [{ type: 'user/message' }]))).toBe(false);
  });

  it('enables new root sessions and respects explicit or child selections', () => {
    expect(shouldEnableDirectorTeam(agent(undefined, []), true)).toBe(true);
    expect(shouldEnableDirectorTeam(agent(undefined, [{ type: 'team/mode' }]), true)).toBe(false);
    expect(shouldEnableDirectorTeam(agent('subagent', []), true)).toBe(false);
    expect(shouldEnableDirectorTeam(agent(undefined, []), false)).toBe(false);
  });
});

function agentWithTools(names: readonly string[]) {
  return {
    id: 'director-1',
    ctx: { tools: { getAll: () => names.map((name) => ({ name })) } },
  } as never;
}

describe('live Agent Teams state', () => {
  it('reads the Team service when it is mounted', () => {
    const agent = agentWithTools([]);
    const ctx = { get: (name: string) => (name === 'agentTeams' ? { isEnabled: () => true } : undefined) } as never;
    expect(isTeamEnabled(ctx, agent)).toBe(true);
    const offCtx = { get: () => ({ isEnabled: () => false }) } as never;
    expect(isTeamEnabled(offCtx, agent)).toBe(false);
  });

  it('falls back to the task-board tool probe', () => {
    const on = agentWithTools(['subagent_role', TEAM_PROBE_TOOL]);
    const off = agentWithTools(['subagent_role']);
    const noService = { get: () => undefined } as never;
    expect(isTeamEnabled(noService, on)).toBe(true);
    expect(isTeamEnabled(noService, off)).toBe(false);
    expect(hasTeamTools(on)).toBe(true);
    expect(hasTeamTools(off)).toBe(false);
    expect(isTeamEnabled(noService, undefined)).toBe(false);
    const broken = { id: 'x', ctx: { tools: { getAll: () => { throw new Error('closed'); } } } } as never;
    expect(hasTeamTools(broken)).toBe(false);
  });
});
