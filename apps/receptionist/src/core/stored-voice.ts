import { firstNumberLimits } from '@cardea/conversation';
import {
  PHONE_SIP_ID,
  SIP_PASSWORD,
  SIP_USERNAME,
  SipSettingsSchema,
  sipChannel,
} from '../adapters/channel/phone-sip/descriptor.js';
import { TTS_OPENAI_ID } from '../adapters/tts/openai.js';
import {
  type LiveKitSettings,
  LiveKitSettingsSchema,
  OPENAI_VOICES,
  speechKeyOf,
} from '../adapters/voice-runtime/livekit/descriptor.js';
import { DEFAULT_SIGNAL_PORT } from '../adapters/voice-runtime/livekit/local.js';
import { phoneRooms } from '../adapters/voice-runtime/livekit/phone.js';
import {
  type Fetch,
  LOCAL_SPEECH,
  speechServerReachable,
  unreachableSpeech,
} from '../adapters/voice-runtime/livekit/speech-server.js';
import { roleAudienceOf } from '../assistants/audience.js';
import { assistantPresence } from '../assistants/presence.js';
import { readLineAssistant } from '../assistants/store.js';
import { triedVoice } from '../assistants/tried.js';
import type { VoiceHeardBy, VoiceMissing } from '../channels/local/types.js';
import { LIVEKIT_START_HOOK, livekitStartHook, type VoiceReceptionist } from '../channels/local/voice-start-hook.js';
import type { CharacterVoice } from '../character/format.js';
import { ttsAdapterIdForProvider } from '../character/voice.js';
import type { TriedAssistant } from '../contracts/channel.js';
import { TALK_LIMITS } from '../operations/interactive/talk.js';
import { voiceServerBinary } from '../operations/interactive/talk-voice.js';
import { forwardTargetsFrom } from '../phone/forward-targets.js';
import { byRoute, importLines, lines, markBound, recordCall, withLineId } from '../phone/lines.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { openReceptionistRuntime, type ReceptionistRuntimeDeps } from './receptionist-runtime.js';
import type { StartHook } from './start-hooks.js';
import { receptionistVoicePorts } from './voice-ports.js';

type VoiceDeps = Pick<
  ReceptionistRuntimeDeps,
  'home' | 'slug' | 'runtime' | 'registry' | 'settings' | 'live' | 'warn'
> & {
  /** Asks the speech server of your own whether it answers; the global fetch unless a test hands one. */
  fetch?: Fetch;
};

export interface StoredVoice extends VoiceReceptionist {
  close(): Promise<void>;
}

/**
 * What local voice still needs for a receptionist (PANT-3415), checked in the order `openStoredVoice`
 * checks; `not_running` when all of it is there and this service did not start it. Reads no key.
 */
export async function voiceMissing(
  deps: Pick<VoiceDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings'> & { fetch?: Fetch },
): Promise<VoiceMissing> {
  const { slug, runtime, registry } = deps;
  const adapter = registry.get(LIVEKIT_START_HOOK);
  if (!adapter) return 'voice_runtime';
  const raw = await storedVoiceSettings(deps);
  if (raw === undefined) return 'voice_runtime';
  if ((await runtime.access.receptionist(slug))?.state !== 'ready') return 'receptionist';
  const speechKey = speechKeyOf(raw.settings);
  if (speechKey.required && !(await runtime.access.secretsFor(slug, adapter).get(speechKey.name))) return 'speech_key';
  // A speech server of your own that does not answer is said as such, never replaced by OpenAI (PANT-3460).
  const server = ownSpeechServer(raw.settings);
  if (server !== undefined && !(await speechServerReachable(server, deps.fetch))) return 'speech_server';
  return 'not_running';
}

/**
 * The stored LiveKit settings of the receptionist's browser voice: the voice_runtime choice when it is the
 * LiveKit pair, else the enabled `response_rules.local_voice` block; undefined when neither is there.
 */
