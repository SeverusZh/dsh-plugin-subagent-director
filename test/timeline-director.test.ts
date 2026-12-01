import { describe, it, expect } from 'vitest';
import {
  TIMELINE_PLANNING_TOOLS,
  TIMELINE_PROBE_TOOL,
  hasTimelinePlanning,
  renderTimelineDirective,
} from '../src/timeline.js';
import {
  applyDirectorPolicy,
  renderDirectorPolicy,
  restrictDirectorWorkTools,
} from '../src/director-policy.js';
import { DIRECTOR_ALLOWED_TOOLS, isDirectorAllowedTool } from '../src/director-guard.js';

function agentWith(names: readonly string[]): never {
  return {
    id: 'director-1',
    ctx: {
      tools: {
        getAll: () => names.map((name) => ({ name })),
      },
    },
  } as never;
}

describe('Timeline enablement probe', () => {
  it('reports enabled when the planning tools are visible to the agent', () => {
    const agent = agentWith(['subagent_role', TIMELINE_PROBE_TOOL, 'timeline_tasks']);
    expect(hasTimelinePlanning(agent)).toBe(true);
  });

  it('reports disabled without the planning tools', () => {
    expect(hasTimelinePlanning(agentWith(['subagent_role', 'send_message']))).toBe(false);
    expect(hasTimelinePlanning(undefined)).toBe(false);
  });

  it('swallows a closed or ambiguous registry', () => {
    const broken = {
      id: 'director-1',
      ctx: {
        tools: {
          getAll: () => {
            throw new Error('tool composition error');
          },
        },
      },
    } as never;
    expect(hasTimelinePlanning(broken)).toBe(false);
    expect(hasTimelinePlanning({ id: 'bare' } as never)).toBe(false);
  });
});

describe('Director contract with Timeline', () => {
  it('renders the maintenance rules only while the probe holds', () => {
    const enabled = renderDirectorPolicy('subagent_role', { timeline: true });
    for (const tool of TIMELINE_PLANNING_TOOLS) expect(enabled).toContain(tool);
    expect(enabled).toContain('Timeline: tree=');
    expect(enabled).toContain('Timeline is enabled in this session');
    expect(renderDirectorPolicy('subagent_role')).not.toContain('timeline');
    expect(renderDirectorPolicy('subagent_role', { timeline: false })).not.toContain('timeline');
  });

  it('keeps the block out of the rendered section when the agent has no tools', () => {
    const sections: Array<{ text: (context: { agent?: unknown } | undefined) => string }> = [];
    const ctx = {
      get: (name: string) =>
        name === 'systemPrompt'
          ? {
              section: (section: { text: (context: { agent?: unknown } | undefined) => string }) => {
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
    let timeline = false;
    applyDirectorPolicy(ctx as never, (agent) => agent !== undefined, 'subagent_role', { timeline: () => timeline });
    expect(sections[0]?.text({ agent: { id: 'director-1' } })).not.toContain('timeline');
    timeline = true;
    expect(sections[0]?.text({ agent: { id: 'director-1' } })).toContain('timeline_pull');
    expect(sections[0]?.text(undefined)).toBe('');
  });
});

describe('Director allowlist for Timeline', () => {
  it('admits every planning tool', () => {
    for (const tool of TIMELINE_PLANNING_TOOLS) {
      expect(DIRECTOR_ALLOWED_TOOLS).toContain(tool);
      expect(isDirectorAllowedTool(tool, 'subagent_role')).toBe(true);
    }
    expect(isDirectorAllowedTool('todo_write', 'subagent_role')).toBe(false);
  });

  it('keeps the planning tools visible through the Director restriction', () => {
    const visible = [
      { name: 'subagent_role' },
      { name: 'send_message' },
      ...TIMELINE_PLANNING_TOOLS.map((name) => ({ name })),
    ];
    const allowed: string[][] = [];
    const agent = {
      ctx: {
        tools: {
          getAll: () => visible,
          restrict: (filter: { allow?: string[] }) => {
            allowed.push(filter.allow ?? []);
            return () => {};
          },
        },
      },
    } as never;
    restrictDirectorWorkTools(agent, 'subagent_role');
    for (const tool of TIMELINE_PLANNING_TOOLS) expect(allowed[0]).toContain(tool);
    expect(allowed[0]).not.toContain('bash');
  });
});

describe('Timeline directive text', () => {
  it('names the delegation contract fields', () => {
    const text = renderTimelineDirective();
    expect(text).toContain('timeline_tree');
    expect(text).toContain('timeline_tasks');
    expect(text).toContain('timeline_pull');
    expect(text).toContain('Save the tasks before you delegate');
    expect(text).toContain('Children cannot change the tree');
  });
});
