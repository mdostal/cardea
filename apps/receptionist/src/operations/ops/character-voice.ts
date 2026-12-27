// Hearing a voice before choosing it (PANT-2918, D27, D41): `character.voices` lists the voices a
// speech adapter documents, and `character.sample` has one of them say a short line, by default the
// receptionist's opening line in its character's name. Neither changes a setting; choosing a voice stays
// the character's `voice` (cardea character import) or the tts settings (cardea settings wizard).
//
// D41: `character.sample` is not in the approval_required class. It changes no setting, no rule and no
// adapter, and enters no secret; it only spends the operator's own provider credits on one capped line
// and writes a cache file in the receptionist's directory. It therefore needs the `write` scope, so a
// read-only token, the default read-only MCP server and `read` API tokens cannot spend credits, and each
// call writes an `operation_executed` audit row (mutates: true).
import { type AdapterDescriptor, SPEECH_FORMATS, TtsError } from '@cardea/conversation';
import { z } from 'zod';
import { GOOGLE_SPEECH_MODELS, googleSpeech, TTS_GOOGLE_ID } from '../../adapters/tts/google.js';
import { openaiSpeech, TTS_OPENAI_ID } from '../../adapters/tts/openai.js';
import { voicesOf } from '../../adapters/tts/voices.js';
import { TTS_XAI_ID, xaiSpeech } from '../../adapters/tts/xai.js';
import { CHARACTER_CAPS } from '../../character/format.js';
import { meetingSpeakingName } from '../../character/meeting-name.js';
import { type InstalledCharacter, readInstalledCharacter } from '../../character/store.js';
import { formatVoiceInstructions, ttsAdapterIdForProvider } from '../../character/voice.js';
import { makeVoiceSample, sampleText, VOICE_SAMPLE_MAX_CHARS } from '../../character/voice-sample.js';
import { untrusted } from '../../control/untrusted.js';
import { DEFAULT_MEETING_OPENING_LINE, renderOpeningLine } from '../../meetings/behaviour/lines.js';
import type { Slug } from '../../store/slug.js';
import { RefusedOperationError } from '../registry.js';
import type { Operation, OperationContext } from '../types.js';
import { slugField } from './fields.js';

/** The speech adapters of this build, used when the process has no adapter registry (a stub). */
const BUILT_IN: Readonly<Record<string, AdapterDescriptor<string>>> = Object.freeze({
  [TTS_GOOGLE_ID]: googleSpeech,
  [TTS_OPENAI_ID]: openaiSpeech,
  [TTS_XAI_ID]: xaiSpeech,
});

/** The largest sample answer: a 300-character line of WAV, base64 in a data URL, with room to spare. */
const SAMPLE_OUTPUT_BYTE_CAP = 4 * 1024 * 1024;

const providerField = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[a-z][a-z0-9.-]*$/i, 'provider must be a speech adapter id such as tts.google');
const voiceField = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/, 'voice must be a voice name such as Puck or alloy');
const modelField = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'model must be a model name such as gemini-2.5-flash-preview-tts');

function registryOf(ctx: OperationContext) {
  return (id: string): AdapterDescriptor<string> | undefined => ctx.services.wizard?.registry.get(id) ?? BUILT_IN[id];
}

/** The speech adapters that document a voice list, in this build. */
function listingProviders(ctx: OperationContext): string[] {
  const registry = ctx.services.wizard?.registry;
  const ids = registry ? registry.byCapability('tts').map((d) => d.id) : Object.keys(BUILT_IN);
  const get = registryOf(ctx);
  return ids.filter((id) => voicesOf(get(id)) !== undefined);
}

/** The speech adapter a call means: the one named, else the character's, else Google. */
function adapterFor(provider: string | undefined, characterProvider: string | undefined): string {
  if (provider !== undefined) {
    const id = ttsAdapterIdForProvider(provider);
    if (id === undefined) {
      throw new RefusedOperationError('Unknown speech provider. voices.providers lists the ones of this build.');
    }
    return id;
  }
  return ttsAdapterIdForProvider(characterProvider) ?? TTS_GOOGLE_ID;
}