export async function storedVoiceSettings(
  deps: Pick<VoiceDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings'>,
): Promise<{ settings: unknown } | undefined> {
  const { home, slug, runtime, registry } = deps;
  const adapter = registry.get(LIVEKIT_START_HOOK);
  if (!adapter) return undefined;
  const choice = await runtime.choose(slug, 'voice_runtime');
  if (choice?.adapterId === adapter.id) return { settings: choice.settings };
  const doc = await readReceptionistFile(home, slug, (store) => deps.settings.document(store));
  const block = doc.response_rules?.local_voice as Record<string, unknown> | undefined;
  if (block?.version !== 1 || block.enabled !== true || block.adapter !== adapter.id) return undefined;
  return { settings: block.settings };
}

/** The address of the speech server of your own the settings choose, or undefined for OpenAI. */
function ownSpeechServer(raw: unknown): string | undefined {
  const parsed = LiveKitSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? speechServerOf(parsed.data) : undefined;
}

/** The voice the local pair speaks for `spec`, or undefined when its speech provider does not have it. */
export function pairVoiceOf(spec: CharacterVoice | undefined, provider: LiveKitSettings['tts']['provider']) {
  if (!spec?.voice) return undefined;
  // Never redirect a private speech server to a cloud provider or send it another provider's voice.
  if (
    spec.provider !== undefined &&
    spec.provider !== provider &&
    !(provider === 'openai' && ttsAdapterIdForProvider(spec.provider) === TTS_OPENAI_ID)
  )
    return undefined;
  if (provider === 'openai' && !OPENAI_VOICES.some((v) => v === spec.voice)) return undefined;
  return { voice: spec.voice, ...(spec.model && { model: spec.model }) };
}

/** The room voice of a stored assistant by its slug, or of one being tried and not saved (PANT-3532). */
export function browserRoomVoice(home: VoiceDeps['home'], slug: string, provider: LiveKitSettings['tts']['provider']) {
  return async (assistant: string | TriedAssistant) =>
    pairVoiceOf(
      typeof assistant === 'string'
        ? (await assistantPresence(home, slug, assistant))?.voice
        : triedVoice(home, assistant),
      provider,
    );
}

/** What the local pair of a receptionist speaks with, for choosing where a conversation is held (PANT-3532). */
export async function storedPairSpeech(
  deps: Pick<VoiceDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings'>,
): Promise<{ provider: LiveKitSettings['tts']['provider']; ownServer: boolean } | undefined> {
  const raw = await storedVoiceSettings(deps);
  const parsed = raw === undefined ? undefined : LiveKitSettingsSchema.safeParse(raw.settings ?? {});
  if (parsed?.success !== true) return undefined;
  return { provider: parsed.data.tts.provider, ownServer: speechServerOf(parsed.data) !== undefined };
}

function speechServerOf(settings: LiveKitSettings): string | undefined {
  return settings.stt.provider === LOCAL_SPEECH ? (settings.speechServer?.baseUrl ?? undefined) : undefined;
}

