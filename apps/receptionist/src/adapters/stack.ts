// The recommended stack (D75, s11-wizard-under-the-hood): the technical pieces under a receptionist,
// grouped as the wizard shows them (voice, thinking, remembering, storing), the adapter Cardea
// recommends for each piece on this machine, what each adapter is known to cost and how fast it is,
// and the pairs of pieces that cannot work together. The setup wizard, `cardea wizard stack`,
// docs/adapters.md and the persona simulation all read the recommended set from here, so they agree.
//
// Plain data: no adapter, core or wizard code is imported. A new adapter needs no entry here; an
// adapter without a note is simply shown without one.

/** The install-level storage piece: chosen once per install, not per receptionist. */
export const STORAGE_PIECE = 'storage';

/** One technical piece: a capability the "How it is built" choice shows. */
export interface StackPiece {
  /** The capability id, for example `voice_runtime`. */
  readonly capability: string;
  /** The piece as the operator reads it. */
  readonly label: string;
  /** The adapter Cardea recommends, or null when the piece is best left without one. */
  readonly recommended: string | null;
  /** Recommended only for a receptionist that answers a phone number; without one the piece is left empty. */
  readonly phoneOnly?: boolean;
  /** The adapter recommended instead when the receptionist answers a Plivo line (PANT-2932). */
  readonly onPlivo?: string;
  /** Why this is the recommendation, in one line. */
  readonly why: string;
}

export type StackGroupId = 'voice' | 'thinking' | 'remembering' | 'storing';

export interface StackGroup {
  readonly id: StackGroupId;
  readonly title: string;
  readonly pieces: readonly StackPiece[];
}

/** The pieces, in the four groups and the order the wizard lists them. */
export const STACK_GROUPS: readonly StackGroup[] = Object.freeze([
  {
    id: 'voice',
    title: 'Voice',
    pieces: [
      {
        capability: 'voice_runtime',
        label: 'Voice runtime',
        recommended: 'voice_runtime.carrier_speech',
        phoneOnly: true,
        why: 'On a phone number the carrier hears and speaks for the receptionist: nothing to run on this machine.',
      },
      {
        capability: 'stt',
        label: 'Speech to text',
        recommended: null,
        onPlivo: 'stt.deepgram',
        why: 'The voice runtime turns the caller’s speech into text itself; on a Plivo line Deepgram hears the callers.',
      },
      {
        capability: 'tts',
        label: 'Text to speech',
        recommended: null,
        why: 'The voice runtime speaks the replies itself; on a Plivo line a voice set here speaks them instead.',
      },
    ],
  },
  {
    id: 'thinking',
    title: 'Thinking',
    pieces: [
      {
        capability: 'llm',
        label: 'Conversation model',
        recommended: 'llm.google',
        why: 'Gemini Flash is fast and has the lowest cost per call of the hosted models.',
      },
    ],
  },
  {
    id: 'remembering',
    title: 'Remembering',
    pieces: [
      {
        capability: 'memory',
        label: 'Memory',
        recommended: 'memory.builtin',
        why: 'Kept in the receptionist’s own file: nothing else to install.',
      },
      {
        capability: 'embeddings',
        label: 'Embeddings',
        recommended: null,
        why: 'Built-in memory finds its cards with its own search: no embeddings needed.',
      },
    ],
  },
  {
    id: 'storing',
    title: 'Storing',
    pieces: [
      {
        capability: STORAGE_PIECE,
        label: 'Storage',
        recommended: 'storage.local',
        why: 'Backups, exports and recordings stay in the Cardea home on this machine.',
      },
    ],
  },
] satisfies StackGroup[]);

/** Every piece, in the order the wizard lists them. */
export const STACK_PIECES: readonly StackPiece[] = Object.freeze(STACK_GROUPS.flatMap((group) => group.pieces));

/**
 * The order "choose each piece" asks the pieces in: the conversation model first, because the voice
 * pieces and embeddings may copy its key; then the rest in the order they are listed.
 */
export const STACK_ASK_ORDER: readonly string[] = Object.freeze([
  'llm',
  ...STACK_PIECES.map((piece) => piece.capability).filter((capability) => capability !== 'llm'),
]);

/** The capability ids of the pieces. */
export const STACK_CAPABILITIES: readonly string[] = Object.freeze(STACK_PIECES.map((piece) => piece.capability));

/** The piece of `capability`, or undefined when it is not part of the stack. */
export function stackPiece(capability: string): StackPiece | undefined {
  return STACK_PIECES.find((piece) => piece.capability === capability);
}

/** The group a piece belongs to. */
export function stackGroupOf(capability: string): StackGroup | undefined {
  return STACK_GROUPS.find((group) => group.pieces.some((piece) => piece.capability === capability));
}