const voicesInput = z.strictObject({ slug: slugField, provider: providerField.optional() });
const voicesOutput = z.strictObject({
  receptionist: z.string(),
  provider: z.string(),
  /** The speech adapters that have a voice list; `provider` takes any of them. */
  providers: z.array(z.string()),
  voices: z.array(
    z.strictObject({
      name: z.string(),
      /** The provider's short note on how the voice sounds, where it documents one. */
      note: z.string().nullable(),
      /** True for the voice the receptionist's character uses with this provider. */
      current: z.boolean(),
    }),
  ),
  next: z.string(),
});

/** Lists the voices a speech adapter documents, marking the character's own. */
export const characterVoicesOperation: Operation<typeof voicesInput, typeof voicesOutput> = {
  name: 'character.voices',
  description: 'List the voices a speech provider documents, with a short description where it has one.',
  input: voicesInput,
  output: voicesOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, provider }) {
    const voice = readInstalledCharacter(ctx.home, slug)?.manifest.voice;
    const adapterId = adapterFor(provider, voice?.provider);
    const own = ttsAdapterIdForProvider(voice?.provider) ?? TTS_GOOGLE_ID;
    const current = own === adapterId ? voice?.voice?.trim().toLowerCase() : undefined;
    const voices = voicesOf(registryOf(ctx)(adapterId)) ?? [];
    return {
      receptionist: slug,
      provider: adapterId,
      providers: listingProviders(ctx),
      voices: voices.map((v) => ({
        name: v.name,
        note: v.description ?? null,
        current: current !== undefined && v.name.toLowerCase() === current,
      })),
      next:
        voices.length === 0
          ? `${adapterId} has no fixed voice list; name a voice with cardea character sample ${slug} <voice> --provider ${adapterId}`
          : `cardea character sample ${slug} <voice> --provider ${adapterId}`,
    };
  },
};

const sampleInput = z.strictObject({
  slug: slugField,
  voice: voiceField,
  provider: providerField.optional(),
  model: modelField.optional(),
  /** How the voice speaks, for a style not saved yet; '' for none. Absent uses the character's own. */
  instructions: z.string().trim().max(CHARACTER_CAPS.voiceInstructions).optional(),
  /** What to say; the receptionist's opening line when left out. A longer one is refused. */
  text: z
    .string()
    .trim()
    .min(1)
    .max(VOICE_SAMPLE_MAX_CHARS, `text must be at most ${VOICE_SAMPLE_MAX_CHARS} characters`)
    .optional(),
  /** Also return the audio itself, as a data URL; the operator UI plays it. */
  audio: z.boolean().optional(),
});
const sampleOutput = z.strictObject({
  receptionist: z.string(),
  provider: z.string(),
  model: z.string(),
  voice: z.string(),
  /** The line that was spoken; operator text, or the character's name in the opening line. */
  text: untrusted(z.string(), { source: 'operator' }),
  /** True when the default line was longer than the cap and was cut at a word. */
  trimmed: z.boolean(),
  /** True when the sample came from the cache: nothing was sent and nothing was spent. */
  cached: z.boolean(),
  format: z.enum(SPEECH_FORMATS),
  bytes: z.number(),
  /** The cached audio file in the receptionist's directory. */
  file: z.string(),
  audio: z.string().nullable(),
  next: z.string(),
});

/** The receptionist's opening line, said in its character's name. */
async function openingLine(
  ctx: OperationContext,
  slug: Slug,
  character: Pick<InstalledCharacter, 'manifest'> | null,
): Promise<string> {
  const listed = await ctx.services.listReceptionists(ctx.home).catch(() => []);
  const brand = listed.find((r) => r.slug === slug)?.brand ?? slug;
  const shown = await ctx.services.showSettings(ctx.home, slug).catch(() => undefined);
  const row = shown?.ok ? shown.settings.find((s) => s.setting === 'meetings.opening_line') : undefined;
  const template = typeof row?.value === 'string' && row.value !== 'default' ? row.value : DEFAULT_MEETING_OPENING_LINE;
  return renderOpeningLine(template, { receptionistName: meetingSpeakingName(brand, character), answersFor: brand });
}

