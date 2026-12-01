/**
 * Official Timeline plugin compatibility for the Director main agent.
 *
 * The Timeline plugin (`@deepseek-ai/dsh-timeline`) mounts its planning tools
 * in a scope every Director session inherits from and provides the `timeline`
 * service, which exposes session storage only: it answers whether one Session can
 * own records, never whether one agent owns the planning tools. Enablement is
 * therefore observable through the live tool catalog alone, so the probe below is
 * the single source of truth and the prompt block stays absent whenever those
 * tools are not visible to the exact agent.
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import { scopeOf } from '@deepseek-ai/dsh-scope';

/** The five planning tools the Timeline plugin registers. */
export const TIMELINE_PLANNING_TOOLS = [
  'timeline_tree',
  'timeline_tasks',
  'timeline_pull',
  'timeline_read',
  'timeline_reply',
] as const;

/** Any one of the planning tools proves the plugin is active for the agent. */
export const TIMELINE_PROBE_TOOL = 'timeline_tree';

/**
 * Whether the Timeline planning tools are visible to one agent.
 * @param agent - the live agent whose tool catalog is inspected, when available.
 * @returns false for an absent agent, a closed registry, or any composition error.
 */
export function hasTimelinePlanning(agent: Agent | undefined): boolean {
  if (agent === undefined) return false;
  try {
    const tools = agent.ctx.tools as unknown as {
      getAll(scope?: unknown): readonly { name: string }[];
    };
    return tools.getAll(scopeOf(agent.ctx)).some((definition) => definition.name === TIMELINE_PROBE_TOOL);
  } catch {
    return false;
  }
}

/**
 * Director-specific Timeline rules. Timeline replaces the per-agent Todo list, so
 * the main agent owns the shared tree while children only report into it.
 * @returns the prompt block appended only while the probe holds.
 */
export function renderTimelineDirective(): string {
  return [
    '- Timeline is enabled in this session and its planning tools belong to your orchestration surface, not to the work tools you must delegate:',
    '  - Before multi-step work, select or start the goal tree with timeline_tree and split the deliverables into checkable tasks with timeline_tasks.',
    '  - Save the tasks before you delegate; every delegation prompt must carry "Timeline: tree=<id>; tasks=<ids>" together with the scope and the completion criteria.',
    '  - Children cannot change the tree, so record their reported progress and blockers yourself and verify the evidence before marking a task done.',
    '  - Save progress before waiting for workers; a worker that reports a missing tree or task id needs the latest assignment repeated, not a new tree.',
    '  - Read open discussions with timeline_read, save shared replies with timeline_reply, and apply a pause or continue request before confirming it.',
    '  - Before the final answer, call timeline_pull for the goal, continue eligible work, and recheck blocked dependencies once.',
  ].join('\n');
}
