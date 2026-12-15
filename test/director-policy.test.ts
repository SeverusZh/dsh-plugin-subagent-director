import { describe, it, expect } from 'vitest';
import {
  applyDirectorPolicy,
  DIRECTOR_POLICY_SECTION,
  renderDirectorPolicy,
} from '../src/director-policy.js';

describe('Director contract section', () => {
  it('states the card-first, no-takeover, and notification-driven rules', () => {
    const text = renderDirectorPolicy('subagent_role');
    expect(text).toContain('subagent_card_create');
    expect(text).toContain('Do not take over a failed subagent');
    expect(text).toContain('Every delegation prompt must be self-contained');
    expect(text).toContain('returns to active after one successful delegation');
    expect(text).toContain('Delegate in the background by default');
    expect(text).toContain('Never poll for it');
    expect(text).toContain('wait_agent');
    expect(text).toContain('send_message');
    expect(text).toContain('returns the result in its own response');
    expect(text).toContain('background execution is disabled');
    expect(text).not.toContain('unpin');
  });

  it('renders the task-board rule only while Agent Teams is on', () => {
    const on = renderDirectorPolicy('subagent_role', { team: true });
    expect(on).toContain('Agent Teams is available');
    expect(on).toContain('shared task board');
    const off = renderDirectorPolicy('subagent_role', { team: false });
    expect(off).toContain('Agent Teams is off');
    expect(off).not.toContain('shared task board');
    expect(off).not.toContain('team_task_');
  });

  it('reserves reassignment for the lead and separates external notifications from card messages', () => {
    const lead = renderDirectorPolicy('dispatch_role', {
      team: true,
      timeline: true,
      nativeTools: ['subagent_codex', 'subagent_claude_code'],
    });
    expect(lead).toContain('Keep one-shot tasks assigned to the lead');
    expect(lead).toContain('end the turn without a final report');
    expect(lead).toContain('Never send_message or close_subagent');
    expect(lead).toContain('Default to dispatch_role');
    expect(lead).toContain('timeline_pull');
    const member = renderDirectorPolicy('dispatch_role', { team: true, teamMember: true });
    expect(member).toContain('ask the lead to reassign');
    expect(member).not.toContain('As team lead');
    expect(member).not.toContain('one-shot');
    expect(member).not.toContain('end the turn');
  });

  it('renders only for Director agents', () => {
    const sections: Array<{ name: string; text: (context: { agent?: { id: string } } | undefined) => string }> = [];
    const ctx = {
      get: (name: string) =>
        name === 'systemPrompt'
          ? {
              section: (section: { name: string; text: (context: { agent?: { id: string } } | undefined) => string }) => {
                sections.push(section);
                return () => {};
              },
            }
          : undefined,
      effect: (callback: () => () => void) => {
        callback();
        return () => {};
      },
      inject: () => {},
      logger: { info: () => {}, warn: () => {}, debug: () => {} },
    };
    applyDirectorPolicy(ctx as never, (agent) => agent?.id === 'director-agent', 'subagent_role');
    expect(sections.map((section) => section.name)).toEqual([DIRECTOR_POLICY_SECTION]);
    expect(sections[0]?.text({ agent: { id: 'director-agent' } })).toContain('Director Mode contract');
    expect(sections[0]?.text({ agent: { id: 'worker' } })).toBe('');
    expect(sections[0]?.text(undefined)).toBe('');
  });
});

import { restrictDirectorWorkTools } from '../src/director-policy.js';

describe('Director work-tool restriction', () => {
  it('keeps only orchestration tools and returns the restriction disposer', () => {
    const allowed: string[][] = [];
    let disposed = 0;
    const agent = {
      ctx: {
        tools: {
          getAll: () => [
            { name: 'bash' },
            { name: 'read' },
            { name: 'subagent_role' },
            { name: 'send_message' },
            { name: 'team_task_create' },
            { name: 'subagent_card_create' },
          ],
          restrict: (filter: { allow?: string[] }) => {
            allowed.push(filter.allow ?? []);
            return () => {
              disposed += 1;
            };
          },
        },
      },
    } as never;
    const dispose = restrictDirectorWorkTools(agent, 'subagent_role');
    expect(allowed).toHaveLength(1);
    expect(allowed[0]).toContain('subagent_role');
    expect(allowed[0]).toContain('team_task_create');
    expect(allowed[0]).not.toContain('bash');
    expect(allowed[0]).not.toContain('read');
    expect(typeof dispose).toBe('function');
    dispose?.();
    expect(disposed).toBe(1);
  });

  it('skips the restriction on a PTC root that only exposes run_code', () => {
    let restrictCalls = 0;
    const agent = {
      ctx: {
        tools: {
          getAll: () => [{ name: 'run_code' }],
          restrict: () => {
            restrictCalls += 1;
            return () => {};
          },
        },
      },
    } as never;
    expect(restrictDirectorWorkTools(agent, 'subagent_role')).toBeUndefined();
    expect(restrictCalls).toBe(0);
  });

  it('denies visible work tools when no allowlisted tool is visible', () => {
    const filters: Array<{ allow?: string[]; deny?: string[] }> = [];
    const agent = {
      ctx: {
        tools: {
          getAll: () => [{ name: 'bash' }],
          restrict: (filter: { allow?: string[]; deny?: string[] }) => {
            filters.push(filter);
            return () => {};
          },
        },
      },
    } as never;
    expect(typeof restrictDirectorWorkTools(agent, 'subagent_role')).toBe('function');
    expect(filters).toEqual([{ deny: ['bash'] }]);
  });
});
