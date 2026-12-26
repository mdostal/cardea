// The speech adapter a voice sample is spoken with (PANT-2918). It is built the way the resolver builds
// one, through the adapter's own descriptor and the receptionist's own secrets handle, with the
// settings the sample asks for. The key is the receptionist's (or the install default) for that speech
// adapter; where none is set, the key of the receptionist's model of the same provider stands in, as
// the setup wizard offers to copy it. No key is ever taken as an argument, returned or logged.
import {
  type AdapterDescriptor,
  createScope,
  type ScopedSecrets,
  type Secret,
  type TtsAdapter,
} from '@cardea/conversation';
import { LLM_KEY_SECRET } from '../adapters/llm/descriptor-common.js';
import { TTS_GOOGLE_ID } from '../adapters/tts/google.js';
import { TTS_OPENAI_ID } from '../adapters/tts/openai.js';
import type { CharacterVoice } from '../character/format.js';
import { formatVoiceInstructions, ttsAdapterIdForProvider } from '../character/voice.js';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import type { AdapterMechanism } from './main.js';

/** The model adapter whose key a speech adapter of the same provider may use. */
const MODEL_OF: Readonly<Record<string, string>> = Object.freeze({
  [TTS_GOOGLE_ID]: 'llm.google',
  [TTS_OPENAI_ID]: 'llm.openai',
});

/** A refusal whose message is fixed text: no key, no provider text. */
export class SampleSpeakerError extends Error {
  override name = 'SampleSpeakerError';
}

/** The model adapter whose key a speech adapter may use when it has none of its own, if there is one. */
export function modelKeyAdapterOf(adapterId: string): string | undefined {
  return MODEL_OF[adapterId];
}

/** The settings a speech adapter takes for a character's or an assistant's voice, without the empty ones. */
export function voiceSettings(voice: CharacterVoice): Record<string, unknown> {
  const instructions = formatVoiceInstructions(voice.instructions);
  return {
    ...(voice.voice === undefined ? {} : { voice: voice.voice }),
    ...(voice.model === undefined ? {} : { model: voice.model }),
    ...(instructions === undefined ? {} : { instructions }),
  };
}

/**
 * The speech adapter that says `voice` for a conversation in the browser (PANT-3532), or undefined when it cannot
 * be spoken there: this build has no such adapter, its key is missing, it refuses the voice, or it gives no WAV.
 */
export async function openTalkVoice(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
  voice: CharacterVoice,
): Promise<TtsAdapter | undefined> {
  const adapterId = ttsAdapterIdForProvider(voice.provider) ?? TTS_GOOGLE_ID;
  const descriptor = mechanism.registry.get(adapterId);
  if (descriptor?.capability !== 'tts') return undefined;
  const runtime = mechanism.open(home);
  try {
    const model = mechanism.registry.get(MODEL_OF[adapterId] ?? '');
    const held = withModelKey(
      runtime.access.secretsFor(slug, descriptor),
      model === undefined ? undefined : runtime.access.secretsFor(slug, model),
    );
    for (const secret of descriptor.secrets) {
      // An adapter may be made without its key and fail only on its first word.
      if (secret.required && (await held.get(secret.name)) === undefined) return undefined;
    }
  } finally {
    await runtime.close();
  }
  try {
    const speaker = await openSampleSpeaker(mechanism, home, slug, adapterId, voiceSettings(voice));
    return speaker.formats.includes('wav') ? speaker : undefined;
  } catch (error) {
    if (error instanceof SampleSpeakerError) return undefined;
    throw error;
  }
}

const readOnly = (): Promise<never> => Promise.reject(new Error('a voice sample cannot change a secret'));

/** Reads `name` from `own`, then from `fallback` for the API key only; never throws for a missing one. */
function withModelKey(own: ScopedSecrets, fallback: ScopedSecrets | undefined): ScopedSecrets {
  const quietly = async (secrets: ScopedSecrets | undefined, name: string): Promise<Secret | undefined> => {
    try {
      return await secrets?.get(name);
    } catch {
      return undefined;
    }
  };
  return Object.freeze({
    async get(name: string) {
      const value = await own.get(name);
      if (value !== undefined || name !== LLM_KEY_SECRET) return value;
      return quietly(fallback, name);
    },
    set: readOnly,
    delete: readOnly,
  });
}

/**
 * Builds the speech adapter `adapterId` for receptionist `slug` with `settings`. Throws
 * `SampleSpeakerError` when the build has no such speech adapter or it refuses the settings.
 */
export async function openSampleSpeaker(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
  adapterId: string,
  settings: Record<string, unknown>,
): Promise<TtsAdapter> {
  const descriptor = mechanism.registry.get(adapterId) as AdapterDescriptor<string> | undefined;
  if (descriptor?.capability !== 'tts') throw new SampleSpeakerError('This build has no such speech adapter.');
  const parsed = descriptor.settingsSchema.safeParse(settings);
  if (!parsed.success) throw new SampleSpeakerError('The speech adapter does not take that model or voice.');
  const runtime = mechanism.open(home);
  try {
    const scope = await runtime.access.scopeFor(slug, descriptor);
    const modelId = MODEL_OF[adapterId];
    const model = modelId === undefined ? undefined : mechanism.registry.get(modelId);
    const fallback = model === undefined ? undefined : runtime.access.secretsFor(slug, model);
    const sampleScope = createScope({
      id: scope.id,
      displayName: scope.displayName,
      dir: scope.dir,
      secrets: withModelKey(scope.secrets, fallback),
    });
    // `create` reads the key once, so the adapter keeps working after the home is closed.
    return (await descriptor.create(sampleScope, parsed.data)) as TtsAdapter;
  } finally {
    await runtime.close();
  }
}
