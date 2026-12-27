// The typed test conversations of a running service (ui-talk-page, PANT-2396): what the Talk page and
// `talk.start` reach. Each receptionist runs on its stored model, rules, memory and recording choice,
// through the same host, guard and limits as a phone call, and on the service's live side: the
// conversation shows in the live list and the event stream and is stored with its events when it ends.
// A forward is simulated. Nothing is opened for a receptionist before its first test conversation.
import type { Registry } from '@cardea/conversation';
import { LOCAL_CHANNEL_ID, LOCAL_TALK_LIMITS, LocalTalkError } from '../channels/local/adapter.js';
import { createLocalTalk, type LocalReceptionist, type LocalTalk } from '../channels/local/service.js';
import type { VoiceHeardBy, VoiceMissing } from '../channels/local/types.js';
import type { CharacterVoice } from '../character/format.js';
import type { HomePath } from '../home/resolve.js';
import { RecordingNotChosenError } from '../recording/index.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import type { LiveSide } from './live-side.js';
import {
  openReceptionistRuntime,
  ReceptionistNotReadyError,
  type StoredSettingsAccess,
} from './receptionist-runtime.js';
import type { TalkVoiceRoute } from './talk-route.js';

export interface StoredTalkDeps {
  /** The service's open home, opened on first use. */
  runtime(): HomeRuntime;
  registry: Registry;
  settings: Pick<StoredSettingsAccess, 'document'>;
  live: LiveSide;
  voiceReady?: ReadonlySet<string>;
  /** Where a voice conversation is held: the local pair or the Google key, in `voice` when one is tried (PANT-3532). */
  voiceRoute?(slug: Slug, voice?: CharacterVoice): Promise<TalkVoiceRoute | undefined>;
  /** What local voice still needs for a receptionist whose voice does not run (PANT-3415). */
  voiceMissing?(slug: Slug): Promise<VoiceMissing>;
  /** Whether the receptionist can talk by voice on its Google key while no local pair runs (PANT-3420). */
  googleReady?(slug: Slug): Promise<boolean>;
  /** Whose speech service hears a running local voice; OpenAI when not handed (PANT-3460). */
  localHeardBy?(slug: Slug): Promise<VoiceHeardBy>;
  /** Receives failures, never anything that was said. */
  warn(slug: Slug, error: unknown, message: string): void;
}

const timers = {
  setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
  clearInterval: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export function createStoredTalk(deps: StoredTalkDeps): LocalTalk {
  /** A receptionist that cannot take a conversation yet says so in fixed text, with the fix; why goes to the log. */
  const refusal = (slug: Slug, error: unknown): unknown => {
    if (error instanceof RecordingNotChosenError) return new LocalTalkError(error.message);
    if (!(error instanceof ReceptionistNotReadyError)) return error;
    deps.warn(slug, error, 'a test conversation could not start');
    return new LocalTalkError(
      `${slug} cannot take a conversation yet: its model or its screening rules are not set up. ` +
        'Run the setup wizard for it, or cardea doctor to see what is missing.',
    );
  };

  const readyRow = async (slug: Slug) => {
    const row = await deps.runtime().access.receptionist(slug);
    if (row === undefined) throw new LocalTalkError(`No receptionist ${slug}; see cardea receptionist list.`);
    if (row.state !== 'ready') throw new LocalTalkError(`${slug} is ${row.state}; run cardea doctor.`);
    return row;
  };

  const talk = createLocalTalk({
    timers,
    async receptionist(home: HomePath, slug: Slug): Promise<LocalReceptionist> {
      const { id } = await readyRow(slug);
      const opened = await openReceptionistRuntime({
        home,
        slug,
        runtime: deps.runtime(),
        registry: deps.registry,
        settings: deps.settings,
        path: { channelId: LOCAL_CHANNEL_ID, channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false },
        limits: LOCAL_TALK_LIMITS,
        warn: (error, message) => deps.warn(slug, error, message),
        live: deps.live,
      });
      // Read again as each conversation starts, so a changed forward target shows its label.
      let labels = new Map<string, string>();
      return {
        host: {
          async begin(init) {
            try {
              // A receptionist that was blocked or is being removed takes no new conversation.
              await readyRow(slug);
              const { forwardTargets } = await opened.screening();
              labels = new Map(forwardTargets.map(({ id: target, label }) => [target, label]));
              return await opened.host.begin({ ...init, practice: true });
            } catch (error) {
              throw refusal(slug, error);
            }
          },
        },
        salt: opened.salt,
        labelOf: (targetId) => labels.get(targetId),
        get voiceConfigured() {
          return deps.voiceReady?.has(slug) ?? false;
        },
        stale: async () => (await deps.runtime().access.receptionist(slug))?.id !== id,
        close: () => opened.close(),
      };
    },
  });
  const heardBy = async (slug: Slug, voice?: CharacterVoice): Promise<VoiceHeardBy | undefined> => {
    const route = deps.voiceRoute === undefined ? undefined : await deps.voiceRoute(slug, voice);
    if (deps.voiceRoute !== undefined && route !== 'pair') return route;
    if (deps.voiceReady?.has(slug)) return (await deps.localHeardBy?.(slug)) ?? 'openai';
    return (await deps.googleReady?.(slug)) ? 'google' : undefined;
  };
  return Object.assign(talk, {
    voiceConfigured: async (_home: HomePath, slug: Slug, voice?: CharacterVoice): Promise<boolean> =>
      (await heardBy(slug, voice)) !== undefined,
    voiceHeardBy: (_home: HomePath, slug: Slug, voice?: CharacterVoice) => heardBy(slug, voice),
    async voiceMissing(_home: HomePath, slug: Slug): Promise<VoiceMissing | undefined> {
      if (deps.voiceReady?.has(slug)) return undefined;
      try {
        return (await deps.voiceMissing?.(slug)) ?? 'voice_runtime';
      } catch (error) {
        deps.warn(slug, error, 'could not check the local voice setup');
        return undefined;
      }
    },
  });
}
