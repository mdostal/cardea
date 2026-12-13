// What the talk operations need of the local talk sessions (ui-talk-page). Declared beside the
// local channel so the channel never imports the operations layer (B5.27); `operations/types.ts`
// re-exports them for the operation handlers.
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

type TalkResult<T> = ({ ok: true } & T) | { ok: false; reason: string };

/**
 * The local text conversations of the talk page (ui-talk-page), held by the long-running operator
 * service. A session is addressed by its id; the slug only picks the receptionist at start.
 */
export interface TalkSessions {
  start(
    home: HomePath,
    input: { slug: Slug; callerLabel: string },
  ): Promise<TalkResult<{ sessionId: string; openingLine?: string }>>;
  say(home: HomePath, input: { sessionId: string; text: string }): Promise<TalkResult<TalkTurn>>;
  end(home: HomePath, input: { sessionId: string }): Promise<TalkResult<TalkOutcome>>;
  /** The receptionist a held session talks to; undefined for an unknown id. */
  slugOf(sessionId: string): string | undefined;
  /** Whether local voice is set up for the receptionist; never a link or a token. */
  voiceConfigured(home: HomePath, slug: Slug): Promise<boolean>;
}
