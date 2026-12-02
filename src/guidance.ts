/**
 * Main-agent guidance for character cards.
 *
 * Registers a system-prompt section listing the cards so the main agent knows
 * which role-bound subagents it can delegate to, when each is recommended, and
 * when it is not. Card system prompts and personas stay child-only; this
 * section never exposes them. In Director Mode the code-defined director card
 * is included and the header states the card-first rule.
 *
 * The section is budgeted: only the highest-weight active cards are rendered,
 * per-card guidance is clipped, and the whole section has a hard character
 * cap. Closed-pool cards are omitted by default but stay reachable through the
 * search and detail tools the header names. The section order (117) sits after
 * the deployment persona prefix and before plan/tool policy, so the card list
 * is available early without replacing the harness identity or tool guidance.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Session } from '@deepseek-ai/dsh-session';
import type { CharacterCard } from './card-types.js';
import { isCardEnabled } from './card-types.js';
import { rankCards, type RankedCard } from './card-weight.js';
import { DIRECTOR_CARD_ID } from './director.js';
import { readAudienceFacts, type AudienceFacts } from './prompt-audience.js';
import type { RoleTemplate } from './route-resolver.js';
import { danglingDefaultRoleWarning, type SubagentDirectorSettings } from './settings.js';

/** Prompt order: after the deployment persona prefix, before plan/tool policy. */
export const GUIDANCE_SECTION_ORDER = 117;

/** Prompt order of the constant card-pool rules; the index follows it. */
export const CARDS_POLICY_SECTION_ORDER = GUIDANCE_SECTION_ORDER;

/** Stable section name of the constant card-pool rules. */
export const CARDS_POLICY_SECTION_NAME = 'subagent-director:cards-policy';

/** Prompt order of the card-pool status rows. */
export const CARD_INDEX_SECTION_ORDER = 118;

/** Stable, unique section name (configuration changes only affect new assemblies). */
export const GUIDANCE_SECTION_NAME = 'subagent-director:cards';

/** Most active cards rendered in the prompt; the rest stay behind search. */
export const GUIDANCE_MAX_CARDS = 12;

/** Per-field guidance cap; fuller text stays behind `subagent_card_get`. */
export const GUIDANCE_CARD_TEXT_LIMIT = 720;

/** Hard cap on the whole rendered section, headers and warnings included. */
export const GUIDANCE_MAX_CHARS = 12000;

/** Hard cap on the compact routing index rendered for card-aware audiences. */
export const COMPACT_CARDS_MAX_CHARS = 2600;

/** Hard cap on the full routing index rendered for audiences without card tools. */
export const FULL_CARDS_MAX_CHARS = 6000;

/** Compact per-field caps; the detail tool carries the full text. */
export const COMPACT_USE_LIMIT = 160;
export const COMPACT_AVOID_LIMIT = 96;

/** Full per-field caps; the audience cannot call the card detail tool. */
export const FULL_USE_LIMIT = 480;
export const FULL_AVOID_LIMIT = 480;

/** Detail level of the card pool index. */
export type CardPoolDetail = 'compact' | 'full';

/** Whether ordinary delegating children also receive the card pool. */
export type CardPoolAudience = 'main-and-director' | 'all-delegators';

/** Prompt layering switch: audience-scoped sections or the pre-layering pool. */
export type PromptLayering = 'layered' | 'legacy';

/** Model-facing detail tool named by the truncated-guidance note. */
export const GUIDANCE_GET_TOOL = 'subagent_card_get';

/** The card list face guidance needs (kept structural to avoid a host import cycle). */
export interface GuidanceCardSource {
  list(options?: { includeBuiltIn?: boolean }): CharacterCard[];
  rankedCards?(options?: { includeBuiltIn?: boolean; now?: number | Date }): RankedCard[];
}

/** Director-only rendering switches. */
export interface GuidanceOptions {
  director?: boolean;
  /** Instant used to score cards when the source only exposes `list`. */
  now?: number | Date;
}

