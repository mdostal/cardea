// The `cardea start` hook for local voice (s1-livekit-runtime): a running service owns the LiveKit pair of
// every receptionist whose voice runtime is `voice_runtime.livekit`. Each gets its own server and worker
// on loopback (ports `basePort + 3 * i` up, and with `linkPort` its link, talk page and worker health server
// on `linkPort + 3 * i` up), and its one-time talk link is handed to `announce`, never to
// the log: the link carries a token.
import type { LiveKitSettings } from '../../adapters/voice-runtime/livekit/descriptor.js';
import {
  DEFAULT_SIGNAL_PORT,
  type LocalVoice,
  type LocalVoiceOptions,
  startLocalVoice,
} from '../../adapters/voice-runtime/livekit/local.js';
import type { CallOutcome, ConversationHost } from '../../contracts/index.js';
import type { StartHook, BaseStartHookContext as StartHookContext } from '../../core/start-hook-types.js';
import { receptionistVoicePorts } from '../../core/voice-ports.js';

/** One receptionist with local voice configured, opened by the composition root. */
export interface VoiceReceptionist {
  roomVoice?: LocalVoiceOptions['roomVoice'];
  phone?: LocalVoiceOptions['phone'];
  sip?: LocalVoiceOptions['sip'];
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
  /** The first receptionist's worker link port (CARDEA_VOICE_LINK_PORT); the system picks one when absent. */
  linkPort?: number;
  onEnded?(slug: string): void;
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
      const blocks = {
        ...(opts.basePort === undefined ? {} : { basePort: opts.basePort }),
        ...(opts.linkPort === undefined ? {} : { linkPort: opts.linkPort }),
      };
      try {
        for (const [i, r] of receptionists.entries()) {
          const ports = receptionistVoicePorts(blocks, i, DEFAULT_SIGNAL_PORT);
          const voice = await startLocalVoice({
            slug: r.slug,
            phone: r.phone,
            ...(r.sip ? { sip: r.sip } : {}),
            host: r.host,
            ...(r.roomVoice && { roomVoice: r.roomVoice }),
            salt: r.salt,
            settings: r.settings,
            serverBinary: r.serverBinary,
            speechKey: r.speechKey,
            ...(r.labelOf ? { labelOf: r.labelOf } : {}),
            port: ports.signal,
            ...(ports.link === undefined ? {} : { linkPort: ports.link }),
            ...opts.worker,
            // The children's own output stays out of the log: it is not ours to vouch for.
            log: { warn: (fields, msg) => ctx.log.warn({ slug: r.slug, ...fields }, msg) },
            onOutcome: (outcome) => opts.onOutcome?.(r.slug, outcome),
          });
          running.push(voice);
          void voice.ended.then((end) => {
            opts.onEnded?.(r.slug);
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
