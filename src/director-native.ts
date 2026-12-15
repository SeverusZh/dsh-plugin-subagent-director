import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Fiber, FiberState } from '@deepseek-ai/cordis';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { audienceOf } from './prompt-audience.js';

/** The two bundle defaults and two optional, separately registered Codex instances. */
export const DEFAULT_DIRECTOR_NATIVE_TOOLS = [
  'subagent_codex',
  'subagent_codex_sol',
  'subagent_codex_luna',
  'subagent_claude_code',
] as const;

export const NATIVE_TOOL_NAME = /^subagent_(?:codex|claude_code)(?:_[a-z0-9]+)*$/u;

/** Cordis publishes FiberState as a const enum without a runtime export. */
const ACTIVE = 2 as FiberState.ACTIVE;

interface HostEntry {
  options: { name: string };
  fiber?: Pick<Fiber, 'state' | 'effectiveConfig'>;
}

export function isDelegationDefinition(tool?: ToolDefinition): tool is ToolDefinition {
  return tool?.guidance?.section === 'tool:subagent';
}

/** Tool names are configurable even on spawn and fork. Match both active bundle rows. */
function hostBindings(agent: Agent): Map<string, string> {
  const loader = agent.ctx.get('loader') as { entries(): Iterable<HostEntry> } | undefined;
  const bindings = new Map<string, string>();
  const providers = new Map<string, string>();
  for (const { options, fiber } of loader?.entries() ?? []) {
    if (fiber?.state !== ACTIVE) continue;
    if (options.name === '@deepseek-ai/dsh-tool-subagent') {
      const config = fiber.effectiveConfig as { toolName?: string; provider?: string; maxDepth?: unknown };
      if (config?.toolName && config.provider && config.maxDepth === 'provider-managed') {
        bindings.set(config.toolName, config.provider);
      }
    } else if (options.name === '@deepseek-ai/dsh-subagent-codex' || options.name === '@deepseek-ai/dsh-subagent-claude-code') {
      const family = options.name === '@deepseek-ai/dsh-subagent-codex' ? 'codex' : 'claude-code';
      const config = fiber.effectiveConfig as { providerName?: string };
      providers.set(config?.providerName ?? family, family);
    }
  }
  for (const [name, provider] of bindings) {
    const family = name.startsWith('subagent_codex') ? 'codex' : 'claude-code';
    if (providers.get(provider) !== family) bindings.delete(name);
  }
  return bindings;
}

/** Resolve only Host delegation definitions that the root Director actually inherits. */
export function nativeDelegations(
  agent: Agent | undefined,
  delegationTool: string,
  configured: readonly string[] = DEFAULT_DIRECTOR_NATIVE_TOOLS,
): ReadonlyMap<string, ToolDefinition> {
  const available = new Map<string, ToolDefinition>();
  const header = agent?.session?.header;
  if (!agent || !header || audienceOf(header) !== 'root' || configured.length === 0) return available;
  try {
    const scope = scopeOf(agent.ctx);
    const tools = agent.ctx.tools;
    const subagents = agent.ctx.get('subagents');
    let bindings: Map<string, string> | undefined;
    for (const name of configured) {
      if (name === delegationTool || !NATIVE_TOOL_NAME.test(name)) continue;
      const definition = tools.get(name);
      if (!isDelegationDefinition(definition) || tools.get(name, scope) !== definition) continue;
      bindings ??= hostBindings(agent);
      const provider = bindings.get(name);
      if (!provider) continue;
      const backend = subagents?.getProvider(provider);
      if (backend && !backend.continuable && !backend.inheritsParentContext) available.set(name, definition);
    }
  } catch {
    available.clear();
  }
  return available;
}