const TTS_REFUSALS: Readonly<Record<string, string>> = Object.freeze({
  auth: 'No speech key is set for this provider, or the provider rejected it. Run cardea settings wizard <slug> tts.',
  rate_limit: 'The speech provider is rate limiting this key. Try again in a moment.',
  timeout: 'The speech provider did not answer in time. Try again.',
  unavailable: 'The speech provider could not be reached. Try again.',
  refused: 'The speech provider refused the request. Check the model and the voice.',
  invalid_output: 'The speech provider did not answer with audio.',
  too_long: 'The line is longer than this provider takes in one call.',
  empty_text: 'There is no line to say.',
});

/** Has one voice say a short line, cached in the receptionist's directory (D41: see the file header). */
export const characterSampleOperation: Operation<typeof sampleInput, typeof sampleOutput> = {
  name: 'character.sample',
  description:
    "Have one provider voice say a short line, by default the receptionist's opening line, and cache the audio. Uses the operator's own speech key; changes no setting.",
  input: sampleInput,
  output: sampleOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  outputByteCap: SAMPLE_OUTPUT_BYTE_CAP,
  async handler(ctx, { slug, voice, provider, model, instructions: style, text, audio }) {
    const installed = readInstalledCharacter(ctx.home, slug);
    const character = installed?.manifest.voice;
    const adapterId = adapterFor(provider, character?.provider);
    const descriptor = registryOf(ctx)(adapterId);
    if (descriptor === undefined) throw new RefusedOperationError('This build has no such speech adapter.');
    const own = (ttsAdapterIdForProvider(character?.provider) ?? TTS_GOOGLE_ID) === adapterId;
    const instructions = formatVoiceInstructions(style ?? (own ? character?.instructions : undefined));
    const wanted = model ?? (own ? character?.model : undefined);
    const parsed = descriptor.settingsSchema.safeParse({
      voice,
      ...(wanted === undefined ? {} : { model: wanted }),
      ...(instructions === undefined ? {} : { instructions }),
    });
    if (!parsed.success) {
      throw new RefusedOperationError(
        'The speech adapter does not take that model or voice. Run cardea character voices.',
      );
    }
    const settings = parsed.data as Record<string, unknown>;
    const resolvedModel = typeof settings.model === 'string' ? settings.model : GOOGLE_SPEECH_MODELS[0];
    const line = sampleText(text ?? (await openingLine(ctx, slug, installed)));
    if (line.text === '') throw new RefusedOperationError('There is no line to say.');
    const speech = ctx.services.speech;
    let sample: Awaited<ReturnType<typeof makeVoiceSample>>;
    try {
      sample = await makeVoiceSample({
        home: ctx.home,
        slug,
        request: {
          adapterId,
          model: resolvedModel,
          voice,
          ...(instructions === undefined ? {} : { instructions }),
          text: line.text,
        },
        speaker: async () => {
          if (speech === undefined) throw new RefusedOperationError('This process cannot make voice samples.');
          return speech(ctx.home, slug, adapterId, settings);
        },
      });
    } catch (error) {
      if (error instanceof RefusedOperationError) throw error;
      if (error instanceof TtsError) {
        throw new RefusedOperationError(TTS_REFUSALS[error.kind] ?? 'The speech provider gave no sample.');
      }
      if (error instanceof Error && error.name === 'SampleSpeakerError') throw new RefusedOperationError(error.message);
      throw error;
    }
    const mime = sample.format === 'mp3' ? 'audio/mpeg' : 'audio/wav';
    return {
      receptionist: slug,
      provider: adapterId,
      model: resolvedModel,
      voice,
      text: line.text,
      trimmed: line.trimmed,
      cached: sample.cached,
      format: sample.format,
      bytes: sample.audio.byteLength,
      file: sample.file,
      audio: audio === true ? `data:${mime};base64,${Buffer.from(sample.audio).toString('base64')}` : null,
      next:
        own && character !== undefined
          ? `To use ${voice}, set voice.voice in the character's character.yaml and run cardea character import ${slug} --folder <path>`
          : `To use ${voice}, run cardea settings wizard ${slug} tts`,
    };
  },
};

export const CHARACTER_VOICE_OPERATIONS = [characterVoicesOperation, characterSampleOperation] as const;