export type GuidanceSettingsSource = (agent?: Agent) => SubagentDirectorSettings;

function modelLabel(card: CharacterCard): string {
  const provider = card.model?.provider;
  const model = card.model?.model;
  if (provider !== undefined && provider !== '' && model !== undefined && model !== '') return `model: ${provider}/${model}`;
  if (provider !== undefined && provider !== '') return `provider: ${provider}`;
  return '';
}

function clip(text: string, limit: number): { text: string; truncated: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return { text: trimmed, truncated: false };
  return { text: trimmed.slice(0, limit), truncated: true };
}

function truncationNote(cardId: string, director: boolean): string {
  return director
    ? ` … [truncated; call ${GUIDANCE_GET_TOOL}({ id: "${cardId}" }) for the full text]`
    : ' … [truncated; open the character-card library for the full guidance]';
}

function cardLines(entry: RankedCard, toolName: string, director: boolean): string[] {
  const card = entry.card;
  const tags = (card.tags ?? []).filter((tag) => tag.length > 0);
  const meta = [
    modelLabel(card),
    card.source === 'builtin' ? 'built-in' : '',
    tags.length > 0 ? `tags: ${tags.join(', ')}` : '',
  ].filter((part) => part.length > 0);
  const suffix = meta.length > 0 ? ` (${meta.join('; ')})` : '';
  const lines = [`- ${card.name} [${card.id}]${suffix}:`];
  const use = clip(card.delegationGuidance, GUIDANCE_CARD_TEXT_LIMIT);
  lines.push(`    Use when: ${use.text}${use.truncated ? truncationNote(card.id, director) : ''}`);
  const avoidText = (card.avoidGuidance ?? '').trim();
  if (avoidText.length > 0) {
    const avoid = clip(avoidText, GUIDANCE_CARD_TEXT_LIMIT);
    lines.push(`    Do not use when: ${avoid.text}${avoid.truncated ? truncationNote(card.id, director) : ''}`);
  }
  lines.push(`    Delegate with: ${toolName}({ role: "${card.id}", prompt: "..." })`);
  return lines;
}

interface GuidanceStats {
  total: number;
  listed: number;
  closed: number;
}

function headerLines(director: boolean, stats: GuidanceStats): string[] {
  const lines: string[] = director
    ? [
        'Director Mode card policy — every subagent must be started through one of these character cards. Respect each card\'s recommended and not-recommended conditions. Before creating a card, search the library with subagent_card_search and read a candidate with subagent_card_get; reuse an existing card when it fits, repair a wrong card with subagent_card_update, and call subagent_card_create only when nothing matches. A card the user locked against main-agent edits rejects subagent_card_update. A closed-pool card returns to active after one successful delegation to its id.',
        'Reference cards by their bracketed id, never by display name; when the user names a card by its display name, map it to that id.',
      ]
    : [
        'Subagent Director character cards — delegate one of these role-bound subagents when the task matches its delegation guidance. A card may bind a model route and carry a fixed role prompt for the child.',
        'Reference cards by their bracketed id, never by display name; when the user names a card by its display name, map it to that id.',
      ];
  if (stats.total > 0) {
    lines.push(
      'Card library: ' +
        String(stats.total) +
        ' card(s) total, ' +
        String(stats.listed) +
        ' listed here, ' +
        String(stats.closed) +
        ' in the closed pool.',
    );
  }
  if (director) {
    lines.push(
      'Use subagent_card_search({ query, tags, includeClosed, limit }) to find cards outside this list, and subagent_card_get({ id }) to read one card\'s full guidance and child prompt. Closed-pool cards remain delegatable by explicit id; a successful delegation moves one back to active.',
    );
  } else if (stats.closed > 0) {
    lines.push('Closed-pool cards are not listed here; delegate to one by its id to bring it back to active.');
  }
  return lines;
}