/**
 * The adapter recommended for `capability`, given whether the receptionist answers a phone number and
 * whether that is a Plivo line. Null means "none": the piece is best left without an adapter.
 */
export function recommendedAdapter(capability: string, answersPhone: boolean, plivo = false): string | null {
  const piece = stackPiece(capability);
  if (piece === undefined) return null;
  if (answersPhone && plivo && piece.onPlivo !== undefined) return piece.onPlivo;
  return piece.phoneOnly === true && !answersPhone ? null : piece.recommended;
}

/** What an adapter is known to cost and how fast it is; shown beside it where the wizard lists it. */
export const ADAPTER_NOTES: Readonly<Record<string, string>> = Object.freeze({
  'voice_runtime.carrier_speech':
    'Cost: billed by the carrier per call-minute. Speed: quickest to set up; the carrier does the speech.',
  'voice_runtime.gemini_live':
    'Cost: Google bills Live audio per minute; a three-minute call is a few cents. Speed: low delay; Plivo lines only, and Google hears the callers.',
  'voice_runtime.xai_live':
    'Cost: xAI bills about 8 cents a minute. Speed: the quickest to answer; Plivo lines only, and xAI hears the callers.',
  'voice_runtime.livekit':
    'Cost: speech billed per minute by its provider. Speed: low delay; runs a local server on this machine (browser voice and Plivo).',
  'llm.google': 'Cost: lowest per call of the hosted models. Speed: fast.',
  'llm.openai': 'Cost: low per call with the mini model. Speed: fast.',
  'llm.anthropic': 'Cost: higher per call. Speed: fast with the smallest model.',
  'llm.openai-compatible':
    'Cost: nothing per call on your own server. Speed: depends on its hardware; a slow one makes callers wait.',
  'stt.deepgram':
    'Cost: billed per minute heard. Good at: quick, accurate listening on phone audio, many languages; Plivo lines.',
  'stt.google':
    'Cost: billed by Google for the audio heard. Good at: one Google key for everything, many languages; Plivo lines.',
  'tts.openai': 'Cost: billed per character spoken.',
  'tts.google': 'Cost: billed per character spoken.',
  'tts.elevenlabs':
    'Cost: about $0.04 per 1,000 characters with Flash (elevenlabs.io/pricing/api, read 2026-12-25). Good at: lifelike voices, your cloned ones, many languages.',
  'tts.deepgram':
    'Cost: about $0.03 per 1,000 characters (deepgram.com/pricing, read 2026-12-25). Good at: quick to start, low price, the same key as Deepgram listening; English first.',
  'tts.cartesia':
    'Cost: about $0.05 per 1,000 characters on the Pro plan (cartesia.ai/pricing, read 2026-12-25). Good at: very quick first sound, your cloned voices.',
  'tts.openai-compatible':
    'Cost: nothing per character on your own server. Speed: depends on its hardware; a server on this computer keeps the replies here.',
  'tts.xai': 'Cost: billed per character spoken. Speed: starts talking quickly.',
  'memory.builtin': 'Cost: none; runs inside Cardea.',
  'memory.mcp': 'Cost: whatever your memory program costs. Speed: one call to it per lookup.',
  'memory.mnemosyne': 'Cost: none beyond your Mnemosyne server. Speed: one call to it per lookup.',
  'embeddings.google': 'Cost: billed per text embedded.',
  'embeddings.openai': 'Cost: billed per text embedded.',
  'embeddings.openai-compatible': 'Cost: nothing per call on your own server. Speed: depends on its hardware.',
  'storage.local': 'Cost: none; this machine’s disk.',
  'storage.folder': 'Cost: none; another folder or a mounted disk.',
});

/**
 * Pairs of adapters that cannot work together in this build. `adapter` is the stack piece whose
 * choice is refused; `with` are the adapters of another capability it cannot run beside.
 */
export interface StackConflict {
  readonly adapter: string;
  readonly capability: string;
  readonly with: readonly string[];
  readonly reason: string;
}

export const STACK_CONFLICTS: readonly StackConflict[] = Object.freeze([
  {
    adapter: 'voice_runtime.gemini_live',
    capability: 'channel',
    with: ['channel.phone-twilio'],
    reason:
      'Gemini Live answers Plivo phone lines only in this version; a Twilio number needs carrier speech (voice_runtime.carrier_speech).',
  },
  {
    adapter: 'voice_runtime.xai_live',
    capability: 'channel',
    with: ['channel.phone-twilio'],
    reason:
      'The xAI live voice answers Plivo phone lines only in this version; a Twilio number needs carrier speech (voice_runtime.carrier_speech).',
  },
  {
    adapter: 'voice_runtime.livekit',
    capability: 'channel',
    with: ['channel.phone-twilio'],
    reason:
      'LiveKit voice supports the browser and Plivo. On Twilio, a phone number needs carrier speech (voice_runtime.carrier_speech).',
  },
]);
