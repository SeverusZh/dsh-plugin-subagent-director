/**
 * Audience facts for prompt sections.
 *
 * One assembly carries the card pool only when its session can consume it.
 * The facts combine the Director preset, the Host session header (origin,
 * delegation depth, parent, preset), and the live tool catalog. They never
 * mutate the session or the catalog. An unreadable catalog is treated as no
 * consumption surface, so the pool is never injected into an unknown session;
 * a PTC program-entry catalog is the one deliberate exception because run_code
 * reaches the registry tools behind the program entry.
 */
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Session } from '@deepseek-ai/dsh-session';
import { scopeOf } from '@deepseek-ai/dsh-scope';

/** Prefix shared by the card management tools. */
export const CARD_TOOL_PREFIX = 'subagent_card_';

/** PTC program entry; a catalog that only exposes it hides registry tools. */
export const PROGRAM_ENTRY_TOOL = 'run_code';

/** Coarse audience of one assembly. */
export type SessionAudience = 'root' | 'subagent' | 'side';

/** Minimal per-assembly context read by {@link readAudienceFacts}. */
export interface AudienceContextLike {
  readonly agent?: Agent;
  readonly session?: Session;
}

/** Facts that decide whether a card-facing section belongs to one assembly. */
export interface AudienceFacts {
  /** Whether the live agent runs the Director preset. */
  readonly isDirector: boolean;
  /** Product classification of the session. */
  readonly audience: SessionAudience;
  /** Session id when one is available. */
  readonly sessionId?: string;
  /** Whether the assembly has a card management tool or the delegation tool. */
  readonly hasCardConsumer: boolean;
  /** Whether a `subagent_card_*` tool is visible. */
  readonly hasCardManagementTool: boolean;
  /** Whether the configured delegation tool is visible. */
  readonly hasDelegationTool: boolean;
  /** False when the live tool catalog could not be read. */
  readonly catalogReadable: boolean;
}

/** Inputs for {@link readAudienceFacts}. */
export interface AudienceOptions {
  /** Director classification, usually the plugin's preset check. */
  readonly isDirector?: (agent?: Agent) => boolean;
  /** Configured model-facing delegation tool name. */
  readonly delegationTool: string;
  /** Card tool prefix; overridable for tests. */
  readonly cardToolPrefix?: string;
  /** Tool catalog probe, usually the live registry scan. */
  readonly probeTools?: (agent?: Agent) => readonly string[] | undefined;
}

interface SessionHeaderLike {
  readonly origin?: 'subagent' | 'side';
  readonly delegationDepth?: number;
  readonly parentSession?: unknown;
  readonly agentPreset?: string;
}

function headerOf(context: AudienceContextLike): SessionHeaderLike | undefined {
  const session = context.session ?? context.agent?.session;
  return session?.header as SessionHeaderLike | undefined;
}

/**
 * Classify one session from its header. `origin` is the documented product
 * classification; older logs without it fall back to delegation depth and then
 * to a worker preset with a recorded parent.
 */
function audienceOf(header: SessionHeaderLike | undefined): SessionAudience {
  if (header?.origin === 'subagent') return 'subagent';
  if (header?.origin === 'side') return 'side';
  if ((header?.delegationDepth ?? 0) > 0) return 'subagent';
  const preset = header?.agentPreset;
  if (header?.parentSession !== undefined && (preset === 'standard' || preset === 'ptc')) return 'subagent';
  return 'root';
}

function liveToolNames(agent?: Agent): readonly string[] | undefined {
  if (agent === undefined) return undefined;
  try {
    const tools = agent.ctx.tools as unknown as {
      getAll?(scope?: unknown): readonly { name: string }[];
    };
    if (typeof tools?.getAll !== 'function') return undefined;
    return tools.getAll(scopeOf(agent.ctx)).map((definition) => definition.name);
  } catch {
    return undefined;
  }
}

/**
 * Read the audience facts of one assembly.
 * @param context - assembly context carrying the agent and session.
 * @param options - Director classification, delegation tool name, and probes.
 */
export function readAudienceFacts(
  context: AudienceContextLike | undefined,
  options: AudienceOptions,
): AudienceFacts {
  const agent = context?.agent;
  const header = context === undefined ? undefined : headerOf(context);
  const audience = audienceOf(header);
  const names = (options.probeTools ?? liveToolNames)(agent);
  const isDirector = options.isDirector?.(agent) === true;
  const prefix = options.cardToolPrefix ?? CARD_TOOL_PREFIX;
  const hasCardManagementTool = names?.some((name) => name.startsWith(prefix)) === true;
  const hasDelegationTool = names?.includes(options.delegationTool) === true;
  const catalogReadable = names !== undefined;
  // The PTC program entry hides the registry tools behind run_code, so its
  // catalog cannot prove the absence of a delegation surface. This is not the
  // unreadable case: a missing probe answer always means no surface.
  const hiddenByProgramEntry = names?.includes(PROGRAM_ENTRY_TOOL) === true;
  const hasCardConsumer =
    isDirector ||
    hasCardManagementTool ||
    hasDelegationTool ||
    (catalogReadable && hiddenByProgramEntry && audience !== 'subagent');
  const session = context?.session ?? agent?.session;
  return {
    isDirector,
    audience,
    ...(session === undefined ? {} : { sessionId: String(session.id) }),
    hasCardConsumer,
    hasCardManagementTool,
    hasDelegationTool,
    catalogReadable,
  };
}
