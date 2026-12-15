/**
 * Director Mode contract section.
 *
 * Registered by the host entry as an ordinary prompt section; its text is
 * empty for every non-Director agent, so the contract reaches only sessions
 * composed from the Director preset.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';

import { directorAllowedNames } from './director-guard.js';
import { hasTimelinePlanning, renderTimelineDirective } from './timeline.js';

/** Stable prompt section name. */
export const DIRECTOR_POLICY_SECTION = 'subagent-director:director-policy';

/** Prompt order: near the top, above the card list. */
export const DIRECTOR_POLICY_ORDER = 55;

/**
 * Narrow the inherited global tools for one Director agent to the orchestration
 * allowlist. The preset already omits work tools; this covers host compositions
 * that mount their own tools and hides dynamically registered MCP tools.
 *
 * The allowlist follows the inherited catalog rather than the Agent's current
 * view: providers such as Agent Teams add their tools to an Agent after this
 * narrowing, so a known inherited name must stay allowed until that set arrives.
 * @param agent - live Director agent whose inherited tool set is narrowed.
 * @param delegationTool - configured model-facing delegation tool name.
 * @returns the restriction disposer, or undefined when the allowlist is empty.
 */
export function restrictDirectorWorkTools(
  agent: Agent,
  delegationTool: string,
): (() => void) | undefined {
  const tools = agent.ctx.tools as unknown as {
    getAll(scope?: unknown): readonly { name: string }[];
    restrict(filter: { allow?: string[]; deny?: string[] }): () => void;
  };
  let scope: ReturnType<typeof scopeOf> = undefined;
  try {
    scope = scopeOf(agent.ctx);
  } catch {
    scope = undefined;
  }
  let chain: readonly unknown[] = [];
  if (scope !== undefined) {
    try {
      chain = scopeChainOf(scope);
    } catch {
      chain = [];
    }
  }
  // A PTC root exposes only the reserved `run_code` program entry; there are
  // no model-facing registry tools to narrow, so it is excluded from both
  // sets and the restriction becomes a no-op instead of denying the entry.
  const isRegistryTool = (definition: { name: string }): boolean => definition.name !== 'run_code';
  const inherited = new Set<string>();
  for (const key of [undefined, ...chain]) {
    if (scope !== undefined && key === scope) continue;
    for (const definition of tools.getAll(key as never)) {
      if (isRegistryTool(definition)) inherited.add(definition.name);
    }
  }
  const visible = new Set(tools.getAll(scope).filter(isRegistryTool).map((definition) => definition.name));
  // Keep every allowlisted name the inherited catalog knows, even when the Agent
  // has not received it yet: per-Agent providers add their tools after this
  // restriction and do not emit tools/change. An unregistered name is absent
  // from `inherited`, so restrict() never receives an unknown allow name.
  const allow = directorAllowedNames(delegationTool).filter((name) => inherited.has(name));
  if (allow.length === 0) {
    const allowed = new Set(directorAllowedNames(delegationTool));
    const deny = [...visible].filter((name) => inherited.has(name) && !allowed.has(name));
    return deny.length === 0 ? undefined : tools.restrict({ deny });
  }
  return tools.restrict({ allow });
}

/** Live capabilities that select conditional contract blocks. */
export interface DirectorPolicyOptions {
  /** Whether the Timeline planning tools are visible to this session. */
  timeline?: boolean;
  /** Whether Agent Teams is on for this session. */
  team?: boolean;
}

/**
 * Build the Director contract prose.
 * @param toolName - configured model-facing delegation tool name.
 * @param options - live capabilities that select conditional blocks.
 */
