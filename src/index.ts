/**
 * Subagent Director — host plugin composition entry (design section 3).
 *
 * Wires the settings section, the role-guidance section, and the subagent_role
 * delegation tool. Reads user settings live; a deployment without a settings
 * provider degrades to an empty resolved section (zero intrusion).
 *
 * Dependency posture: tools/subagents/llm/settings are required through inject
 * (both web and headless bundles mount the settings service); systemPrompt
 * remains optional and is acquired lazily so its absence does not block the
 * rest. Director Mode registers through the optional `agentPresets` service:
 * a host without agent presets keeps the delegation tool and card library but
 * has no Director preset. The webServer-dependent HTTP bridge lives in the
 * separate \`subagent-director-bridge\` entry (src/bridge-entry.ts).
 *
 * Background modes (0.2.x startActivation seam): 'one-shot' defaults calls to
 * foreground (delivery 'caller'); 'continuable' defaults them to background
 * (delivery 'parent') and requires the transport provider's continuable
 * capability, which is validated at mount time (mirrors dsh-tool-subagent).
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { DomainFacility } from '@deepseek-ai/dsh-storage-domain';
import { assertSubagentMaxDepth } from '@deepseek-ai/dsh-subagent';
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent';
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline';

import { createDelegationTool } from './delegation-tool.js';
import { CLOSE_SUBAGENT_TOOL_NAME, createCloseSubagentTool } from './close-tool.js';
import { noteAgentDisposed, noteSubagentEnd, noteSubagentStart, clearResidentHandles } from './resident-handles.js';
import { applyCardPromptSection } from './card-prompt.js';
import { CARD_SERVICE_NAME, CardService } from './card-store.js';
import { applyGuidance } from './guidance.js';
import {
  CARD_RECEIPT_VERSION,
  registerCardReceiptProjection,
  renderCardReceipt,
  writeCardReceipt,
} from './card-receipt.js';
import { DIRECTOR_PRESET_ID, isDirectorAgent } from './director.js';
import { registerDirectorPreset } from './director-preset.js';
import { applyDirectorPolicy, restrictDirectorWorkTools } from './director-policy.js';
import { applyDirectorToolGuard, directorAllowedNames } from './director-guard.js';
import { DEFAULT_DIRECTOR_NATIVE_TOOLS, isDelegationDefinition } from './director-native.js';
import { isTeamEnabled, shouldEnableDirectorTeam } from './director-team.js';
import { CARD_CREATE_TOOL_NAME, createCardCreateTool } from './card-tool.js';
import { CARD_UPDATE_TOOL_NAME, createCardUpdateTool } from './card-update-tool.js';
import {
  CARD_GET_TOOL_NAME,
  CARD_SEARCH_TOOL_NAME,
  createCardGetTool,
  createCardSearchTool,
} from './card-search-tool.js';
import { readDirectorSettings, installDirectorSettingsPage, createSettingsWarner, type DirectorSettingsHandles } from './settings.js';

export { Config } from './config.js';
export type { DirectorConfig } from './config.js';
export {
  assertDelegationCapabilities,
  buildSubagentRequest,
  createDelegationParameters,
  createDelegationOutputSchema,
  createDelegationTool,
  DELEGATION_TOOL_PREFIX,
  resolveDelegationMode,
  renderDelegationResult,
  type DelegationToolArgs,
  type DelegationResult,
  type DelegationRoute,
  type DelegationModeDecision,
  type SubagentRequestParts,
} from './delegation-tool.js';
export {
  applyGuidance,
  renderRolesGuidance,
  renderCardIndex,
  renderCardsPolicy,
  resolveCardPoolPlan,
  CARDS_POLICY_SECTION_NAME,
  CARDS_POLICY_SECTION_ORDER,
  CARD_INDEX_SECTION_ORDER,
  COMPACT_AVOID_LIMIT,
  COMPACT_CARDS_MAX_CHARS,
  COMPACT_USE_LIMIT,
  FULL_AVOID_LIMIT,
  FULL_CARDS_MAX_CHARS,
  FULL_USE_LIMIT,
  GUIDANCE_CARD_TEXT_LIMIT,
  GUIDANCE_GET_TOOL,
  GUIDANCE_MAX_CARDS,
  GUIDANCE_MAX_CHARS,
  GUIDANCE_SECTION_ORDER,
  GUIDANCE_SECTION_NAME,
  type CardIndexOptions,
  type CardPoolAudience,
  type CardPoolDetail,
  type CardPoolPlan,
  type GuidanceApplyOptions,
  type PromptLayering,
} from './guidance.js';
export {
  CARD_TOOL_PREFIX,
  PROGRAM_ENTRY_TOOL,
  readAudienceFacts,
  type AudienceFacts,
  type AudienceOptions,
  type SessionAudience,
} from './prompt-audience.js';
export {
  CARD_RECEIPT_PROJECTION_KEY,
  CARD_RECEIPT_RECORD_TYPE,
  CARD_RECEIPT_VERSION,
  CardReceiptSchema,
  registerCardReceiptProjection,
  renderCardReceipt,
  writeCardReceipt,
  type CardReceipt,
  type CardReceiptReader,
  type CardReceiptWriteResult,
} from './card-receipt.js';
export { DIRECTOR_CARD_ID, DIRECTOR_PRESET_ID, isDirectorAgent } from './director.js';
export { BUILTIN_DIRECTOR_CARD } from './director-card.js';
export {
  DIRECTOR_PRESET,
  registerDirectorPreset,
  type DirectorPresetDefinition,
  type DirectorPresetEntry,
} from './director-preset.js';
export {
  applyDirectorPolicy,
  type DirectorPolicyOptions,
  type DirectorPolicyProbes,
  DIRECTOR_POLICY_ORDER,
  DIRECTOR_POLICY_SECTION,
  renderDirectorPolicy,
  restrictDirectorWorkTools,
} from './director-policy.js';
export {
  TIMELINE_PLANNING_TOOLS,
  TIMELINE_PROBE_TOOL,
  hasTimelinePlanning,
  renderTimelineDirective,
} from './timeline.js';
export { CARD_CREATE_TOOL_NAME, createCardCreateTool, type CardCreateArgs } from './card-tool.js';
export {
  CARD_UPDATE_FIELDS,
  CARD_UPDATE_TOOL_NAME,
  applyCardUpdate,
  changedUpdateFields,
  createCardUpdateTool,
  normalizeUpdateTags,
  type CardUpdateArgs,
  type CardUpdateField,
} from './card-update-tool.js';
export {
  CARD_GET_TOOL_NAME,
  CARD_SEARCH_DEFAULT_LIMIT,
  CARD_SEARCH_MAX_LIMIT,
  CARD_SEARCH_PREVIEW_LIMIT,
  CARD_SEARCH_TOOL_NAME,
  createCardGetTool,
  createCardSearchTool,
} from './card-search-tool.js';
export {
  CARD_CLOSED_IDLE_DAYS,
  CARD_CLOSED_LOW_USE_IDLE_DAYS,
  CARD_CLOSED_LOW_USE_MAX,
  CARD_SCORE_IDLE_HALF_LIFE_DAYS,
  CARD_SCORE_USE_FACTOR,
  MS_PER_DAY,
  cardIdleDays,
  cardScore,
  cardUsageState,
  isCardExempt,
  normalizeUses,
  rankCard,
  rankCards,
  type CardUsageCounters,
  type CardUsageState,
  type CardWeightFacts,
  type RankCardsOptions,
  type RankedCard,
} from './card-weight.js';
export { CLOSE_SUBAGENT_TOOL_NAME, createCloseSubagentTool } from './close-tool.js';
export {
  SUBAGENT_DIRECTOR_SETTINGS_NAMESPACE,
  SettingsSchema,
  validateDirectorSettings,
  installDirectorSettingsPage,
  readDirectorSettings,
  settingsWarnings,
  danglingDefaultRoleWarning,
  createSettingsWarner,
  type RoleTemplate,
  type SubagentDirectorSettings,
} from './settings.js';

export {
  CardService,
  CARD_DOMAIN_NAME,
  CARD_DOMAIN_VERSION,
  CARD_SERVICE_NAME,
  CardBindingSchema,
  CardUsageRecordSchema,
  cardDomainSpec,
  type CardLogger,
  type CardServiceLike,
  type CardServiceOptions,
  type CardUsageRecord,
  type ResolvedCard,
} from './card-store.js';
export {
  CardModelSchema,
  CharacterCardInputSchema,
  CharacterCardSchema,
  buildCardBundle,
  cardToRoleTemplate,
  emptyImportResult,
  legacyRoleToCard,
  parseCardDraft,
  parseCardImportPayload,
  parseImportedCard,
  type CardDraft,
  type CardDraftInput,
  type CardImportPayload,
  type LegacyRole,
  type StoredCard,
} from './card-model.js';
export {
  CARD_ACCENTS,
  CARD_BUNDLE_KIND,
  CARD_GLYPHS,
  CARD_FORMAT_VERSION,
  CARD_ID_PATTERN,
  CARD_KIND,
  CARD_LIMITS,
  cardAccentOf,
  cardIdFromName,
  cardInitial,
  formatTagInput,
  hasCardPrompt,
  isCardEnabled,
  isCardId,
  parseTagInput,
  renderCardPrompt,
  type CardAccent,
  type CardImportIssue,
  type CardImportResult,
  type CardImportStrategy,
  type CardLibrarySnapshot,
  type CardMigrationResult,
  type CardModelBinding,
  type CardPromptBinding,
  type CardStorageStatus,
  type CardUsageSnapshot,
  type CharacterCard,
  type CharacterCardBundle,
  type CharacterCardDraft,
} from './card-types.js';
export {
  applyCardPromptSection,
  CARD_PROMPT_SECTION_NAME,
  CARD_PROMPT_SECTION_ORDER,
  lastCommittedCardText,
  type CardPromptInput,
  type CardPromptMessageLike,
  type CardPromptResolution,
  type CardPromptSessionLike,
} from './card-prompt.js';

export const name = 'subagent-director';

export const inject = ['tools', 'subagents', 'llm', 'settings'];

export async function apply(ctx: Context, config: import('./config.js').DirectorConfig & DirectorSettingsHandles): Promise<void> {
  const backgroundMode = config.backgroundMode ?? 'one-shot';
  const toolName = config.toolName ?? 'subagent_role';
  const providerName = config.subagentProvider ?? 'spawn';
  const promptLayering = config.promptLayering ?? 'layered';
  const layered = promptLayering === 'layered';
  const cardPoolAudience = config.cardPoolAudience ?? 'main-and-director';
  const cardPoolDetail = config.cardPoolDetail ?? 'compact';

  // NOTE: the /subagent-director settings bridge route is installed by the
  // separate `subagent-director-bridge` plugin entry (src/bridge-entry.ts),
  // which injects webServer — tree-external plugins cannot see that service
  // through ctx.get(). The main entry must not touch webServer, or headless
  // profiles would lose the delegation tool.

  // ---- settings (0.1.7: plugin Config schema, volatile = live) ------------
  // 设置声明为插件 Config schema（src/config.ts 的 SettingsFields），读取用
  // `config.<field>.get()`；写入经 configEditor 就地更新引用，插件无需重启即
  // 生效（设置面板改动即时生效）。页面策略 auto:false = 使用插件自建 UI。
  installDirectorSettingsPage(ctx);
  // Single settings-read chokepoint for every consumer (guidance / resolver /
  // Director plane). Read-time warnings — currently a dangling defaultRole the
  // 0.1.7 write path admits — are logged here, deduped by warning-set signature
  // (persistent misconfiguration warns once, not on every read).
  const warnSettings = createSettingsWarner((message) => ctx.logger.warn('[' + name + '] ' + message));
  const getRawSettings = () => {
    const warnings: string[] = [];
    const settings = readDirectorSettings(config, warnings);
    warnSettings(warnings);
    return settings;
  };

  // ---- character cards ---------------------------------------------------
  // Cards are persisted by their own storage domain; the raw settings getter
  // remains the migration source for the legacy `roles` field.
  const cards = new CardService({ ctx, getSettings: getRawSettings, logger: ctx.logger });
  ctx.provide(CARD_SERVICE_NAME, cards);
  ctx.effect(
    () => () => cards.dispose(),
    'subagent-director: card service',
  );
  // SAFETY: storageDomain is an optional host service absent from the Context type when the package is not linked.
  const storageDomain = (ctx as unknown as { get(name: string): DomainFacility | undefined }).get('storageDomain');
  if (storageDomain !== undefined) {
    cards.attachStorage(storageDomain);
  } else {
    cards.markUnavailable('the storage-domain service is not mounted in this deployment');
    ctx.inject(['storageDomain'], (child) => {
      // SAFETY: the injected child context resolves the same optional storageDomain service at runtime.
      const facility = (child as unknown as { get(name: string): DomainFacility | undefined }).get('storageDomain');
      if (facility !== undefined) cards.attachStorage(facility);
    });
  }
  // The active child prompt is keyed by the child session id reserved before
  // startActivation, so it applies to exactly that child and survives edits.
  const cardReceipts = registerCardReceiptProjection(ctx, (message) => ctx.logger.warn('[' + name + '] ' + message));
  await cardReceipts.ready;
  applyCardPromptSection(ctx, {
    boundText: (sessionId) => cards.bindingText(sessionId),
    ...(layered
      ? {
          receiptText: (session: { id: string }) => {
            const receipt = cardReceipts.receiptOf(session as never);
            return receipt === undefined ? '' : renderCardReceipt(receipt);
          },
        }
      : {}),
    committedFallback: layered,
  });
  if (layered) {
    // The child's own log carries the card fact, so a disposed, pruned, or
    // restarted binding still resolves the same prompt text.
    ctx.on('agent/created', ({ agent }) => {
      try {
        const session = agent.session;
        const binding = cards.binding(String(session.id));
        if (binding === undefined) return;
        const existing = cardReceipts.receiptOf(session);
        if (existing !== undefined) {
          if (existing.cardId === binding.cardId && existing.boundAt === binding.createdAt) return;
          if (existing.boundAt > binding.createdAt) return;
        }
        const written = writeCardReceipt(session, {
          version: CARD_RECEIPT_VERSION,
          cardId: binding.cardId,
          cardName: binding.cardName,
          ...(binding.systemPrompt !== undefined ? { systemPrompt: binding.systemPrompt } : {}),
          ...(binding.persona !== undefined ? { persona: binding.persona } : {}),
          ...(binding.parentSessionId !== undefined ? { parentSessionId: binding.parentSessionId } : {}),
          boundAt: binding.createdAt,
        });
        if (!written.ok) {
          ctx.logger.warn(
            '[' + name + '] could not record the card receipt for session ' +
              String(session.id) + ': ' + (written.reason ?? 'unknown reason'),
          );
        }
      } catch (error) {
        ctx.logger.warn(
          '[' + name + '] could not record the card receipt: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    });
  }
  const getSettings = (agent?: Agent) => {
    const director = isDirectorAgent(ctx, agent);
    return cards.settingsWithCards(getRawSettings(), {
      includeBuiltIn: director,
      includeLegacyRoles: !director,
    });
  };

  // ---- role guidance ----------------------------------------------------
  // A tool/audience mismatch is a composition defect; warn once per signature.
  const auditedAudience = new Set<string>();
  const warnAudienceOnce = (message: string): void => {
    if (auditedAudience.has(message)) return;
    auditedAudience.add(message);
    ctx.logger.warn('[' + name + '] ' + message);
  };
  applyGuidance(ctx, getSettings, toolName, cards, (agent) => isDirectorAgent(ctx, agent), {
    layering: promptLayering,
    audience: cardPoolAudience,
    detail: cardPoolDetail,
    audit: warnAudienceOnce,
  });

  // ---- Director Mode ----------------------------------------------------
  // The preset composition selects the persona and tool surface; these host
  // contributions are gated by the live agent's preset id. The execution guard
  // evaluates that preset on every call, so preset switches apply immediately.
  registerDirectorPreset(ctx);
  applyDirectorPolicy(ctx, (agent) => isDirectorAgent(ctx, agent), toolName, {
    team: (agent) => isTeamEnabled(ctx, agent),
    nativeTools: config.directorNativeTools,
  });
  applyDirectorToolGuard(ctx, (agent) => isDirectorAgent(ctx, agent), toolName, config.directorNativeTools);
  const cardToolNames = [
    CARD_CREATE_TOOL_NAME,
    CARD_SEARCH_TOOL_NAME,
    CARD_GET_TOOL_NAME,
    CARD_UPDATE_TOOL_NAME,
  ];
  const cardTools = new AgentToolRegistry();
  ctx.effect(
    () =>
      cardTools.register(
        createCardCreateTool({
          cards,
          toolName,
          workerPreset: config.directorWorkerPreset ?? 'standard',
        }),
      ),
    'subagent-director: card create tool',
  );
  ctx.effect(
    () => cardTools.register(createCardSearchTool({ cards })),
    'subagent-director: card search tool',
  );
  ctx.effect(
    () => cardTools.register(createCardGetTool({ cards })),
    'subagent-director: card get tool',
  );
  ctx.effect(
    () => cardTools.register(createCardUpdateTool({ cards })),
    'subagent-director: card update tool',
  );
  ctx.effect(() => ctx.tools.include(cardTools), 'subagent-director: card tool registry');

  // ---- close_subagent tool ----------------------------------------------
  // Registers at mount time like the control tools. It releases only the
  // activation receipts this plugin retains for its own continuable children;
  // a target started elsewhere or before a host restart is rejected.
  ctx.effect(
    () => ctx.tools.register(createCloseSubagentTool({ ctx, cards, retainBinding: layered })),
    'subagent-director: close_subagent tool',
  );

  // A disposed child may have ended naturally or been released by its parent
  // instead of close_subagent; retain an ended marker so closing it again is
  // idempotent. Layered mode keeps the card fact itself for the child session
  // lifetime; only the legacy path still drops an ephemeral binding here.
  ctx.on('agent/disposed', ({ agent }) => {
    noteAgentDisposed(agent);
    // Layered mode keeps the child's card fact for the session lifetime; only
    // the legacy path still drops an ephemeral binding on disposal.
    if (!layered) void cards.endBinding(String(agent.id), { onlyEphemeral: true }).catch(() => {});
  }, { global: true });
  // Host lifecycle edges carry the unique residency epoch id; a cold resume
  // supersedes the predecessor receipt for that durable child id.
  ctx.on('subagent/start', (info) => {
    const agents = ctx.get('agents') as { get?(id: string): Agent | undefined } | undefined;
    noteSubagentStart(info, agents?.get?.(String(info.id)));
  }, { global: true });
  ctx.on('subagent/end', (info) => {
    noteSubagentEnd(info);
  }, { global: true });
  ctx.effect(() => () => clearResidentHandles(), 'subagent-director: resident receipts');

  // ---- delegation tool registration ------------------------------------
  if (typeof config.maxDepth === 'number') assertSubagentMaxDepth(config.maxDepth);
  let disposeTool: (() => void) | undefined;
  let activeProvider: SubagentProvider | undefined;
  const shadows = new Map<string, () => void>();
  const restrictions = new Map<string, () => void>();
  let refreshDirectorShadows: () => void = () => {};
  let refreshDirectorRestrictions: () => void = () => {};
  let refreshingRestrictions = false;
  let restrictionRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let directorLifecycleDisposed = false;

  const mount = (provider: SubagentProvider) => {
    if (typeof config.maxDepth === 'number' && !provider.capabilities.depthLimit) {
      throw new Error('subagent-director: provider "' + provider.name + '" cannot enforce maxDepth (no depthLimit capability) — set maxDepth: \'provider-managed\'');
    }
    if (backgroundMode === 'continuable' && provider.continuable !== true) {
      throw new Error('subagent-director: provider "' + provider.name + '" does not support backgroundMode: continuable — switch the subagent provider or use backgroundMode: "one-shot"');
    }
    ctx.logger.info(
      '[' + name + '] registering ' + toolName + ' on subagent transport ' + '"' + providerName + '"' + ' with backgroundMode ' + '"' + backgroundMode + '"',
    );
    activeProvider = provider;
    refreshDirectorShadows();
    disposeTool = ctx.tools.register(
      createDelegationTool({
        ctx,
        config,
        provider,
        getSettings,
        cards,
        directorGuard: (agent) => isDirectorAgent(ctx, agent),
        defaultWorkerPreset: config.directorWorkerPreset ?? 'standard',
        directorProvider: config.directorProvider ?? 'spawn',
      }),
    );
    refreshDirectorRestrictions();
  };

  ctx.on('subagent/provider-added', (provider: SubagentProvider) => {
    if (provider.name === providerName && disposeTool === undefined) mount(provider);
  });
  ctx.on('subagent/provider-removed', (name2: string) => {
    if (name2 !== providerName || disposeTool === undefined) return;
    disposeTool();
    disposeTool = undefined;
    activeProvider = undefined;
    for (const id of [...shadows.keys()]) disposeShadow(id);
  });

  const present = ctx.subagents.getProvider(providerName);
  if (present !== undefined) mount(present);
  else ctx.logger.info('[' + name + '] subagent provider ' + '"' + providerName + '" not registered yet; the "' + toolName + '" tool will register when it appears');

  // ---- Director lifecycle ------------------------------------------------
  // A blank session switches presets through agentPresets.select() without a
  // new agent/created event. Restrictions and the card-required shadow tool are
  // therefore keyed by agent and synchronized on both creation and selection.
  const ensureDirectorTeam = async (agent: Agent): Promise<void> => {
    if (!shouldEnableDirectorTeam(agent, config.directorTeamDefault !== false)) return;
    const teams = ctx.get('agentTeams') as { setEnabled(agent: Agent, enabled: boolean): Promise<void> } | undefined;
    if (teams === undefined) return;
    try {
      await teams.setEnabled(agent, true);
    } catch (error) {
      ctx.logger.warn(
        '[' + name + '] could not enable Agent Teams for the Director session: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  };
  const disposeShadow = (id: string): void => {
    const dispose = shadows.get(id);
    shadows.delete(id);
    dispose?.();
  };
  const liftRestriction = (id: string): void => {
    const dispose = restrictions.get(id);
    restrictions.delete(id);
    dispose?.();
  };
  const syncDirectorAgent = (agent: Agent, director: boolean): void => {
    if (directorLifecycleDisposed) return;
    const id = String(agent.id);
    if (!director) {
      cardTools.set(agent, []);
      disposeShadow(id);
      liftRestriction(id);
      return;
    }
    cardTools.set(agent, cardToolNames);
    if (!restrictions.has(id)) {
      try {
        const dispose = restrictDirectorWorkTools(agent, toolName, config.directorNativeTools);
        if (dispose !== undefined) restrictions.set(id, dispose);
        else {
          ctx.logger.warn(
            '[' +
              name +
              '] no orchestration tool is visible yet for a Director session; the tool catalog will be narrowed on the next tools/change',
          );
        }
      } catch (error) {
        ctx.logger.warn(
          '[' + name + '] could not restrict work tools for the Director session: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
    if (!shadows.has(id) && activeProvider !== undefined) {
      try {
        const dispose = agent.ctx.tools.register(
          createDelegationTool({
            // Execution needs the host entry's injected services; registration
            // through agent.ctx still makes the tool agent-scoped.
            ctx,
            config,
            provider: activeProvider,
            getSettings,
            cards,
            requireRole: true,
            forceContinuable: true,
            includeBuiltInCards: true,
            defaultWorkerPreset: config.directorWorkerPreset ?? 'standard',
            directorProvider: config.directorProvider ?? 'spawn',
            directorGuard: () => true,
          }),
        );
        shadows.set(id, dispose);
      } catch (error) {
        ctx.logger.warn(
          '[' + name + '] could not mount the card-required delegation tool for a Director session: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
    }
  };

  refreshDirectorShadows = (): void => {
    const agents = ctx.get('agents') as { list?: () => Agent[] } | undefined;
    if (agents?.list === undefined) return;
    for (const live of agents.list()) {
      if (isDirectorAgent(ctx, live)) syncDirectorAgent(live, true);
    }
  };

  /**
   * Whether one captured agent is still the live Director session.
   * @param agent - agent captured before an awaited step.
   * @returns false once the preset changed or the registered agent identity
   * differs; a host without an agents lookup only answers the preset question.
   */
  const isStillDirector = (agent: Agent): boolean => {
    const agents = ctx.get('agents') as { get?(id: string): Agent | undefined } | undefined;
    if (agents?.get !== undefined && agents.get(String(agent.id)) !== agent) return false;
    return isDirectorAgent(ctx, agent);
  };
  const nativeNames = new Set(config.directorNativeTools ?? DEFAULT_DIRECTOR_NATIVE_TOOLS);
  const trackedNames = new Set(directorAllowedNames(toolName, nativeNames));
  const hostCatalog = () => {
    const entries = new Map<string, unknown>();
    try {
      for (const tool of ctx.tools.getAll()) {
        if (!trackedNames.has(tool.name)) continue;
        const native = nativeNames.has(tool.name) && isDelegationDefinition(tool);
        entries.set(tool.name, native ? tool : true);
      }
    } catch {
      return undefined;
    }
    return entries;
  };
  refreshDirectorRestrictions = (): void => {
    if (directorLifecycleDisposed || refreshingRestrictions) return;
    const agents = ctx.get('agents') as { list?: () => Agent[] } | undefined;
    if (agents?.list === undefined) return;
    // Scoped restriction events leave the global catalog intact. Other synchronous
    // listeners can register a Host tool while a Director is being narrowed.
    refreshingRestrictions = true;
    try {
      const directors = agents.list().filter((live) => isDirectorAgent(ctx, live));
      if (!directors.length) return;
      const before = hostCatalog();
      for (const live of directors) {
        liftRestriction(String(live.id));
        syncDirectorAgent(live, true);
      }
      const after = hostCatalog();
      if (after && (!before || before.size !== after.size || [...after].some(([key, value]) => before.get(key) !== value))) {
        scheduleDirectorRefresh();
      }
    } finally {
      refreshingRestrictions = false;
    }
  };
  const scheduleDirectorRefresh = (): void => {
    if (directorLifecycleDisposed || restrictionRefreshTimer !== undefined) return;
    restrictionRefreshTimer = setTimeout(() => {
      restrictionRefreshTimer = undefined;
      refreshDirectorRestrictions();
    }, 0);
  };
  // SAFETY: tools/change is emitted by the host tool registry; the listener signature is declared structurally.
  (ctx as unknown as { on(event: 'tools/change', listener: () => void): () => void }).on(
    'tools/change',
    () => { if (!refreshingRestrictions) scheduleDirectorRefresh(); },
  );
  // The Team tool provider adds per-agent tools without emitting tools/change,
  // so the Director allow-list is also recomputed from the logged mode change.
  // SAFETY: session/event is a host event whose optional type field is checked before use.
  (ctx as unknown as {
    on(
      event: 'session/event',
      listener: (session: unknown, event: { type?: string }) => void,
      options: { global: boolean },
    ): () => void;
  }).on(
    'session/event',
    (_session, event) => {
      if (event?.type === 'team/mode') scheduleDirectorRefresh();
    },
    { global: true },
  );
  refreshDirectorShadows();
  refreshDirectorRestrictions();

  ctx.on('agent/created', async ({ agent }) => {
    const director = isDirectorAgent(ctx, agent);
    if (!director) {
      syncDirectorAgent(agent, false);
      return;
    }
    try {
      // Enable the board first: the allow-list is computed from the tools visible
      // at that moment, and Team tools are added per agent once the mode is on.
      await ensureDirectorTeam(agent);
      if (!isStillDirector(agent)) return;
      syncDirectorAgent(agent, true);
    } catch {
      /* a superseded or disposed agent leaves no Director state to install */
    }
  });
  ctx.on('agent/disposed', ({ agent }) => {
    const id = String(agent.id);
    disposeShadow(id);
    liftRestriction(id);
  });
  ctx.effect(
    () => () => {
      directorLifecycleDisposed = true;
      if (restrictionRefreshTimer !== undefined) {
        clearTimeout(restrictionRefreshTimer);
        restrictionRefreshTimer = undefined;
      }
      for (const id of [...shadows.keys()]) disposeShadow(id);
      for (const id of [...restrictions.keys()]) liftRestriction(id);
    },
    'subagent-director: director lifecycle',
  );

  // SAFETY: agent-preset/selected is emitted by the host preset registry with the documented two string arguments.
  const agentEvents = ctx as unknown as {
    on(
      event: 'agent-preset/selected',
      listener: (sessionId: string, preset: string) => void,
    ): () => void;
  };
  agentEvents.on('agent-preset/selected', (sessionId, preset) => {
    const agents = ctx.get('agents') as { get(id: string): Agent | undefined } | undefined;
    const agent = agents?.get(sessionId);
    if (agent === undefined) return;
    const director = preset === DIRECTOR_PRESET_ID;
    if (!director) {
      syncDirectorAgent(agent, false);
      return;
    }
    // The selection event is emitted inside the session append that records it;
    // Team changes append to the same log and must wait for that publication
    // before the catalog is narrowed, so the first narrowing already sees the
    // task-board tools instead of converging through a later refresh.
    queueMicrotask(() => {
      void (async () => {
        try {
          await ensureDirectorTeam(agent);
          // The preset may have changed or the agent may have been disposed while
          // the board was being enabled; a stale continuation must not re-install
          // Director tooling over the newer selection.
          if (!isStillDirector(agent)) return;
          syncDirectorAgent(agent, true);
        } catch {
          /* a superseded selection is dropped instead of rejecting unhandled */
        }
      })();
    });
  });
}
