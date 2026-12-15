/**
 * Plugin Config for Subagent Director (the Cordis composition-entry layer).
 *
 * This mirrors the field semantics of `@deepseek-ai/dsh-tool-subagent` (see
 * its `lib/types/index.d.ts`) so the two delegation tools stay behaviourally
 * consistent in the ecosystem.
 *
 * Two provider namespaces live side by side here and MUST NOT be confused
 * (design section 14, risk R2):
 *   - `subagentProvider`: the subagent TRANSPORT provider name handed to
 *     `ctx.subagents.startActivation({ provider, ... })` (e.g. `spawn`, `fork`, `acp`).
 *   - `agentOptions.provider` / `defaultProvider` (settings): the LLM route
 *     provider that actually serves model requests (e.g. `deepseek-official`,
 *     a pi-ai route). They are unrelated name spaces.
 */
import z from '@deepseek-ai/schemastery';

import { DEFAULT_DIRECTOR_NATIVE_TOOLS, NATIVE_TOOL_NAME } from './director-native.js';
import { SettingsFields } from './settings.js';

/**
 * Cordis-layer plugin configuration (composition fields).
 *
 * All fields are optional so an empty composition entry degrades to the DSH
 * default behaviour (inherit the parent agent's model; one-shot foreground).
 */
export interface DirectorConfig {
  /**
   * The subagent TRANSPORT provider to start runs on. This is the `provider`
   * field of the `ctx.subagents.startActivation(spec)` spec, NOT an LLM route.
   * Default 'spawn'.
   */
  subagentProvider?: string;

  /**
   * Model-facing tool name for THIS plugin's delegation tool, default
   * 'subagent_role'. Each loaded instance must use a distinct name.
   *
   * Not the same tool as DSH's built-in `subagent` / `subagent_fork`: those are
   * registered by the base bundle and coexist with this one in the same request
   * tool catalog. Only calls that go through this name apply character-card
   * semantics (fixed prompt, persona, model binding, and optional Agent Preset);
   * a model that picks the built-in `subagent` instead gets none of them (the
   * official dsh-tool-subagent owns model selection for the built-in tools
   * through its `modelSelectionSettings`).
   */
  toolName?: string;

  /** Expose `run_in_background` (default true). Disabled instances omit the argument. */
  enableRunInBackground?: boolean;

  /**
   * Background execution policy (default 'one-shot'). On the 0.2.x
   * startActivation seam both policies start a managed activation; the policy
   * only sets the default of the tool's `run_in_background` argument.
   * 'one-shot' defaults calls to foreground (delivery 'caller', the tool awaits
   * the result); a background call (delivery 'parent') returns the durable
   * child id and the runtime notifies the parent. 'continuable' defaults calls
   * to background and requires the transport provider's continuable capability
   * (validated at mount), so the child is a local session the parent can later
   * steer with send_message (FR-5.3).
   */
  backgroundMode?: 'one-shot' | 'continuable';

  /**
   * Maximum child delegation depth (default 3). A numeric cap requires the
   * provider's `depthLimit` capability. 'provider-managed' sends no cap.
   */
  maxDepth?: number | 'provider-managed';

  /**
   * Transport provider used by Director Mode (default 'spawn'). It must support
   * independent Agent Preset composition so worker cards can run on a work
   * preset; fork inherits the parent composition and cannot.
   */
  directorProvider?: string;

  /** Worker Agent Preset for cards that bind none (default 'standard'). */
  directorWorkerPreset?: string;

  /** Enable Agent Teams by default for new Director root sessions (default true). */
  directorTeamDefault?: boolean;

  /** Exact Host tool names for one-shot delegation by the root Director. An empty list keeps card-only routing. */
  directorNativeTools?: string[];

  /**
   * Prompt section layering (default 'layered'). 'layered' scopes the card pool
   * to audiences that can consume it, splits the pool rules from its status
   * rows, and keeps one child's card fact for the whole child session.
   * 'legacy' restores the unlayered pool and the foreground release behaviour.
   */
  promptLayering?: 'layered' | 'legacy';

  /**
   * Who may see the card pool index (default 'main-and-director'). Ordinary
   * children get no pool because their role prompt is self-contained and the
   * parent owns routing. 'all-delegators' opts every delegating session in.
   */
  cardPoolAudience?: 'main-and-director' | 'all-delegators';

  /**
   * Detail level of the card pool index (default 'compact'). Compact keeps a
   * routing index for audiences with the card detail tool; full keeps the
   * longer routing text for audiences without card management tools.
   */
  cardPoolDetail?: 'compact' | 'full';
}

/** The composition-layer field map (restart-managed; not part of the settings form). */
const CompositionFields = {
  subagentProvider: z.string().default('spawn'),
  toolName: z.string().default('subagent_role'),
  enableRunInBackground: z.boolean().default(true),
  backgroundMode: z.union(['one-shot', 'continuable']).default('one-shot'),
  maxDepth: z
    .union([z.natural().max(Number.MAX_SAFE_INTEGER), z.const('provider-managed')]),
  directorProvider: z.string().default('spawn'),
  directorWorkerPreset: z.string().default('standard'),
  directorTeamDefault: z.boolean().default(true),
  directorNativeTools: z.array(z.string().required().pattern(NATIVE_TOOL_NAME).max(64))
    .max(16).default([...DEFAULT_DIRECTOR_NATIVE_TOOLS]),
  promptLayering: z.union(['layered', 'legacy']).default('layered'),
  cardPoolAudience: z.union(['main-and-director', 'all-delegators']).default('main-and-director'),
  cardPoolDetail: z.union(['compact', 'full']).default('compact'),
};

/**
 * Schemastery schema for the plugin Config — the authoritative schema on DSH
 * 0.1.7. It carries both the composition fields (plain, restart-managed) and the
 * settings fields (volatile, live-editable); only the volatile settings fields
 * surface in the Host settings form (`volatileForm`), so the settings UI is
 * unchanged. The entry id `subagent-director` is the ns `describe()`/`mutate()`
 * address.
 */
export const Config = z.object({
  ...CompositionFields,
  ...SettingsFields,
});