export function renderDirectorPolicy(toolName: string, options: DirectorPolicyOptions = {}): string {
  const lines = [
    'Director Mode contract:',
    '- You are an orchestration-only agent. You have no file, shell, search, skill, workflow, or built-in subagent tools. Never claim to have inspected or changed anything yourself.',
    '- Every subagent must be started through a character card. The card guidance below states when each card is recommended and when it is not.',
    '- Search before creating: call subagent_card_search to look for an existing match (pass includeClosed: true to include the closed pool), and subagent_card_get to read a candidate\'s full guidance. Reuse a card that fits; a closed-pool card returns to active after one successful delegation to its id. Repair wrong guidance or a stale child prompt with subagent_card_update instead of creating a near-duplicate; a card the user locked against main-agent edits rejects that call, so leave it unchanged and ask the user. Call subagent_card_create only when nothing matches, then call ' +
      toolName +
      ' with the returned id. Never call ' +
      toolName +
      ' with an invented id.',
    "- Do not take over a failed subagent's task. Retry with a clearer card or prompt, reassign through Agent Teams, or report the blocker with the evidence gathered so far.",
    '- Delegate in the background by default: omit run_in_background or set it to true unless your very next step needs that result. A background call returns the durable subagent id immediately and the runtime reports the outcome later, so keep working instead of blocking. When this instance cannot run background children, either because the transport cannot keep a child conversation or because background execution is disabled, the call waits and returns the result in its own response instead.',
    '- A delegation that did run in the background reports back as a completion notice. Never poll for it and never re-check a running child with repeated calls; call wait_agent to yield until a notice, a message, or the user arrives, and call it again when it times out.',
    '- Steer a child with send_message when its scope changed or it must act again; a message starts a later turn in the same child conversation.',
  ];
  lines.push(
    options.team === true
      ? '- Agent Teams is available in this session and is enabled. Track every delegated workstream on the shared task board: create one task per workstream with its acceptance criteria and write scopes, assign the owner named by list_agents, and complete it only after you verified the delivered evidence. A task-board change does not wake wait_agent, so use send_message when a teammate must act.'
      : '- Agent Teams is off in this session. Do not call the team task tools; coordinate through background delegations, completion notices, send_message, and wait_agent instead.',
  );
  if (options.timeline === true) lines.push(renderTimelineDirective());
  lines.push(
    '- Every delegation prompt must be self-contained: goal, context, constraints, expected output, and acceptance criteria. Children do not see this conversation.',
    '- Answer the user only after the delegated work settles: wait for the required completion notices, integrate the results, and state remaining gaps.',
  );
  return lines.join('\n');
}

/** Per-agent capability probes used while assembling the contract section. */
export interface DirectorPolicyProbes {
  /** Timeline enablement; defaults to the live tool-catalog probe. */
  timeline?: (agent: Agent | undefined) => boolean;
  /** Agent Teams enablement; defaults to off so the contract never claims an absent board. */
  team?: (agent: Agent | undefined) => boolean;
}

/**
 * Register the Director contract section. The text function is scoped by the
 * calling agent's preset, so one host registration serves every session.
 * @param ctx - host plugin context.
 * @param isDirector - classifies a live agent.
 * @param toolName - configured delegation tool name.
 */
export function applyDirectorPolicy(
  ctx: Context,
  isDirector: (agent?: Agent) => boolean,
  toolName: string,
  probes: DirectorPolicyProbes = {},
): void {
  const timeline = probes.timeline ?? hasTimelinePlanning;
  const team = probes.team ?? (() => false);
  const register = (owner: Context): void => {
    const systemPrompt = owner.get('systemPrompt') as
      | {
          section(section: {
            name: string;
            order: number;
            interpolate: boolean;
            text: (context: { agent?: Agent } | undefined) => string;
          }): () => void;
        }
      | undefined;
    if (systemPrompt === undefined) return;
    owner.effect(
      () =>
        systemPrompt.section({
          name: DIRECTOR_POLICY_SECTION,
          order: DIRECTOR_POLICY_ORDER,
          interpolate: false,
          text: (context: { agent?: Agent } | undefined) => {
            const agent = context?.agent;
            if (!isDirector(agent)) return '';
            return renderDirectorPolicy(toolName, {
              timeline: timeline(agent) === true,
              team: team(agent) === true,
            });
          },
        }),
      'subagent-director: director policy section',
    );
  };

  if (ctx.get('systemPrompt') !== undefined) {
    register(ctx);
    return;
  }
  ctx.inject(['systemPrompt'], (child) => register(child));
}
