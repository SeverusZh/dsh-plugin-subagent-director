/**
 * Agent Teams defaults for Director sessions.
 *
 * Director Mode enables the shared task board for a new root session unless the
 * session already carries an explicit `team/mode` selection. Root sessions are
 * distinguished by session origin, not by a possible historical fork lineage.
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { scopeOf } from '@deepseek-ai/dsh-scope';

/** The task-board tool that exists only while Team mode is on. */
export const TEAM_PROBE_TOOL = 'team_task_create';

/** Count explicit Team selections recorded in one session log. */
export function teamEventCount(agent: Agent): number {
  const session = agent.session as unknown as {
    snapshotEvents?: () => readonly { type: string }[];
  };
  const events = session.snapshotEvents?.() ?? [];
  return events.filter((event) => event.type === 'team/mode').length;
}

/** Whether this session already has an explicit Team selection. */
export function hasTeamSelection(agent: Agent): boolean {
  return teamEventCount(agent) > 0;
}

/** Whether a root Director session should get the default Team selection. */
export function shouldEnableDirectorTeam(agent: Agent, enabled: boolean): boolean {
  if (!enabled) return false;
  if (agent.session.header.origin === 'subagent') return false;
  return !hasTeamSelection(agent);
}

/** Whether the shared task-board tools are visible to one agent. */
export function hasTeamTools(agent: Agent): boolean {
  try {
    const tools = agent.ctx.tools as unknown as {
      getAll(scope?: unknown): readonly { name: string }[];
    };
    return tools.getAll(scopeOf(agent.ctx)).some((definition) => definition.name === TEAM_PROBE_TOOL);
  } catch {
    return false;
  }
}

/**
 * Whether Agent Teams is on for one agent right now.
 * @param ctx - host context carrying the Team service, when mounted.
 * @param agent - the live agent whose tree mode is read.
 * @returns the service answer, or the task-board tool probe when the service is absent.
 */
export function isTeamEnabled(ctx: Context, agent: Agent | undefined): boolean {
  if (agent === undefined) return false;
  const service = ctx.get('agentTeams') as { isEnabled?(caller: Agent): boolean } | undefined;
  if (service?.isEnabled !== undefined) {
    try {
      return service.isEnabled(agent) === true;
    } catch {
      return hasTeamTools(agent);
    }
  }
  return hasTeamTools(agent);
}
