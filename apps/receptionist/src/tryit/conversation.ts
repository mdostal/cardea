// A try-it conversation (PANT-3007): the operator talks with a receptionist to get the feel of it, through the same
// host, engine, gate, guard and monitor as a call, on the local channel that the talk page uses. The operator plays
// the caller, and the caller is a throwaway label on a host that has no memory, so nothing of a real caller is read
// and nothing is remembered (the opener builds such a host: core/stored-try.ts).
//
// A short line about how it sounds ("fewer fillers") is read by code (tuning.ts): the persona being tried changes,
// the conversation starts again so the next turn is built with it, and the change is reported in words. Nothing is
// stored here: what was tried and differs from the settings is `pending()`, which the terminal asks a person to keep
// (D41) and the API and MCP return as the `settings set` calls to make, each a pending approval there.
import type { ConsoleTimers } from '../channels/console/session.js';
import { createLocalChannel, type LocalChannel } from '../channels/local/adapter.js';
import type { CallOutcome, ConversationHost, DeskOffer } from '../contracts/index.js';
import { applyTuning, readTuning, type SoundState, type TuningChange } from './tuning.js';

/** The caller a try-it conversation plays. It is never a real caller: the host keeps no memory of anyone. */
export const TRY_CALLER_LABEL = 'try-it';

/** The persona a try-it conversation previews over the stored one, read as each conversation starts. */
export interface TriedPersona {
  fillers?: boolean;
  chattiness?: SoundState['chattiness'];
  offers?: readonly DeskOffer[];
}

/** A receptionist opened for trying. */
export interface TrialReceptionist {
  host: ConversationHost;
  salt: string;
  /** How it sounds as stored now. */
  stored(): Promise<SoundState>;
  close(): Promise<void>;
}

export interface TryConversationDeps {
  /** Opens the receptionist with no memory; `persona` is read as each conversation starts. */
  open(persona: () => TriedPersona): Promise<TrialReceptionist>;
  timers: ConsoleTimers;
  /** Put in place of `<slug>` in a refusal's command. */
  slug: string;
}

export type TryTurn =
  /** The receptionist's replies; `ended` once the conversation ended (the next line starts a new one). */
  | { kind: 'replies'; replies: string[]; ended?: CallOutcome }
  /** A line about how it sounds: what changed, in words, and the greeting of the conversation started again. */
  | { kind: 'tuned'; changes: TuningChange[]; words: string[]; openingLine?: string }
  /** A line that asked to change something only settings can. */
  | { kind: 'refused'; reason: string };

export interface TryConversation {
  /** The greeting of the first conversation. */
  readonly openingLine?: string;
  /** How it sounds in this try now. */
  state(): SoundState;
  /** What was tried and differs from the settings, as `settings set` takes it. */
  pending(): Promise<TuningChange[]>;
  say(text: string): Promise<TryTurn>;
  /** Hangs up and releases the receptionist. */
  end(): Promise<void>;
}

/** Starts a try-it conversation; the caller ends it with `end`. */
export async function startTryConversation(deps: TryConversationDeps): Promise<TryConversation> {
  let tried: TriedPersona = {};
  const receptionist = await deps.open(() => tried);
  let state: SoundState;
  let channel: LocalChannel;
  let session: { sessionId: string; openingLine?: string };
  let ended = false;
  try {
    state = await receptionist.stored();
    channel = createLocalChannel({ salt: receptionist.salt, timers: deps.timers, maxSessions: 1 });
    session = await channel.start(receptionist.host, TRY_CALLER_LABEL);
  } catch (error) {
    await receptionist.close();
    throw error;
  }

  /** Hangs up the conversation in progress, if it still is. */
  const hangUp = async (): Promise<void> => {
    if (ended) return;
    ended = true;
    await channel.end(session.sessionId).catch(() => undefined);
  };
  const again = async (): Promise<string | undefined> => {
    await hangUp();
    session = await channel.start(receptionist.host, TRY_CALLER_LABEL);
    ended = false;
    return session.openingLine;
  };

  return {
    ...(session.openingLine === undefined ? {} : { openingLine: session.openingLine }),
    state: () => ({ ...state }),
    async pending() {
      const stored = await receptionist.stored();
      const changes: TuningChange[] = [];
      if (state.fillers !== stored.fillers) changes.push({ key: 'persona.fillers', value: String(state.fillers) });
      if (state.chattiness !== stored.chattiness) changes.push({ key: 'chattiness', value: state.chattiness });
      return changes;
    },
    async say(text) {
      const tuning = readTuning(text, state);
      if (tuning.kind === 'refused') return { kind: 'refused', reason: tuning.reason.replaceAll('<slug>', deps.slug) };
      if (tuning.kind === 'tune') {
        if (tuning.changes.length === 0) return { kind: 'tuned', changes: [], words: tuning.words };
        state = applyTuning(state, tuning.changes);
        tried = { ...tried, fillers: state.fillers, chattiness: state.chattiness };
        const openingLine = await again();
        return {
          kind: 'tuned',
          changes: tuning.changes,
          words: tuning.words,
          ...(openingLine === undefined ? {} : { openingLine }),
        };
      }
      // A conversation that ended (a message taken, the silence limit) starts again on the next line.
      const greeting = ended || channel.open() === 0 ? await again() : undefined;
      const turn = await channel.say(session.sessionId, text);
      const replies = greeting === undefined ? turn.replies : [greeting, ...turn.replies];
      if (turn.outcome === undefined) return { kind: 'replies', replies };
      ended = true;
      return { kind: 'replies', replies, ended: turn.outcome };
    },
    async end() {
      try {
        await hangUp();
        await channel.dispose();
      } finally {
        await receptionist.close();
      }
    },
  };
}
