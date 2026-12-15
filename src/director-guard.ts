/**
 * Execution guard that keeps the Director main agent on the orchestration
 * surface. The preset composition controls most visibility; this allowlist
 * rejects every other tool, including dynamically mounted MCP tools whose names
 * a deny list cannot enumerate.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';

import { isDelegationDefinition, nativeDelegations } from './director-native.js';
import { TIMELINE_PLANNING_TOOLS } from './timeline.js';

/** Global tools the Director main agent may call in addition to configured ones. */
export const DIRECTOR_ALLOWED_TOOLS = [
  'subagent_card_create',
  'subagent_card_search',
  'subagent_card_get',
  'subagent_card_update',
  'close_subagent',
  'list_agents',
  'wait_agent',
  'send_message',
  'ask_user_question',
  'session_send_message',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
  ...TIMELINE_PLANNING_TOOLS,
] as const;

/** Names the Director tool catalog may keep for one configured delegation tool. */
export function directorAllowedNames(delegationTool: string, native: Iterable<string> = []): string[] {
  return [delegationTool, ...DIRECTOR_ALLOWED_TOOLS, ...native];
}

/**
 * Static orchestration tools. Native delegation also needs the live definition.
 * @param name - model-facing tool name.
 * @param delegationTool - configured delegation tool name.
 */
export function isDirectorAllowedTool(name: string, delegationTool: string): boolean {
  return name === delegationTool || (DIRECTOR_ALLOWED_TOOLS as readonly string[]).includes(name);
}

/**
 * Register the global guard. It evaluates the caller's live preset on every
 * call, so preset switches apply immediately in both directions.
 * @param ctx - host plugin context carrying the tools service.
 * @param isDirector - classifies a live agent.
 * @param delegationTool - configured delegation tool name.
 */
export function applyDirectorToolGuard(
  ctx: Context,
  isDirector: (agent?: Agent) => boolean,
  delegationTool: string,
  nativeTools?: readonly string[],
): void {
  const tools = ctx.tools as unknown as {
    guard?: (guard: (execution: ToolExecution) => unknown) => () => void;
  };
  if (typeof tools.guard !== 'function') return;
  ctx.effect(
    () =>
      tools.guard!((execution) => {
        if (!isDirector(execution.agent)) return undefined;
        if (isDirectorAllowedTool(execution.name, delegationTool)) return undefined;
        if (isDelegationDefinition(execution.definition)) {
          const native = nativeDelegations(execution.agent, delegationTool, nativeTools);
          if (native.get(execution.name) === execution.definition) return undefined;
        }
        return {
          reason: `Director Mode cannot call "${execution.name}" directly. Use an available delegation tool such as ${delegationTool}.`,
        };
      }),
    'subagent-director: director tool guard',
  );
}
