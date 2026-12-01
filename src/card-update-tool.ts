/**
 * Director-only character-card editing.
 *
 * Registered beside the card search, detail, and creation tools so the main
 * agent can repair an existing card instead of creating a near-duplicate. A
 * patch never touches identity, availability, model routing, or the user's
 * main-agent edit lock.
 */
import { defineTool } from '@deepseek-ai/dsh-tools';

import type { CardService } from './card-store.js';
import { isMainAgentEditable, type CharacterCard } from './card-types.js';
import { DIRECTOR_CARD_ID } from './director.js';

/** Model-facing tool name. */
export const CARD_UPDATE_TOOL_NAME = 'subagent_card_update';

/** Editable card content carried by one patch; every field is optional. */
export interface CardUpdateArgs {
  /** Card id, or an exact display name that matches exactly one card. */
  id: string;
  name?: string;
  delegation_guidance?: string;
  avoid_guidance?: string;
  system_prompt?: string;
  persona?: string;
  agent_preset?: string;
  tags?: string[];
  emoji?: string;
  notes?: string;
}

/** Patch fields in the order they are reported back to the model. */
export const CARD_UPDATE_FIELDS = [
  'name',
  'delegation_guidance',
  'avoid_guidance',
  'system_prompt',
  'persona',
  'agent_preset',
  'tags',
  'emoji',
  'notes',
] as const;

/** One editable patch field name. */
export type CardUpdateField = (typeof CARD_UPDATE_FIELDS)[number];

/** Optional string card fields a patch may clear. */
type OptionalTextField = 'avoidGuidance' | 'systemPrompt' | 'persona' | 'agentPreset' | 'emoji' | 'notes';

/** Fields the caller actually supplied, in reporting order. */
export function changedUpdateFields(args: CardUpdateArgs): CardUpdateField[] {
  return CARD_UPDATE_FIELDS.filter((field) => args[field] !== undefined);
}

/** Trimmed, deduplicated tags; an empty result clears the field. */
export function normalizeUpdateTags(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const value of values) {
    const tag = value.trim();
    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

function applyOptionalText(card: CharacterCard, key: OptionalTextField, value: string): void {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    delete card[key];
    return;
  }
  card[key] = trimmed;
}

/**
 * Apply one patch to a stored card. The identity, availability, model route,
 * provenance, and edit lock stay exactly as stored.
 * @param card - the stored card the patch targets.
 * @param args - fields to change; omitted fields stay unchanged.
 * @returns a new card value ready for the repository.
 */
export function applyCardUpdate(card: CharacterCard, args: CardUpdateArgs): CharacterCard {
  const next: CharacterCard = { ...card };
  if (args.name !== undefined) next.name = args.name.trim();
  if (args.delegation_guidance !== undefined) next.delegationGuidance = args.delegation_guidance.trim();
  if (args.avoid_guidance !== undefined) applyOptionalText(next, 'avoidGuidance', args.avoid_guidance);
  if (args.system_prompt !== undefined) applyOptionalText(next, 'systemPrompt', args.system_prompt);
  if (args.persona !== undefined) applyOptionalText(next, 'persona', args.persona);
  if (args.agent_preset !== undefined) applyOptionalText(next, 'agentPreset', args.agent_preset);
  if (args.emoji !== undefined) applyOptionalText(next, 'emoji', args.emoji);
  if (args.notes !== undefined) applyOptionalText(next, 'notes', args.notes);
  if (args.tags !== undefined) {
    const tags = normalizeUpdateTags(args.tags);
    if (tags.length === 0) delete next.tags;
    else next.tags = tags;
  }
  return next;
}

/**
 * Create the Director card update tool.
 * @param options.cards - host card library shared with the other card tools.
 */