function legacyLines(role: { displayName?: string; description?: string; provider?: string; model?: string }, id: string, toolName: string): string[] {
  const bound =
    role.provider !== undefined && role.provider !== ''
      ? role.model !== undefined && role.model !== ''
        ? ` (model: ${role.provider}/${role.model})`
        : ` (provider: ${role.provider})`
      : '';
  const description = clip(role.description ?? '', GUIDANCE_CARD_TEXT_LIMIT);
  return [
    `- ${role.displayName || id}${bound}:`,
    `    Use when: ${description.text}${description.truncated ? ' … [truncated]' : ''}`,
    `    Delegate with: ${toolName}({ role: "${id}", prompt: "..." })`,
  ];
}

/**
 * Pure projection of cards and legacy roles onto the guidance prose the main
 * agent reads. Returns '' when there is nothing to delegate to, so the
 * assembled section is dropped entirely (no empty prompt section).
 *
 * Cards are scored with the caller's `now`; the top active cards are rendered,
 * closed-pool cards are excluded, and the section is capped at
 * {@link GUIDANCE_MAX_CHARS} characters. Every clip names the detail tool so
 * the model is never left with silently missing guidance.
 */
export function renderRolesGuidance(
  settings: SubagentDirectorSettings,
  toolName: string,
  cards?: GuidanceCardSource,
  options: GuidanceOptions = {},
): string {
  const director = options.director === true;
  const now = options.now ?? Date.now();
  const enabledCards = (cards?.list({ includeBuiltIn: director }) ?? []).filter((card) => isCardEnabled(card));
  const cardIds = new Set(enabledCards.map((card) => card.id));
  const legacy = director
    ? []
    : Object.entries(settings.roles ?? {}).filter(([id, role]) => role !== undefined && !cardIds.has(id));
  const ranked =
    cards === undefined
      ? []
      : cards.rankedCards !== undefined
        ? cards.rankedCards({ includeBuiltIn: director, now })
        : rankCards(enabledCards, { now });
  const enabledRanked = ranked.filter((entry) => isCardEnabled(entry.card));
  if (enabledCards.length === 0 && legacy.length === 0) return '';

  const visible = enabledRanked.filter((entry) => entry.state !== 'closed');
  const selected = visible.slice(0, GUIDANCE_MAX_CARDS);
  const directorEntry = visible.find((entry) => entry.card.id === DIRECTOR_CARD_ID);
  if (directorEntry !== undefined && selected.length > 0) {
    const index = selected.indexOf(directorEntry);
    if (index < 0) selected[selected.length - 1] = directorEntry;
    else if (index > 0) selected.unshift(...selected.splice(index, 1));
  }
  const cardBlocks = selected.map((entry) => cardLines(entry, toolName, director));
  const legacyBlocks = legacy.map(([id, role]) => legacyLines(role ?? {}, id, toolName));
  const closedCount = enabledRanked.filter((entry) => entry.state === 'closed').length;
  const total = enabledRanked.length;
  const warning = danglingDefaultRoleWarning(settings);
  const builtinOnly =
    director && selected.length === 1 && selected[0]?.card.source === 'builtin'
      ? ['', 'Only the built-in Director card exists so far. Search the library before creating a specialist card with subagent_card_create.']
      : [];

  const build = (cardCount: number, legacyCount: number): string => {
    const lines = headerLines(director, { total, listed: cardCount, closed: closedCount });
    for (let i = 0; i < cardCount; i += 1) lines.push(...cardBlocks[i]!);
    const omittedCards = visible.length - cardCount;
    if (omittedCards > 0) {
      lines.push(
        '- ' +
          String(omittedCards) +
          ' more active card(s) not listed here' +
          (director ? '; use subagent_card_search to find them.' : '.'),
      );
    }
    if (legacyBlocks.length > 0) {
      lines.push('', 'Legacy role templates (still usable; migrate them to character cards in the plugin page):');
    }
    for (let i = 0; i < legacyCount; i += 1) lines.push(...legacyBlocks[i]!);
    const omittedLegacy = legacyBlocks.length - legacyCount;
    if (omittedLegacy > 0) {
      lines.push('- ' + String(omittedLegacy) + ' legacy role template(s) omitted for the prompt budget.');
    }
    lines.push(...builtinOnly);
    if (warning !== undefined) lines.push('', warning);
    return lines.join('\n');
  };

  let cardCount = cardBlocks.length;
  let legacyCount = legacyBlocks.length;
  let text = build(cardCount, legacyCount);
  while (text.length > GUIDANCE_MAX_CHARS && cardCount > 0) {
    cardCount -= 1;
    text = build(cardCount, legacyCount);
  }
  while (text.length > GUIDANCE_MAX_CHARS && legacyCount > 0) {
    legacyCount -= 1;
    text = build(cardCount, legacyCount);
  }
  if (text.length > GUIDANCE_MAX_CHARS) text = text.slice(0, GUIDANCE_MAX_CHARS);
  return text;
}

function codeUnitCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Whether the card pool index shows the full routing text or the compact index. */
export interface CardIndexOptions {
  director?: boolean;
  detail?: CardPoolDetail;
  now?: number | Date;
}

/** One card row of the layered index; rules live in the policy section. */
function indexCardLines(entry: RankedCard, detail: CardPoolDetail, useLimit: number, avoidLimit: number): string[] {
  const card = entry.card;
  const tags = (card.tags ?? []).filter((tag) => tag.length > 0);
  const meta = [
    modelLabel(card),
    card.source === 'builtin' ? 'built-in' : '',
    tags.length > 0 ? 'tags: ' + tags.join(', ') : '',
  ].filter((part) => part.length > 0);
  const suffix = meta.length > 0 ? ' (' + meta.join('; ') + ')' : '';
  const lines = ['- ' + card.name + ' [' + card.id + ']' + suffix + ':'];
  const use = clip(card.delegationGuidance, useLimit);
  if (use.text.length > 0) {
    lines.push('    Use when: ' + use.text + (use.truncated ? truncationNote(card.id, detail === 'compact') : ''));
  }
  const avoidText = (card.avoidGuidance ?? '').trim();
  if (avoidLimit > 0 && avoidText.length > 0) {
    const avoid = clip(avoidText, avoidLimit);
    lines.push('    Do not use when: ' + avoid.text + (avoid.truncated ? truncationNote(card.id, detail === 'compact') : ''));
  }
  return lines;
}

/** One legacy role row; the delegation syntax stays in the policy section. */
function legacyIndexLines(role: RoleTemplate, id: string): string[] {
  const bound =
    role.provider !== undefined && role.provider !== ''
      ? role.model !== undefined && role.model !== ''
        ? ' (model: ' + role.provider + '/' + role.model + ')'
        : ' (provider: ' + role.provider + ')'
      : '';
  const description = clip(role.description ?? '', GUIDANCE_CARD_TEXT_LIMIT);
  return [
    '- ' + (role.displayName || id) + bound + ':',
    '    Use when: ' + description.text + (description.truncated ? ' … [truncated]' : ''),
  ];
}

/**
 * Constant card-pool rules for the layered index. The Director variant points
 * at the card detail tool; the plain variant describes explicit-id routing only,
 * so a session without card tools is never told to call one.
 */
export function renderCardsPolicy(director: boolean, toolName: string): string {
  const lines = director
    ? [
        'Character cards — every subagent must be started through one of these cards; this list is the routing index and subagent_card_get returns a card\'s full guidance and child prompt.',
        '- Delegate with: ' + toolName + '({ role: "<card id>", prompt: "..." }) — reference cards by their bracketed id, never by display name; map a display name to that id.',
      ]
    : [
        'Subagent Director character cards — delegate one of these role-bound subagents when the task matches its delegation guidance. A card may bind a model route and carry a fixed role prompt for the child.',
        '- Delegate with: ' + toolName + '({ role: "<card id>", prompt: "..." }) — reference cards by their bracketed id, never by display name; map a display name to that id.',
      ];
  return lines.join('\n');
}