/** Whose service hears the receptionist's running local voice: OpenAI, or the operator's own speech server. */
export async function storedVoiceHeardBy(
  deps: Pick<VoiceDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings'>,
): Promise<VoiceHeardBy> {
  const raw = await storedVoiceSettings(deps);
  return raw !== undefined && ownSpeechServer(raw.settings) !== undefined ? 'own_server' : 'openai';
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
  const raw = await storedVoiceSettings(deps);
  if (raw === undefined) return;
  const settings = LiveKitSettingsSchema.parse(raw.settings);
  const row = await runtime.access.receptionist(slug);
  if (row?.state !== 'ready') throw new Error(`${slug} is not ready. Run cardea doctor.`);
  const keyName = speechKeyOf(settings);
  // A speech server of your own may need no key; OpenAI always does (PANT-3460).
  const speechKey = (await runtime.access.secretsFor(slug, adapter).get(keyName.name))?.reveal() ?? '';
  if (keyName.required && !speechKey) throw new Error(`Set up the browser voice key for ${slug} in the setup wizard.`);
  const server = speechServerOf(settings);
  // Never fall back to OpenAI: an unreachable server of your own keeps the voice off and says why.
  if (server !== undefined && !(await speechServerReachable(server, deps.fetch)))
    throw new Error(unreachableSpeech(server));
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
    extraSecrets: speechKey ? [speechKey] : [],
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
    roomVoice: browserRoomVoice(home, slug, settings.tts.provider),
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
  await importLines(home);
  const trunkLines = async () =>
    (await lines(home)).filter(
      (l) => l.account === slug && l.channel === PHONE_SIP_ID && settings.numbers.includes(l.number),
    );
  const openFor = (target: Slug, route?: string) =>
    openReceptionistRuntime({
      ...deps,
      slug: target,
      path: {
        channelId: PHONE_SIP_ID,
        audience: 'guests',
        runtimeId,
        runtimeAudioRecording: false,
        assistant: async () => {
          const line = route ? await byRoute(home, route) : undefined;
          return line?.assistant
            ? { defaultAssistant: line.assistant, allowed: JSON.parse(line.allowed) as string[] }
            : readLineAssistant(home, target);
        },
      },
      limits: firstNumberLimits,
      extraSecrets: speechKey ? [speechKey, password] : [password],
    });
  const destinations = new Map<string, ReturnType<typeof openFor>>();
  const opened = await openFor(slug);
  for (const line of await trunkLines()) await markBound(home, line.route, true);
  let labels = new Map<string, string>();
  return {
    sip: {
      async destination(number) {
        const line = (await trunkLines()).find((l) => l.number === number);
        if (!line?.target || (await roleAudienceOf(home, line.target)) === 'inside')
          throw new Error('No public SIP destination');
        const key = JSON.stringify([line.route, line.target]);
        const pending = destinations.get(key) ?? openFor(line.target, line.route);
        destinations.set(key, pending);
        const current = await pending;
        await recordCall(home, line.route);
        labels = new Map((await current.screening()).forwardTargets.map(({ id, label }) => [id, label]));
        return {
          salt: current.salt,
          host: withLineId(home, current.host),
          targets: forwardTargetsFrom(() => current.screening()),
        };
      },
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
      for (const line of await trunkLines()) await markBound(home, line.route, false);
      for (const pending of destinations.values()) await (await pending).close();
      await opened.close();
    },
  };
}

export interface VoiceOptions {
  announce?(slug: string, link: string): void;
  workerScript?: string;
  /** livekit-server's first signalling port (CARDEA_VOICE_PORT_BASE); 7880 when absent. */
  basePort?: number;
  /** The first worker link port (CARDEA_VOICE_LINK_PORT); the system picks every one when absent. */
  linkPort?: number;
}

/** A failed voice setup must not take down another receptionist or the phone listener. */
export function storedVoiceHook(
  slugs: Slug[],
  open: (slug: Slug) => Promise<StoredVoice | undefined>,
  ready: Set<string>,
  opts: VoiceOptions = {},
): StartHook {
  const stops: Array<() => Promise<void>> = [];
  const portsFor = (index: number) => {
    const blocks = {
      ...(opts.basePort === undefined ? {} : { basePort: opts.basePort }),
      ...(opts.linkPort === undefined ? {} : { linkPort: opts.linkPort }),
    };
    const ports = receptionistVoicePorts(blocks, index, DEFAULT_SIGNAL_PORT);
    return { basePort: ports.signal, ...(ports.link === undefined ? {} : { linkPort: ports.link }) };
  };
  return {
    name: LIVEKIT_START_HOOK,
    async start(ctx) {
      for (const slug of slugs) {
        try {
          const desk = await open(slug);
          if (!desk) continue;
          const hook = livekitStartHook({
            // The receptionists that started take the first blocks; a failed one leaves its ports to the next.
            ...portsFor(stops.length),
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
          ctx.log.warn(
            { slug, err, reason: err instanceof Error ? err.message : String(err) },
            'local voice unavailable; check the browser voice settings',
          );
        }
      }
    },
    async stop() {
      await Promise.all(stops.splice(0).map((stop) => stop()));
    },
  };
}
