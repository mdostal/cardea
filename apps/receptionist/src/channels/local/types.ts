// What the talk operations need of the local talk sessions (ui-talk-page). Declared beside the
// local channel so the channel never imports the operations layer (B5.27); `operations/types.ts`
// re-exports them for the operation handlers.
import type { CharacterVoice } from '../../character/format.js';
import type { TriedAssistant } from '../../contracts/channel.js';
import type { CallOutcome } from '../../contracts/outcome.js';
import type { HomePath } from '../../home/resolve.js';
import type { Slug } from '../../store/slug.js';

/** A test conversation's outcome for the talk operations: a forward target by id and label, never a number. */
export interface TalkOutcome {
  outcome: CallOutcome;
  /** The forward target's label from the receptionist's settings, when the outcome is a forward. */
  targetLabel?: string;
}

/** What one `talk.say` turn gave back: the receptionist's replies (model text) and, once it ended, the outcome. */
export interface TalkTurn {
  replies: string[];
  ended?: TalkOutcome;
}

/**
 * Why local voice is not running for a receptionist (PANT-3415): no voice runtime chosen, the
 * receptionist not ready, no speech key, the speech server of your own not answering (PANT-3460),
 * set up but not started by this service, or running but not able to speak the voice being tried (PANT-3532).
 */
export const VOICE_MISSING = [
  'voice_runtime',
  'receptionist',
  'speech_key',
  'speech_server',
  'not_running',
  'this_voice',
] as const;
export type VoiceMissing = (typeof VOICE_MISSING)[number];

/**
 * The provider the operator's voice goes to on the Talk page: the local pair's speech provider (OpenAI, or
 * the operator's own speech server, PANT-3460), or Google.
 */
export const VOICE_HEARD_BY = ['openai', 'own_server', 'google'] as const;
export type VoiceHeardBy = (typeof VOICE_HEARD_BY)[number];

type TalkResult<T> = ({ ok: true } & T) | { ok: false; reason: string };

/**
 * The local text conversations of the talk page (ui-talk-page), held by the long-running operator
 * service. A session is addressed by its id; the slug only picks the receptionist at start.
 */
export interface TalkSessions {
  start(
    home: HomePath,
    input: { slug: Slug; callerLabel: string; interview?: string; trying?: TriedAssistant },
  ): Promise<TalkResult<{ sessionId: string; openingLine?: string }>>;
  say(home: HomePath, input: { sessionId: string; text: string }): Promise<TalkResult<TalkTurn>>;
  end(home: HomePath, input: { sessionId: string }): Promise<TalkResult<TalkOutcome>>;
  /** The receptionist a held session talks to; undefined for an unknown id. */
  slugOf(sessionId: string): string | undefined;
  /** Whether local voice is set up for the receptionist, in `voice` when one is tried; never a link or a token. */
  voiceConfigured(home: HomePath, slug: Slug, voice?: CharacterVoice): Promise<boolean>;
  /** Who hears the voice on the Talk page (PANT-3420): the local pair's speech provider, or Google. */
  voiceHeardBy?(home: HomePath, slug: Slug, voice?: CharacterVoice): Promise<VoiceHeardBy | undefined>;
  /** What local voice still needs, while it does not run; never a key or a link. */
  voiceMissing?(home: HomePath, slug: Slug): Promise<VoiceMissing | undefined>;
}
