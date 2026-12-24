import { firstNumberLimits } from '@cardea/conversation';
import {
  PHONE_SIP_ID,
  SIP_PASSWORD,
  SIP_USERNAME,
  SipSettingsSchema,
  sipChannel,
} from '../adapters/channel/phone-sip/descriptor.js';
import { LiveKitSettingsSchema, SPEECH_KEY_SECRET } from '../adapters/voice-runtime/livekit/descriptor.js';
import { DEFAULT_SIGNAL_PORT } from '../adapters/voice-runtime/livekit/local.js';
import { phoneRooms } from '../adapters/voice-runtime/livekit/phone.js';
import { readLineAssistant } from '../assistants/store.js';
import type { VoiceMissing } from '../channels/local/types.js';
import { LIVEKIT_START_HOOK, livekitStartHook, type VoiceReceptionist } from '../channels/local/voice-start-hook.js';
import { TALK_LIMITS } from '../operations/interactive/talk.js';
import { voiceServerBinary } from '../operations/interactive/talk-voice.js';
import { forwardTargetsFrom } from '../phone/forward-targets.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openReceptionistRuntime, type ReceptionistRuntimeDeps } from './receptionist-runtime.js';
import type { StartHook } from './start-hooks.js';

type VoiceDeps = Pick<ReceptionistRuntimeDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings' | 'live' | 'warn'>;

export interface StoredVoice extends VoiceReceptionist {
  close(): Promise<void>;
}

/**
 * What local voice still needs for a receptionist (PANT-3415), checked in the order `openStoredVoice`
 * checks; `not_running` when all of it is there and this service did not start it. Reads no key.
 */
export async function voiceMissing(
  deps: Pick<VoiceDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings'>,
): Promise<VoiceMissing> {
  const { home, slug, runtime, registry } = deps;
  const adapter = registry.get(LIVEKIT_START_HOOK);
  if (!adapter) return 'voice_runtime';
  const choice = await runtime.choose(slug, 'voice_runtime');
  if (choice?.adapterId !== adapter.id) {
    const doc = await readReceptionistFile(home, slug, (store) => deps.settings.document(store));
    const block = doc.response_rules?.local_voice as Record<string, unknown> | undefined;
    if (block?.version !== 1 || block.enabled !== true || block.adapter !== adapter.id) return 'voice_runtime';
  }
  if ((await runtime.access.receptionist(slug))?.state !== 'ready') return 'receptionist';
  if (!(await runtime.access.secretsFor(slug, adapter).get(SPEECH_KEY_SECRET))) return 'speech_key';
  return 'not_running';
}

/**
 * Phone service can own the active runtime while browser voice has its own wizard block. With `trial` the
 * receptionist is opened for a spoken try-it conversation (PANT-3007): no memory read or written, nothing recorded
 * or stored.
 */
export async function openStoredVoice(
  deps: VoiceDeps,
  signal?: AbortSignal,
  trial?: ReceptionistRuntimeDeps['trial'],
): Promise<StoredVoice | undefined> {
  const { home, slug, runtime, registry } = deps;
  const adapter = registry.get(LIVEKIT_START_HOOK);
  if (!adapter) return;
  const choice = await runtime.choose(slug, 'voice_runtime');
  let raw: unknown;
  if (choice?.adapterId === adapter.id) raw = choice.settings;
  else {
    const doc = await readReceptionistFile(home, slug, (store) => deps.settings.document(store));
    const block = doc.response_rules?.local_voice as Record<string, unknown> | undefined;
    if (block?.version !== 1 || block.enabled !== true || block.adapter !== adapter.id) return;
    raw = block.settings;
  }
  const settings = LiveKitSettingsSchema.parse(raw);
  const row = await runtime.access.receptionist(slug);
  if (row?.state !== 'ready') throw new Error(`${slug} is not ready. Run cardea doctor.`);
  const speechKey = (await runtime.access.secretsFor(slug, adapter).get(SPEECH_KEY_SECRET))?.reveal();
  if (!speechKey) throw new Error(`Set up the browser voice key for ${slug} in the setup wizard.`);
  const serverBinary = settings.serverBinary ?? (await voiceServerBinary({}, home, signal ? { signal } : {}));
  const opened = await openReceptionistRuntime({
    ...deps,
    path: {
      channelId: 'channel.local',
      audience: 'operator_only',
      runtimeId: adapter.id,
      runtimeAudioRecording: false,
    },
    limits: TALK_LIMITS,
    extraSecrets: [speechKey],
    ...(trial === undefined ? {} : { trial }),
  });
  let labels = new Map<string, string>();
  let sip: Awaited<ReturnType<typeof openSipLine>>;
  try {
    sip = await openSipLine(deps, adapter.id, speechKey);
  } catch (error) {
    await opened.close();
    throw error;
  }
  return {
    slug,
    phone: phoneRooms(runtime, slug),
    ...(sip ? { sip: sip.sip } : {}),
    settings,
    serverBinary,
    speechKey,
    salt: opened.salt,
    host: {
      async begin(init) {
        const current = await runtime.access.receptionist(slug);
        if (current?.state !== 'ready' || current.id !== row.id) throw new Error('Voice receptionist unavailable');
        labels = new Map((await opened.screening()).forwardTargets.map(({ id, label }) => [id, label]));
        return opened.host.begin(init);
      },
    },
    labelOf: (id) => labels.get(id),
    close: async () => {
      await sip?.close();
      await opened.close();
    },
  };
}

