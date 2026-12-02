/**
 * Per-child system-prompt contribution for character cards.
 *
 * DSH 0.2.1 removed per-request persona from the subagent seam, so a card's
 * fixed prompt cannot ride the start request. This section stays registered on
 * the Host prompt registry and renders only for the exact child session id the
 * delegation tool reserved before starting the child. The binding snapshot is
 * taken at delegation time, so editing a card never rewrites the prompt of an
 * already-running child.
 *
 * Resolution order: the child's own durable receipt first, then the stored
 * binding, then the latest non-empty card text already committed to that
 * session. The third level keeps an upgraded or pruned child from rendering an
 * empty section, which the Host would report as a withdrawal notice.
 */
import type { Context } from '@deepseek-ai/cordis';

/** Stable section name; one section owns every card prompt. */
export const CARD_PROMPT_SECTION_NAME = 'subagent-director:character-card';

/**
 * Section placement: after the deployment persona prefix and before tool
 * guidance, so the card's identity and instructions are present in the first
 * request without replacing the harness's own safety and tool sections.
 */
export const CARD_PROMPT_SECTION_ORDER = 150;

/** One system message as read by the committed-text backstop. */
export interface CardPromptMessageLike {
  role?: string;
  content?: readonly { type?: string; text?: string }[];
  source?: {
    kind?: string;
    sections?: readonly {
      name?: string;
      state?: 'active' | 'retired';
      contentIndex?: number;
    }[];
  };
}

/** Session face read by the committed-text backstop. */
export interface CardPromptSessionLike {
  id: string;
  deriveMessages?(): readonly CardPromptMessageLike[];
}

/** Prompt sources for one child session, strongest first. */
export interface CardPromptResolution {
  /** Fixed prompt snapshot bound to the child session. */
  boundText(sessionId: string): string;
  /** Snapshot restored from the child session's own card receipt. */
  receiptText?(session: CardPromptSessionLike): string;
  /** Whether the latest committed non-empty text backstops an empty result. */
  committedFallback?: boolean;
}

/** Legacy single-source input or the full three-level resolution. */
export type CardPromptInput = ((sessionId: string) => string) | CardPromptResolution;

/** Minimal prompt service face used here (structural for testability). */
export interface CardPromptRegistryLike {
  section(section: {
    name: string;
    order: number;
    text: string | ((context: { session?: { id: string } & CardPromptSessionLike } | undefined) => string);
    interpolate?: boolean;
  }): () => void;
}

function sectionText(message: CardPromptMessageLike): string {
  const sections = message.source?.sections ?? [];
  for (let index = sections.length - 1; index >= 0; index -= 1) {
    const section = sections[index]!;
    if (section.name !== CARD_PROMPT_SECTION_NAME) continue;
    if (section.state === 'retired') return '';
    const contentIndex = section.contentIndex;
    if (contentIndex === undefined) return '';
    const block = message.content?.[contentIndex];
    return block?.type === 'text' ? (block.text ?? '').trim() : '';
  }
  return '';
}

/**
 * Latest non-empty card text already committed to one session.
 * @param session - session whose committed system messages are scanned.
 */
export function lastCommittedCardText(session: CardPromptSessionLike): string {
  if (typeof session.deriveMessages !== 'function') return '';
  let messages: readonly CardPromptMessageLike[];
  try {
    messages = session.deriveMessages();
  } catch {
    return '';
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = sectionText(messages[index]!);
    if (text.length > 0) return text;
  }
  return '';
}

function normalize(input: CardPromptInput): CardPromptResolution {
  return typeof input === 'function' ? { boundText: input } : input;
}

/**
 * Register the card prompt section. A Host without the systemPrompt service
 * keeps the rest of the plugin working; only card prompt injection is absent.
 *
 * @param ctx - plugin context that owns the registration.
 * @param input - binding lookup plus the optional receipt and committed fallbacks.
 * @returns the disposer, or undefined when the prompt service is absent.
 */
export function applyCardPromptSection(
  ctx: Context,
  input: CardPromptInput,
): (() => void) | undefined {
  const resolution = normalize(input);
  const register = (systemPrompt: CardPromptRegistryLike): (() => void) =>
    systemPrompt.section({
      name: CARD_PROMPT_SECTION_NAME,
      order: CARD_PROMPT_SECTION_ORDER,
      // Card prompts are user-authored literal text: never interpret {{...}}
      // as prompt variables (a template snippet must not fail assembly).
      interpolate: false,
      text: (context) => {
        const session = context?.session;
        if (session === undefined) return '';
        const receipt = resolution.receiptText?.(session) ?? '';
        if (receipt.length > 0) return receipt;
        const bound = resolution.boundText(String(session.id));
        if (bound.length > 0) return bound;
        if (resolution.committedFallback === false) return '';
        return lastCommittedCardText(session);
      },
    });

  const systemPrompt = ctx.get('systemPrompt') as CardPromptRegistryLike | undefined;
  if (systemPrompt !== undefined) return register(systemPrompt);
  // The Host loader normally mounts the prompt registry before this plugin. If
  // it appears later, acquire it reactively instead of silently losing the
  // character-card prompt support for the rest of the process lifetime.
  ctx.inject(['systemPrompt'], (child) => {
    const late = child.get('systemPrompt') as CardPromptRegistryLike | undefined;
    if (late !== undefined) register(late);
  });
  return undefined;
}
