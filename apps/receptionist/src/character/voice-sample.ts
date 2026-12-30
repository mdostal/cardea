// Voice samples (PANT-2918): one provider voice saying one short line, so the operator can hear a voice
// before giving it to a character. A sample is cached in the receptionist's own directory, keyed by the
// speech adapter, the voice and a hash of everything that shapes the audio, so asking again costs
// nothing. Making one changes no setting; picking a voice stays the character's or the tts settings'.
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { type SpeechFormat, speechFormatOf, type TtsAdapter } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import { stripControl } from '../screening/config.js';
import { containedReceptionistDir, parseSlug } from '../store/slug.js';

/** The longest line a sample says, in characters. A sample is a taste of a voice, not a reading. */
export const VOICE_SAMPLE_MAX_CHARS = 300;

/** The folder under `<home>/receptionists/<slug>/` that holds the samples. */
export const VOICE_SAMPLE_DIR = 'voice-samples';

/** How long one sample may take, retries included. */
export const VOICE_SAMPLE_TIMEOUT_MS = 30_000;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const FORMATS: readonly SpeechFormat[] = ['mp3', 'wav'];

/** What a sample is made of. Everything here shapes the audio, so all of it is in the cache key. */
export interface VoiceSampleRequest {
  /** The speech adapter, e.g. `tts.google`. */
  adapterId: string;
  model: string;
  voice: string;
  /** The delimited speaking style, when the character has one for this provider. */
  instructions?: string;
  text: string;
}

export interface VoiceSample {
  /** The cached audio file. */
  file: string;
  format: SpeechFormat;
  audio: Uint8Array;
  /** True when it came from the cache and nothing was sent to the provider. */
  cached: boolean;
}

/**
 * The line a sample says: control characters removed, white space made single, and cut at a word
 * boundary to `VOICE_SAMPLE_MAX_CHARS` when longer.
 */
export function sampleText(raw: string): { text: string; trimmed: boolean } {
  const flat = stripControl(raw.replace(/\s+/g, ' ')).trim();
  if (flat.length <= VOICE_SAMPLE_MAX_CHARS) return { text: flat, trimmed: false };
  const cut = flat.slice(0, VOICE_SAMPLE_MAX_CHARS);
  const space = cut.lastIndexOf(' ');
  return { text: (space > VOICE_SAMPLE_MAX_CHARS / 2 ? cut.slice(0, space) : cut).trim(), trimmed: true };
}

/** A stable hash of everything that shapes the audio. */
export function voiceSampleKey(req: VoiceSampleRequest): string {
  return createHash('sha256')
    .update(JSON.stringify([req.adapterId, req.model, req.voice, req.instructions ?? '', req.text]))
    .digest('hex');
}

/** A file-name part made of letters, digits, `_` and `-` only. */
const safePart = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || '_';

/**
 * `<home>/receptionists/<slug>/voice-samples/<provider>/<voice>-<hash>` without its extension, after
 * checking the receptionist's directory exists and is its own.
 */
export function voiceSamplePathBase(home: HomePath, slug: string, req: VoiceSampleRequest): string {
  const parsed = parseSlug(slug);
  if (!parsed.ok) throw new Error(parsed.reason);
  const dir = containedReceptionistDir(home, parsed.slug, { mustExist: true });
  if (!dir.ok) throw new Error(dir.reason);
  const provider = safePart(req.adapterId.replace(/^tts\./, ''));
  return join(dir.dir, VOICE_SAMPLE_DIR, provider, `${safePart(req.voice)}-${voiceSampleKey(req).slice(0, 32)}`);
}

/** A cached sample at `base`, when one is there as a plain file holding audio of its format. */
function cachedSample(base: string, formats = FORMATS): VoiceSample | undefined {
  for (const format of formats) {
    const file = `${base}.${format}`;
    let isFile = false;
    try {
      isFile = lstatSync(file).isFile();
    } catch {
      continue;
    }
    if (!isFile) continue;
    const audio = new Uint8Array(readFileSync(file));
    if (speechFormatOf(audio) === format) return { file, format, audio, cached: true };
  }
  return undefined;
}

/**
 * The newest sample of one voice that is already here as WAV, whatever it says; nothing is sent for it. WAV
 * is what a phone line is made from, so this is the voice as a caller can hear it (PANT-4293).
 */
export function cachedVoiceWav(
  home: HomePath,
  slug: string,
  of: Pick<VoiceSampleRequest, 'adapterId' | 'voice'>,
): VoiceSample | undefined {
  const dir = dirname(voiceSamplePathBase(home, slug, { ...of, model: '', text: '' }));
  if (!existsSync(dir)) return undefined;
  const name = new RegExp(`^${safePart(of.voice)}-[0-9a-f]{32}\\.wav$`);
  return readdirSync(dir)
    .filter((file) => name.test(file))
    .map((file) => ({ file, at: lstatSync(join(dir, file)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .map(({ file }) => cachedSample(join(dir, file.slice(0, -'.wav'.length)), ['wav']))
    .find((sample) => sample !== undefined);
}

/** Writes `audio` next to its final name, then renames it, so a reader never sees half a file. */
function store(base: string, format: SpeechFormat, audio: Uint8Array): string {
  const file = `${base}.${format}`;
  mkdirSync(dirname(base), { recursive: true, mode: DIR_MODE });
  const partial = `${file}.${randomUUID()}.part`;
  try {
    writeFileSync(partial, audio, { mode: FILE_MODE });
    chmodSync(partial, FILE_MODE);
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  return file;
}

/**
 * The sample of `req` for one receptionist: from the cache when it was made before, otherwise spoken
 * by the adapter `speaker` builds and then cached. `speaker` is only called on a cache miss, so a
 * cached sample needs no key and makes no network call.
 */
export async function makeVoiceSample(opts: {
  home: HomePath;
  slug: string;
  request: VoiceSampleRequest;
  speaker: () => Promise<TtsAdapter>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Only this format will do, for what is made from the sample. */
  format?: SpeechFormat;
}): Promise<VoiceSample> {
  const { request } = opts;
  const base = voiceSamplePathBase(opts.home, opts.slug, request);
  const hit = cachedSample(base, opts.format === undefined ? FORMATS : [opts.format]);
  if (hit !== undefined) return hit;
  const tts = await opts.speaker();
  // MP3 is smaller and plays everywhere; a provider that gives WAV only is asked for WAV.
  const format: SpeechFormat = opts.format ?? (tts.formats.includes('mp3') ? 'mp3' : (tts.formats[0] ?? 'wav'));
  const spoken = await tts.speak({
    text: request.text,
    format,
    timeoutMs: opts.timeoutMs ?? VOICE_SAMPLE_TIMEOUT_MS,
    signal: opts.signal ?? new AbortController().signal,
  });
  const file = store(base, spoken.format, spoken.audio);
  return { file, format: spoken.format, audio: spoken.audio, cached: false };
}