/**
 * The receptionist's SIP trunk line, when its channel is one (PANT-3025): its callers are guests on the phone
 * path, under the first-number limits, on this LiveKit pair.
 */
async function openSipLine(deps: VoiceDeps, runtimeId: string, speechKey: string) {
  const { home, slug, runtime, registry } = deps;
  const choice = await runtime.choose(slug, 'channel');
  const adapter = choice?.adapterId === PHONE_SIP_ID ? registry.get(PHONE_SIP_ID) : undefined;
  if (!choice || !adapter) return undefined;
  const settings = SipSettingsSchema.parse(choice.settings ?? {});
  const secrets = runtime.access.secretsFor(slug, adapter);
  const username = (await secrets.get(SIP_USERNAME))?.reveal();
  const password = (await secrets.get(SIP_PASSWORD))?.reveal();
  if (!username || !password) throw new Error(`Set up the SIP trunk credentials for ${slug} in the setup wizard.`);
  const channel = sipChannel(settings, username, password, slug);
  const opened = await openReceptionistRuntime({
    ...deps,
    path: {
      channelId: PHONE_SIP_ID,
      audience: 'guests',
      runtimeId,
      runtimeAudioRecording: false,
      // The assistant the line names, read per call (PANT-3337, D108).
      assistant: () => readLineAssistant(home, slug),
    },
    limits: firstNumberLimits,
    extraSecrets: [speechKey, password],
  });
  let labels = new Map<string, string>();
  return {
    sip: {
      line: channel.line,
      bridge: channel.bridge,
      salt: opened.salt,
      targets: forwardTargetsFrom(() => opened.screening()),
      host: {
        async begin(init) {
          labels = new Map((await opened.screening()).forwardTargets.map(({ id, label }) => [id, label]));
          return opened.host.begin(init);
        },
      },
      labelOf: (id: string) => labels.get(id),
    } satisfies NonNullable<VoiceReceptionist['sip']>,
    close: async () => {
      await channel.line.close();
      await opened.close();
    },
  };
}

export interface VoiceOptions {
  announce?(slug: string, link: string): void;
  workerScript?: string;
  basePort?: number;
}

/** A failed voice setup must not take down another receptionist or the phone listener. */
export function storedVoiceHook(
  slugs: Slug[],
  open: (slug: Slug) => Promise<StoredVoice | undefined>,
  ready: Set<string>,
  opts: VoiceOptions = {},
): StartHook {
  const stops: Array<() => Promise<void>> = [];
  return {
    name: LIVEKIT_START_HOOK,
    async start(ctx) {
      for (const slug of slugs) {
        try {
          const desk = await open(slug);
          if (!desk) continue;
          const hook = livekitStartHook({
            basePort: (opts.basePort ?? DEFAULT_SIGNAL_PORT) + 3 * stops.length,
            receptionists: async () => [desk],
            announce(name, link) {
              opts.announce?.(name, link);
              ready.add(name);
            },
            onEnded: (name) => ready.delete(name),
            ...(opts.workerScript ? { worker: { workerScript: opts.workerScript } } : {}),
          });
          try {
            await hook.start(ctx);
          } catch (error) {
            await desk.close();
            throw error;
          }
          stops.push(async () => {
            ready.delete(slug);
            await hook.stop().finally(() => desk.close());
          });
        } catch (err) {
          ctx.log.warn({ slug, err }, 'local voice unavailable; check the browser voice settings');
        }
      }
    },
    async stop() {
      await Promise.all(stops.splice(0).map((stop) => stop()));
    },
  };
}
