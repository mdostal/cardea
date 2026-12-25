// Try-it conversations with a stored receptionist (PANT-3007): the receptionist opened in its runtime's trial mode
// (its stored rules, model, public knowledge, guard and monitor, with no memory, recording, booking or stored
// outcome), and the sessions a running service holds for the `try.*` operations. A session is addressed by its id;
// the slug only picks the receptionist at start (D10). The terminal opens one on its own (operations/interactive).
import { randomUUID } from 'node:crypto';
import type { LlmAdapter, LlmError, Registry } from '@cardea/conversation';
import { LOCAL_TALK_LIMITS } from '../channels/local/adapter.js';
import { readInstalledCharacter } from '../character/store.js';
import { CHATTINESS_DEFAULT } from '../contracts/screening.js';
import type { HomePath } from '../home/resolve.js';
import { personaOf } from '../settings/persona.js';
import { chattinessSettingOf } from '../settings/schema.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import {
  startTryConversation,
  type TrialReceptionist,
  type TriedPersona,
  type TryConversation,
  type TryTurn,
} from '../tryit/conversation.js';
import type { SoundState, TuningChange } from '../tryit/tuning.js';
import type { HomeRuntime } from './adapters.js';
import {
  openReceptionistRuntime,
  ReceptionistNotReadyError,
  type StoredSettingsAccess,
} from './receptionist-runtime.js';

/** The channel a try-it conversation runs on. It is the operator's own, never a caller's. */
export const TRY_CHANNEL_ID = 'channel.try';

export interface TrialDeps {
  home: HomePath;
  slug: Slug;
  runtime: HomeRuntime;
  registry: Registry;
  settings: Pick<StoredSettingsAccess, 'document'>;
  /** Replaces the stored model (a replayed fixture). */
  llm?: LlmAdapter;
  warn?(error: unknown, message: string): void;
  modelFailed?(error: LlmError): void;
}

/** How a receptionist sounds as stored: its fillers, and its chattiness or else its character's. */
export async function storedSound(deps: Pick<TrialDeps, 'home' | 'slug' | 'settings'>): Promise<SoundState> {
  const document = await readReceptionistFile(deps.home, deps.slug, (store) => deps.settings.document(store));
  const own = chattinessSettingOf(document);
  const character = own === undefined ? readInstalledCharacter(deps.home, deps.slug)?.manifest.persona : undefined;
  return {
    fillers: personaOf(document).fillers,
    chattiness: own ?? character?.chattiness ?? CHATTINESS_DEFAULT,
  };
}

/** Opens a receptionist for trying, with no memory; `persona` is read as each conversation starts. */
export async function openTrialReceptionist(deps: TrialDeps, persona: () => TriedPersona): Promise<TrialReceptionist> {
  const opened = await openReceptionistRuntime({
    home: deps.home,
    slug: deps.slug,
    runtime: deps.runtime,
    registry: deps.registry,
    settings: deps.settings,
    // As a guest hears it, on a call: the knowledge levels a guest reads, and the fillers a call has.
    path: { channelId: TRY_CHANNEL_ID, audience: 'guests', runtimeId: 'try', runtimeAudioRecording: false },
    limits: LOCAL_TALK_LIMITS,
    trial: { persona },
    ...(deps.llm === undefined ? {} : { llm: deps.llm }),
    ...(deps.warn === undefined ? {} : { warn: deps.warn }),
    ...(deps.modelFailed === undefined ? {} : { modelFailed: deps.modelFailed }),
  });
  return {
    host: { begin: (init) => opened.host.begin({ ...init, practice: true }) },
    salt: opened.salt,
    stored: () => storedSound(deps),
    close: () => opened.close(),
  };
}

/** A try-it failure the operations show; the message names the fix and holds nothing anyone said. */
export class TryError extends Error {
  override readonly name = 'TryError';
}

/** How a try-it session started: its id, the receptionist's greeting and how it sounds now. */
export interface TryStarted {
  sessionId: string;
  openingLine?: string;
  sound: SoundState;
}