/**
 * Pure status projection of the card library. The rows are ordered by card id
 * so ranking changes only alter membership, never row order or prefix text.
 * Closed-pool cards contribute a count; only the detail tool can retrieve them.
 * The section is capped by detail level: compact for card-aware audiences, full
 * for audiences that cannot call the card detail tool.
 *
 * @param settings - settings carrying legacy role templates and warnings.
 * @param cards - live card source, when the Host mounted the card service.
 * @param options - director inclusion, detail level, and scoring instant.
 */
export function renderCardIndex(
  settings: SubagentDirectorSettings,
  cards?: GuidanceCardSource,
  options: CardIndexOptions = {},
): string {
  const director = options.director === true;
  const detail = options.detail ?? 'full';
  const maxChars = detail === 'compact' ? COMPACT_CARDS_MAX_CHARS : FULL_CARDS_MAX_CHARS;
  const now = options.now ?? Date.now();
  const enabledCards = (cards?.list({ includeBuiltIn: director }) ?? []).filter((card) => isCardEnabled(card));
  const cardIds = new Set(enabledCards.map((card) => card.id));
  const legacy: Array<[string, RoleTemplate]> = director
    ? []
    : Object.entries(settings.roles ?? {}).filter(
        (entry): entry is [string, RoleTemplate] => entry[1] !== undefined && !cardIds.has(entry[0]),
      );
  const ranked =
    cards === undefined
      ? []
      : cards.rankedCards !== undefined
        ? cards.rankedCards({ includeBuiltIn: director, now })
        : rankCards(enabledCards, { now });
  const enabledRanked = ranked.filter((entry) => isCardEnabled(entry.card));
  if (enabledCards.length === 0 && legacy.length === 0) return '';

  const visible = enabledRanked.filter((entry) => entry.state !== 'closed');
  const selected = visible.slice(0, GUIDANCE_MAX_CARDS);
  const directorEntry = visible.find((entry) => entry.card.id === DIRECTOR_CARD_ID);
  if (directorEntry !== undefined && selected.length > 0 && !selected.includes(directorEntry)) {
    selected[selected.length - 1] = directorEntry;
  }
  const ordered = [...selected].sort((a, b) => codeUnitCompare(a.card.id, b.card.id));
  const legacyEntries = [...legacy].sort((a, b) => codeUnitCompare(a[0], b[0]));
  const closedCount = enabledRanked.filter((entry) => entry.state === 'closed').length;
  const total = enabledRanked.length;
  const warning = danglingDefaultRoleWarning(settings);
  const limits =
    detail === 'compact'
      ? { use: COMPACT_USE_LIMIT, avoid: COMPACT_AVOID_LIMIT }
      : { use: FULL_USE_LIMIT, avoid: FULL_AVOID_LIMIT };

  const build = (
    keptCards: readonly RankedCard[],
    keptLegacy: readonly [string, RoleTemplate][],
    useLimit: number,
    avoidLimit: number,
  ): string => {
    const lines: string[] = [];
    if (total > 0) {
      lines.push(
        'Card library: ' + String(total) + ' card(s) total, ' + String(keptCards.length) +
          ' listed here, ' + String(closedCount) + ' in the closed pool.',
      );
    }
    for (const entry of keptCards) lines.push(...indexCardLines(entry, detail, useLimit, avoidLimit));
    const omittedCards = visible.length - keptCards.length;
    if (omittedCards > 0) {
      lines.push(
        '- ' + String(omittedCards) + ' more active card(s) not listed here' +
          (director ? '; use subagent_card_search to find them.' : '.'),
      );
    }
    if (legacyEntries.length > 0) {
      lines.push('', 'Legacy role templates (still usable; migrate them to character cards in the plugin page):');
    }
    for (const [id, role] of keptLegacy) lines.push(...legacyIndexLines(role, id));
    const omittedLegacy = legacyEntries.length - keptLegacy.length;
    if (omittedLegacy > 0) {
      lines.push('- ' + String(omittedLegacy) + ' legacy role template(s) omitted for the prompt budget.');
    }
    if (director && visible.length === 1 && visible[0]?.card.source === 'builtin') {
      lines.push('', 'Only the built-in Director card exists so far. Search the library before creating a specialist card with subagent_card_create.');
    }
    if (warning !== undefined) lines.push('', warning);
    return lines.join('\n');
  };

  let keptCards = ordered;
  let keptLegacy = legacyEntries;
  let useLimit = limits.use;
  let avoidLimit = limits.avoid;
  let text = build(keptCards, keptLegacy, useLimit, avoidLimit);
  if (text.length > maxChars) {
    avoidLimit = 0;
    text = build(keptCards, keptLegacy, useLimit, avoidLimit);
  }
  if (text.length > maxChars) {
    useLimit = Math.min(useLimit, detail === 'compact' ? 96 : 240);
    text = build(keptCards, keptLegacy, useLimit, avoidLimit);
  }
  while (text.length > maxChars && keptCards.length > 0) {
    const lowest = Math.min(...keptCards.map((entry) => entry.score));
    const victim = keptCards
      .filter((entry) => entry.score === lowest)
      .reduce((left, right) => (codeUnitCompare(left.card.id, right.card.id) >= 0 ? left : right));
    keptCards = keptCards.filter((entry) => entry !== victim);
    text = build(keptCards, keptLegacy, useLimit, avoidLimit);
  }
  while (text.length > maxChars && keptLegacy.length > 0) {
    keptLegacy = keptLegacy.slice(0, keptLegacy.length - 1);
    text = build(keptCards, keptLegacy, useLimit, avoidLimit);
  }
  if (text.length > maxChars) text = text.slice(0, maxChars);
  return text;
}

