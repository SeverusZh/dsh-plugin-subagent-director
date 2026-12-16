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
import { nativeDelegations } from './director-native.js';
import { audienceOf } from './prompt-audience.js';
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
  nativeTools?: readonly string[],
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
  const native = nativeDelegations(agent, delegationTool, nativeTools);
  const allowed = new Set(directorAllowedNames(delegationTool, native.keys()));
  const allow = [...allowed].filter((name) => inherited.has(name));
  if (allow.length === 0) {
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
  /** Whether this Director is a worker on the lead's board. */
  teamMember?: boolean;
  /** One-shot delegation tools visible to this root. */
  nativeTools?: readonly string[];
  /** Codex tools whose current schema allows an independent per-call effort. */
  effortTools?: readonly string[];
}

/**
 * Build the Director contract prose.
 * @param toolName - configured model-facing delegation tool name.
 * @param options - live capabilities that select conditional blocks.
 */
export function renderDirectorPolicy(toolName: string, options: DirectorPolicyOptions = {}): string {
  const native = options.nativeTools ?? [];
  const lines = [
    'Director Mode contract:',
    '- Plan, delegate and integrate results. Never do the work yourself or claim personal inspection. File, shell, search, skill, workflow, subagent and subagent_fork are unavailable.',
    '- Honor explicit tool or model requests. Report an unavailable required route without silently switching.',
    '- Give each write scope one owner. Run independent tasks together within available capacity. Serialize overlapping edits and have a separate worker verify integrated changes against the acceptance criteria.',
    native.length === 0
      ? `- Start every subagent through ${toolName} with a character card.`
      : `- Default to ${toolName} with a character card for specialist roles, fixed prompts, presets and ongoing collaboration.`,
  ];
  if (native.length > 0) {
    const routes = native.map((name) => `${name} (${name.startsWith('subagent_codex') ? 'Codex' : 'Claude Code'})`);
    lines.push(
      `- Available one-shot tools include ${routes.join(', ')}. Call the exact tool directly for a bounded task such as an independent review. Supply description, a self-contained prompt and optionally a unique name. The host selects the model. Card bindings, role and run_in_background do not apply.`,
      '- A one-shot call returns a name immediately. Collect its completion notice. Never send_message or close_subagent to it. For another pass, start a fresh call with the relevant findings and a new name. Check for partial edits before retrying.',
    );
    const selectable = native.filter(name => name.startsWith('subagent_codex') && options.effortTools?.includes(name));
    if (selectable.length) {
      lines.push(`- For ${selectable.join(', ')}, honor a requested reasoning_effort from that tool's allowed values. Report an unsupported level instead of silently changing it. Omit the field to use the Codex default.`);
    }
  }
  lines.push(
    `- For ${toolName}, search with subagent_card_search (includeClosed: true) and check subagent_card_get. Reuse a match. A closed card returns to active after one successful delegation to its id. Repair stale guidance with subagent_card_update and respect user locks. Use subagent_card_create only when no card fits. Always pass a real card id as role.`,
    `- Delegate in the background by default with ${toolName}. Omit run_in_background unless you need the result immediately. A continuable call returns a durable child id. Use send_message to steer or resume that child. If the transport cannot keep a conversation or background execution is disabled, the call waits and returns the result in its own response.`,
    '- A background call reports back as a completion notice. Never poll for it. Continue independent work while workers run.',
    native.length
      ? '- When only waiting remains and one-shot work is pending, end the turn without a final report. A completion notice starts the next turn. Use wait_agent when waiting for messages from continuable teammates.'
      : '- Yield with wait_agent while required results are outstanding.',
    "- Do not take over a failed subagent's task. Retry with a clearer prompt within the requested route, reassign where authorized, or report the blocker and evidence.",
  );
  if (options.team) {
    lines.push(
      '- Agent Teams is available. Track work, write scopes and acceptance criteria on the shared task board. Verify evidence before closing tasks. Board changes do not wake wait_agent. Use send_message when a teammate must act.',
      options.teamMember
        ? '- As a team member, claim eligible tasks and ask the lead to reassign work. Update only tasks you own.'
        : '- As team lead, assign work only to yourself or a continuable teammate.' +
          (native.length ? ' Keep one-shot tasks assigned to the lead and record the external worker name with the task.' : ''),
    );
  } else {
    lines.push('- Agent Teams is off in this session. Coordinate through delegation results and completion notices.');
  }
  if (options.timeline === true) lines.push(renderTimelineDirective());
  lines.push(
    '- Every delegation prompt must be self-contained. Include the goal, context, constraints, write scope, expected evidence and acceptance criteria. Children do not see this conversation.',
    '- Collect all required results before answering. Integrate the evidence and state remaining gaps.',
  );
  return lines.join('\n');
}

/** Per-agent capability probes used while assembling the contract section. */
export interface DirectorPolicyProbes {
  /** Timeline enablement; defaults to the live tool-catalog probe. */
  timeline?: (agent: Agent | undefined) => boolean;
  /** Agent Teams enablement; defaults to off so the contract never claims an absent board. */
  team?: (agent: Agent | undefined) => boolean;
  /** Configured candidates, filtered against the live catalog on each assembly. */
  nativeTools?: readonly string[];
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
            const native = nativeDelegations(agent, toolName, probes.nativeTools);
            return renderDirectorPolicy(toolName, {
              timeline: timeline(agent) === true,
              team: team(agent) === true,
              teamMember: audienceOf(agent?.session?.header) !== 'root',
              nativeTools: [...native.keys()],
              effortTools: [...native].filter(([, tool]) => {
                const fields = tool.parameters.properties;
                return typeof fields === 'object' && fields !== null && Object.hasOwn(fields, 'reasoning_effort')
                  && !Object.hasOwn(fields, 'provider') && !Object.hasOwn(fields, 'model');
              }).map(([name]) => name),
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
