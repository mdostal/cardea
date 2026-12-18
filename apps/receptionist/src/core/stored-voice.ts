import { LiveKitSettingsSchema, SPEECH_KEY_SECRET } from '../adapters/voice-runtime/livekit/descriptor.js';
import { LIVEKIT_START_HOOK, type VoiceReceptionist } from '../channels/local/voice-start-hook.js';
import { TALK_LIMITS } from '../operations/interactive/talk.js';
import { voiceServerBinary } from '../operations/interactive/talk-voice.js';
import { readReceptionistFile } from '../store/receptionist-store.js';
import { openReceptionistRuntime, type ReceptionistRuntimeDeps } from './receptionist-runtime.js';

type VoiceDeps = Pick<ReceptionistRuntimeDeps, 'home' | 'slug' | 'runtime' | 'registry' | 'settings' | 'live' | 'warn'>;

export interface StoredVoice extends VoiceReceptionist {
  close(): Promise<void>;
}

/** Phone service can own the active runtime while browser voice has its own wizard block. */
export async function openStoredVoice(deps: VoiceDeps, signal?: AbortSignal): Promise<StoredVoice | undefined> {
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
  });
  let labels = new Map<string, string>();
  return {
    slug,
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
    close: () => opened.close(),
  };
}
