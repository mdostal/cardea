// The speech adapter a voice sample is spoken with (PANT-2918). It is built the way the resolver builds
// one, through the adapter's own descriptor and the receptionist's own secrets handle, with the
// settings the sample asks for. The key is the receptionist's (or the install default) for that speech
// adapter; where none is set, the key of the receptionist's model of the same provider stands in
// (`model-key.ts`). No key is ever taken as an argument, returned or logged.
import type { AdapterDescriptor, TtsAdapter } from '@cardea/conversation';
import { TTS_GOOGLE_ID } from '../adapters/tts/google.js';
import { TTS_OPENAI_COMPATIBLE_ID } from '../adapters/tts/openai-compatible.js';
import {
  ACCOUNT_VOICES_TIMEOUT_MS,
  listsAccountVoices,
  type TtsVoice,
  type TtsVoiceList,
} from '../adapters/tts/voices.js';
import type { CharacterVoice } from '../character/format.js';
import { formatVoiceInstructions, ttsAdapterIdForProvider } from '../character/voice.js';
import type { HomePath } from '../home/resolve.js';
import type { Slug } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';
import type { AdapterMechanism } from './main.js';

/** A refusal whose message is fixed text: no key, no provider text. */
export class SampleSpeakerError extends Error {
  override name = 'SampleSpeakerError';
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
    const held = runtime.access.secretsFor(slug, descriptor);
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
  const runtime = mechanism.open(home);
  try {
    const parsed = descriptor.settingsSchema.safeParse(await withStoredAddress(runtime, slug, adapterId, settings));
    if (!parsed.success) throw new SampleSpeakerError('The speech adapter does not take that model or voice.');
    const scope = await runtime.access.scopeFor(slug, descriptor);
    // `create` reads the key once, so the adapter keeps working after the home is closed.
    return (await descriptor.create(scope, parsed.data)) as TtsAdapter;
  } finally {
    await runtime.close();
  }
}

/**
 * A speech server's sample goes to the address the receptionist stored for it (PANT-3533); a sample never
 * names an address of its own. Other adapters' settings are the sample's alone.
 */
async function withStoredAddress(
  runtime: Pick<HomeRuntime, 'choose'>,
  slug: Slug,
  adapterId: string,
  settings: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (adapterId !== TTS_OPENAI_COMPATIBLE_ID) return settings;
  const choice = await Promise.resolve()
    .then(() => runtime.choose(slug, 'tts'))
    .catch(() => null);
  const stored = choice?.adapterId === adapterId ? (choice.settings as { baseUrl?: unknown } | null) : null;
  if (typeof stored?.baseUrl !== 'string') {
    throw new SampleSpeakerError('Set up the speech server first: cardea settings wizard <slug> tts.');
  }
  return { ...settings, baseUrl: stored.baseUrl };
}

/**
 * The voices one speech adapter lists for the receptionist's account (PANT-3533): its own voices, cloned
 * ones included, read with the receptionist's own key and, for a speech server, its stored address.
 * Undefined when the adapter asks no provider. The list is outside text; the caller marks it as data.
 */
export async function openAccountVoices(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
  adapterId: string,
): Promise<readonly TtsVoice[] | undefined> {
  const descriptor = mechanism.registry.get(adapterId) as (AdapterDescriptor<string> & TtsVoiceList) | undefined;
  if (descriptor?.capability !== 'tts' || !listsAccountVoices(descriptor)) return undefined;
  const runtime = mechanism.open(home);
  try {
    const scope = await runtime.access.scopeFor(slug, descriptor);
    const choice = await Promise.resolve()
      .then(() => runtime.choose(slug, 'tts'))
      .catch(() => null);
    const settings = choice?.adapterId === adapterId ? choice.settings : {};
    return await descriptor.accountVoices(scope, settings, AbortSignal.timeout(ACCOUNT_VOICES_TIMEOUT_MS));
  } finally {
    await runtime.close();
  }
}