/** The try-it sessions of a running service, for the `try.*` operations. */
export interface TrySessions {
  start(home: HomePath, input: { slug: Slug }): Promise<TryStarted>;
  say(home: HomePath, input: { sessionId: string; text: string }): Promise<TryTurn & { sound: SoundState }>;
  /** Hangs up; returns what was tried and differs from the settings. */
  end(home: HomePath, input: { sessionId: string }): Promise<{ pending: TuningChange[] }>;
  slugOf(sessionId: string): string | undefined;
  /** Hangs up every session. */
  dispose(): Promise<void>;
}

export interface StoredTryDeps {
  /** The service's open home, opened on first use. */
  runtime(): HomeRuntime;
  registry: Registry;
  settings: Pick<StoredSettingsAccess, 'document'>;
  /** Receives failures, never anything that was said. */
  warn(slug: Slug, error: unknown, message: string): void;
  /** Test seam: the model in place of the stored one. */
  llm?: LlmAdapter;
}

/** How many try-it sessions one receptionist runs at once. */
export const TRY_MAX_SESSIONS = 2;
/** A session nobody spoke in for this long is hung up and released. */
export const TRY_IDLE_MS = 10 * 60 * 1000;

const timers = {
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
};

interface Held {
  slug: Slug;
  conversation: TryConversation;
  idle: ReturnType<typeof setTimeout>;
}

export function createStoredTry(deps: StoredTryDeps): TrySessions {
  const held = new Map<string, Held>();

  const release = async (sessionId: string): Promise<TuningChange[]> => {
    const found = held.get(sessionId);
    if (found === undefined) return [];
    held.delete(sessionId);
    clearTimeout(found.idle);
    const pending = await found.conversation.pending().catch(() => []);
    await found.conversation.end().catch((error) => deps.warn(found.slug, error, 'a try-it session did not close'));
    return pending;
  };
  const idleTimer = (sessionId: string) => {
    const timer = setTimeout(() => void release(sessionId), TRY_IDLE_MS);
    timer.unref?.();
    return timer;
  };
  const owner = (sessionId: string): Held => {
    const found = held.get(sessionId);
    if (found === undefined) throw new TryError('no open try-it session with that id; start one with try.start');
    clearTimeout(found.idle);
    found.idle = idleTimer(sessionId);
    return found;
  };

  return {
    async start(home, { slug }) {
      const row = await deps.runtime().access.receptionist(slug);
      if (row === undefined) throw new TryError(`No receptionist ${slug}; see cardea receptionist list.`);
      if (row.state !== 'ready') throw new TryError(`${slug} is ${row.state}; run cardea doctor.`);
      if ([...held.values()].filter((entry) => entry.slug === slug).length >= TRY_MAX_SESSIONS) {
        throw new TryError(`two try-it sessions are already open for ${slug}; end one before starting another`);
      }
      let conversation: TryConversation;
      try {
        conversation = await startTryConversation({
          slug,
          timers,
          open: (persona) =>
            openTrialReceptionist(
              {
                home,
                slug,
                runtime: deps.runtime(),
                registry: deps.registry,
                settings: deps.settings,
                ...(deps.llm === undefined ? {} : { llm: deps.llm }),
                warn: (error, message) => deps.warn(slug, error, message),
              },
              persona,
            ),
        });
      } catch (error) {
        if (!(error instanceof ReceptionistNotReadyError)) throw error;
        deps.warn(slug, error, 'a try-it conversation could not start');
        throw new TryError(
          `${slug} cannot take a conversation yet: its model or its screening rules are not set up. ` +
            'Run the setup wizard for it, or cardea doctor to see what is missing.',
        );
      }
      const sessionId = `try-${randomUUID()}`;
      held.set(sessionId, { slug, conversation, idle: idleTimer(sessionId) });
      return {
        sessionId,
        ...(conversation.openingLine === undefined ? {} : { openingLine: conversation.openingLine }),
        sound: conversation.state(),
      };
    },
    async say(_home, { sessionId, text }) {
      const found = owner(sessionId);
      const turn = await found.conversation.say(text);
      return { ...turn, sound: found.conversation.state() };
    },
    async end(_home, { sessionId }) {
      owner(sessionId);
      return { pending: await release(sessionId) };
    },
    slugOf: (sessionId) => held.get(sessionId)?.slug,
    async dispose() {
      await Promise.all([...held.keys()].map((sessionId) => release(sessionId)));
    },
  };
}