export function createCardUpdateTool(options: { cards: CardService }) {
  const { cards } = options;
  return defineTool({
    name: CARD_UPDATE_TOOL_NAME,
    description:
      'Update one existing character card in the Director card library. Use it to repair the delegation guidance or the fixed child prompt instead of creating a near-duplicate. Send only the fields that change; an empty string clears an optional text field and an empty tags array clears tags. Identity, enabled, neverClose, the model route, and the main-agent edit lock cannot be changed here: the built-in Director card rejects the call, and so does a card the user locked against main-agent edits.',
    parameters: {
      id: {
        type: 'string',
        required: true,
        description: 'Card id, or an exact display name that matches exactly one card.',
      },
      name: { type: 'string', description: 'New display name.' },
      delegation_guidance: { type: 'string', description: 'When the main agent should delegate to this card; must not be blank.' },
      avoid_guidance: { type: 'string', description: 'When the main agent should NOT delegate to this card; an empty string clears it.' },
      system_prompt: { type: 'string', description: 'Fixed role prompt injected into every child started with this card; an empty string clears it.' },
      persona: { type: 'string', description: 'Persona text appended after the fixed prompt; an empty string clears it.' },
      agent_preset: { type: 'string', description: 'Worker Agent Preset for the child; an empty string clears it.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replacement search tags; an empty array clears them.' },
      emoji: { type: 'string', description: 'Single emoji or short glyph used as the card avatar; an empty string clears it.' },
      notes: { type: 'string', description: 'Human-only notes, never sent to a model; an empty string clears them.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cardId: { type: 'string', required: true },
          name: { type: 'string', required: true },
          changed: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            'Updated character card "' +
            value.name +
            '" [' +
            value.cardId +
            ']: ' +
            value.changed.join(', ') +
            '. Delegate with the same role id; the new guidance and prompt apply to later children.',
        },
      ],
    },
    async execute(args: CardUpdateArgs) {
      await cards.ready();
      const state = cards.status();
      if (state.state !== 'ready') {
        throw new Error(
          'subagent-director: character card storage is ' + state.state + '; cannot update a card until it is available',
        );
      }
      const changed = changedUpdateFields(args);
      if (changed.length === 0) {
        throw new Error('subagent-director: subagent_card_update needs at least one field to change');
      }
      if (args.name !== undefined && args.name.trim().length === 0) {
        throw new Error('subagent-director: a card name must not be blank');
      }
      if (args.delegation_guidance !== undefined && args.delegation_guidance.trim().length === 0) {
        throw new Error('subagent-director: delegation_guidance must not be blank');
      }
      const key = typeof args.id === 'string' ? args.id.trim() : '';
      if (key.length === 0) {
        throw new Error('subagent-director: subagent_card_update needs a card id or exact display name');
      }
      const visible = { includeBuiltIn: true } as const;
      let target = cards.get(key, visible);
      if (target === undefined) {
        const named = cards.list(visible).filter((card) => card.name === key);
        if (named.length > 1) {
          throw new Error(
            'subagent-director: character card name "' +
              key +
              '" matches ' +
              String(named.length) +
              ' cards (' +
              named.map((card) => card.id).join(', ') +
              '); pass the card id instead',
          );
        }
        target = named[0];
      }
      if (target === undefined) {
        throw new Error(
          'subagent-director: character card "' +
            key +
            '" was not found. Call subagent_card_search to find an existing card',
        );
      }
      if (target.id === DIRECTOR_CARD_ID) {
        throw new Error(
          'subagent-director: character card "' +
            DIRECTOR_CARD_ID +
            '" is code-defined and cannot be edited; create a separate card for your role instead',
        );
      }
      if (!isMainAgentEditable(target)) {
        throw new Error(
          'subagent-director: character card "' +
            target.id +
            '" disallows main-agent edits; the user turned off main-agent editing for it. Leave it unchanged and ask the user to edit it, or create a new card',
        );
      }
      const next = applyCardUpdate(target, args);
      let updated: CharacterCard;
      try {
        updated = await cards.put(next, { create: false });
      } catch (error) {
        throw new Error(
          'subagent-director: could not update card "' +
            target.id +
            '": ' +
            (error instanceof Error ? error.message : String(error)),
        );
      }
      return { cardId: updated.id, name: updated.name, changed };
    },
  });
}