/** Assembly fields the card sections read; the Host adds agent and session. */
interface GuidanceAssemblyContext {
  agent?: Agent;
  session?: Session;
}

/** Minimal systemPrompt section registry used here. */
interface SectionRegistryLike {
  section(section: {
    name: string;
    order: number;
    text: (context: GuidanceAssemblyContext | undefined) => string;
    interpolate?: boolean;
  }): () => void;
}

/** Layered-mode switches, audit sink, and test seams. */
export interface GuidanceApplyOptions {
  layering?: PromptLayering;
  audience?: CardPoolAudience;
  detail?: CardPoolDetail;
  audit?: (message: string) => void;
  probeTools?: (agent?: Agent) => readonly string[] | undefined;
}

/** Rendered face of the card pool for one audience. */
export interface CardPoolPlan {
  show: boolean;
  director: boolean;
  detail: CardPoolDetail;
}

/**
 * Decide whether one assembly carries the card pool and in which detail.
 * Director audiences keep the compact index; ordinary children get no pool
 * unless the deployment opts in; other sessions need a card consumption surface.
 */
export function resolveCardPoolPlan(
  facts: AudienceFacts,
  audience: CardPoolAudience,
  detail: CardPoolDetail,
): CardPoolPlan {
  if (facts.isDirector) return { show: true, director: true, detail };
  if (facts.audience === 'subagent') {
    if (audience === 'all-delegators') return { show: true, director: false, detail: 'full' };
    return { show: false, director: false, detail: 'full' };
  }
  return { show: facts.hasCardConsumer, director: false, detail: 'full' };
}

/** Whether a card pool section has anything to route. */
function hasCardPoolEntries(
  settings: SubagentDirectorSettings,
  cards: GuidanceCardSource | undefined,
  director: boolean,
): boolean {
  const hasCard = (cards?.list({ includeBuiltIn: director }) ?? []).some((card) => isCardEnabled(card));
  if (hasCard) return true;
  if (director) return false;
  return Object.values(settings.roles ?? {}).some((role) => role !== undefined);
}


/**
 * Register the card guidance sections, or no-op when the systemPrompt service is
 * absent. Layered mode registers a constant policy section plus a status index;
 * legacy mode keeps the single unlayered section for rollback.
 */
