// The `cardea start` hook for local voice (s1-livekit-runtime): a running service owns the LiveKit pair of
// every receptionist whose voice runtime is `voice_runtime.livekit`. Each gets its own server and worker
// on loopback (ports `basePort + 3 * i` up), and its one-time talk link is handed to `announce`, never to
// the log: the link carries a token.
//
// The composition root supplies `receptionists`, which opens each configured receptionist with its host,
// salt, settings and speech key. `core/stored-talk.ts` builds that host for typed conversations; until
// the same is done for voice this hook is not in `startHooks`, and `talk.voice` answers that none is set up. The
// line to add then is `livekitStartHook({ receptionists, announce })`.

import type { LiveKitSettings } from '../../adapters/voice-runtime/livekit/descriptor.js';
import {
  DEFAULT_SIGNAL_PORT,
  type LocalVoice,
  type LocalVoiceOptions,
  startLocalVoice,
} from '../../adapters/voice-runtime/livekit/local.js';
import type { CallOutcome, ConversationHost } from '../../contracts/index.js';
import type { StartHook, BaseStartHookContext as StartHookContext } from '../../core/start-hook-types.js';

/** One receptionist with local voice configured, opened by the composition root. */
export interface VoiceReceptionist {
  slug: string;
  host: ConversationHost;
  salt: string;
  settings: LiveKitSettings;
  /** The livekit-server to run: the `serverBinary` setting or the pinned one under the home. */
  serverBinary: string;
  speechKey: string;
  labelOf?(targetId: string): string | undefined;
}

export interface LiveKitStartHookOptions {
  receptionists(ctx: StartHookContext): Promise<readonly VoiceReceptionist[]>;
  /** Shows the operator a receptionist's talk link (the terminal `cardea start` runs in). */
  announce(slug: string, link: string): void;
  basePort?: number;
  onOutcome?(slug: string, outcome: CallOutcome): void;
  /** For tests: the worker's script and Node binary. */
  worker?: Pick<LocalVoiceOptions, 'workerScript' | 'nodeBinary'>;
}

export const LIVEKIT_START_HOOK = 'voice_runtime.livekit';

export function livekitStartHook(opts: LiveKitStartHookOptions): StartHook {
  const running: LocalVoice[] = [];
  const stop = async (): Promise<void> => {
    for (const voice of running.splice(0).reverse()) await voice.stop();
  };
  return {
    name: LIVEKIT_START_HOOK,
    async start(ctx) {
      const receptionists = await opts.receptionists(ctx);
      const basePort = opts.basePort ?? DEFAULT_SIGNAL_PORT;
      try {
        for (const [i, r] of receptionists.entries()) {
          const voice = await startLocalVoice({
            slug: r.slug,
            host: r.host,
            salt: r.salt,
            settings: r.settings,
            serverBinary: r.serverBinary,
            speechKey: r.speechKey,
            ...(r.labelOf ? { labelOf: r.labelOf } : {}),
            port: basePort + 3 * i,
            ...opts.worker,
            // The children's own output stays out of the log: it is not ours to vouch for.
            log: { warn: (fields, msg) => ctx.log.warn({ slug: r.slug, ...fields }, msg) },
            onOutcome: (outcome) => opts.onOutcome?.(r.slug, outcome),
          });
          running.push(voice);
          void voice.ended.then((end) => {
            if (end.reason === 'crashed') ctx.log.error({ slug: r.slug }, `local voice stopped: ${end.message}`);
          });
          ctx.log.info({ slug: r.slug }, 'local voice is ready');
          opts.announce(r.slug, voice.link());
        }
      } catch (error) {
        await stop();
        throw error;
      }
    },
    stop,
  };
}