export function applyGuidance(
  ctx: Context,
  getSettings: GuidanceSettingsSource,
  toolName: string,
  cards?: GuidanceCardSource,
  isDirector?: (agent?: Agent) => boolean,
  options: GuidanceApplyOptions = {},
): (() => void) | undefined {
  const layering = options.layering ?? 'layered';
  const audience = options.audience ?? 'main-and-director';
  const detail = options.detail ?? 'compact';
  const audit = options.audit;
  const factsOf = (context: GuidanceAssemblyContext | undefined): AudienceFacts =>
    readAudienceFacts(context, {
      ...(isDirector === undefined ? {} : { isDirector }),
      delegationTool: toolName,
      ...(options.probeTools === undefined ? {} : { probeTools: options.probeTools }),
    });
  /**
   * Resolve the card-pool plan for one assembly and audit a degraded or
   * inconsistent audience. Returns undefined when the sections must stay empty.
   */
  const planFor = (context: GuidanceAssemblyContext | undefined): CardPoolPlan | undefined => {
    const facts = factsOf(context);
    const plan = resolveCardPoolPlan(facts, audience, detail);
    // A missing agent means the assembly has no live subject; only an agent
    // whose catalog probe failed is the degraded case worth reporting.
    const probeFailed = context?.agent !== undefined && !facts.catalogReadable;
    if (audit !== undefined && probeFailed && !facts.isDirector) {
      audit('tool catalog is unreadable for this assembly; the card pool stays hidden');
    }
    if (!plan.show) {
      if (audit !== undefined && facts.hasCardManagementTool && !facts.isDirector) {
        audit('card management tools are visible to a non-Director audience; the card pool stays hidden');
      }
      return undefined;
    }
    // Invariant I8: a pool section may render only when the audience can
    // consume cards. Director and the explicit all-delegators opt-in are the
    // documented exceptions; anything else is a composition defect.
    const allowedWithoutConsumer =
      facts.isDirector || (facts.audience === 'subagent' && audience === 'all-delegators');
    if (!facts.hasCardConsumer && !allowedWithoutConsumer) {
      audit?.('card pool section was requested without a visible card consumption surface; suppressed');
      return undefined;
    }
    return plan;
  };

  const register = (systemPrompt: SectionRegistryLike): (() => void) => {
    if (layering === 'legacy') {
      return systemPrompt.section({
        name: GUIDANCE_SECTION_NAME,
        order: GUIDANCE_SECTION_ORDER,
        // Card guidance is literal model-facing prose, not a prompt template.
        interpolate: false,
        text: (context) =>
          renderRolesGuidance(getSettings(context?.agent), toolName, cards, {
            director: isDirector?.(context?.agent) === true,
          }),
      });
    }
    const policy = systemPrompt.section({
      name: CARDS_POLICY_SECTION_NAME,
      order: CARDS_POLICY_SECTION_ORDER,
      interpolate: false,
      text: (context) => {
        const plan = planFor(context);
        if (plan === undefined) return '';
        // Rules about a pool that has no entries would teach a dead tool.
        if (!hasCardPoolEntries(getSettings(context?.agent), cards, plan.director)) return '';
        return renderCardsPolicy(plan.director, toolName);
      },
    });
    const index = systemPrompt.section({
      name: GUIDANCE_SECTION_NAME,
      order: CARD_INDEX_SECTION_ORDER,
      interpolate: false,
      text: (context) => {
        const plan = planFor(context);
        if (plan === undefined) return '';
        return renderCardIndex(getSettings(context?.agent), cards, {
          director: plan.director,
          detail: plan.detail,
        });
      },
    });
    return () => {
      policy();
      index();
    };
  };

  const systemPrompt = ctx.get('systemPrompt') as SectionRegistryLike | undefined;
  if (systemPrompt !== undefined) return register(systemPrompt);
  ctx.inject(['systemPrompt'], (child) => {
    const late = child.get('systemPrompt') as SectionRegistryLike | undefined;
    if (late !== undefined) register(late);
  });
  return undefined;
}
