// Two fake speech adapters of different shapes (PANT-2785), registered in place of `tts.google` and
// `tts.openai`: the real descriptors' settings, steps and secrets, with a `create` that answers in
// process. Each remembers what it was asked (text, model, voice, style) and answers with a pure tone
// of its own pitch, in a WAV layout of its own, so a test can tell from the line's audio who spoke.
import {
  type AdapterDescriptor,
  type SpeechRequest,
  type TtsAdapter,
  TtsError,
  type TtsErrorKind,
} from '@cardea/conversation';
import { googleSpeech } from '../../src/adapters/tts/google.js';
import { openaiSpeech } from '../../src/adapters/tts/openai.js';
import { LINE_RATE, mulawToLinear } from '../../src/speech/telephone-audio.js';

export interface HeardSpeech {
  adapterId: string;
  text: string;
  model: string;
  voice: string;
  instructions: string | undefined;
}

export interface WavShape {
  rate: number;
  channels: number;
  /** 16-bit integer or 32-bit float samples. */
  float: boolean;
  /** The tone's pitch in hertz. */
  toneHz: number;
}

/** A WAV of `seconds` of a tone, in `shape`. */
export function toneWav(shape: WavShape, seconds: number, level = 0.5): Uint8Array {
  const frames = Math.round(shape.rate * seconds);
  const width = shape.float ? 4 : 2;
  const align = width * shape.channels;
  const out = Buffer.alloc(44 + frames * align);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + frames * align, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(shape.float ? 3 : 1, 20);
  out.writeUInt16LE(shape.channels, 22);
  out.writeUInt32LE(shape.rate, 24);
  out.writeUInt32LE(shape.rate * align, 28);
  out.writeUInt16LE(align, 32);
  out.writeUInt16LE(width * 8, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(frames * align, 40);
  for (let i = 0; i < frames; i++) {
    const value = level * Math.sin((2 * Math.PI * shape.toneHz * i) / shape.rate);
    for (let c = 0; c < shape.channels; c++) {
      const at = 44 + i * align + c * width;
      if (shape.float) out.writeFloatLE(value, at);
      else out.writeInt16LE(Math.round(value * 32767), at);
    }
  }
  return new Uint8Array(out);
}

/** The pitch of 8 kHz mu-law audio, from its zero crossings; 0 for silence. */
export function linePitch(mulaw: Uint8Array): number {
  let crossings = 0;
  let previous = 0;
  for (const byte of mulaw) {
    const value = mulawToLinear(byte);
    if (value !== 0 && previous !== 0 && Math.sign(value) !== Math.sign(previous)) crossings++;
    if (value !== 0) previous = value;
  }
  return crossings / 2 / (mulaw.length / LINE_RATE);
}

/** Google's fake: mono 16-bit at 24 kHz, as Gemini speech gives, at 1 kHz. */
export const GOOGLE_SHAPE: WavShape = { rate: 24000, channels: 1, float: false, toneHz: 1000 };
/** OpenAI's fake: another layout altogether (stereo float at 48 kHz), at 500 Hz. */
export const OPENAI_SHAPE: WavShape = { rate: 48000, channels: 2, float: true, toneHz: 500 };

/** The length of every part's audio: short, so a call is quick. */
export const PART_SECONDS = 0.25;

/** A fake voice that keeps the `TtsAdapter` contract and remembers every request it took. */
export function fakeVoice(
  id: string,
  shape: WavShape,
  settings: { model: string; voice: string; instructions?: string | undefined },
  heard: HeardSpeech[],
  opts: { maxChars?: number; delayMs?: number } = {},
): TtsAdapter {
  const maxChars = opts.maxChars ?? 400;
  const refuse = (kind: TtsErrorKind) => new TtsError(kind, `${id}: ${kind}`);
  return {
    id,
    formats: ['wav'],
    maxChars,
    async speak(req: SpeechRequest) {
      if (req.signal.aborted) throw refuse('cancelled');
      if (req.text.trim() === '') throw refuse('empty_text');
      if (req.text.length > maxChars) throw refuse('too_long');
      if (req.format !== 'wav') throw refuse('unsupported_format');
      heard.push({
        adapterId: id,
        text: req.text,
        model: settings.model,
        voice: settings.voice,
        instructions: req.instructions ?? settings.instructions,
      });
      if (opts.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
      if (req.signal.aborted) throw refuse('cancelled');
      return { format: 'wav', audio: toneWav(shape, PART_SECONDS) };
    },
  };
}

/** `tts.google` and `tts.openai` with fake voices behind their real settings, and what both heard. */
export function fakeSpeechAdapters(): { adapters: AdapterDescriptor<string>[]; heard: HeardSpeech[] } {
  const heard: HeardSpeech[] = [];
  const google: AdapterDescriptor<'tts'> = {
    ...googleSpeech,
    async create(_scope, settings) {
      const parsed = googleSpeech.settingsSchema.parse(settings ?? {}) as {
        model: string;
        voice: string;
        instructions?: string;
      };
      return fakeVoice(googleSpeech.id, GOOGLE_SHAPE, parsed, heard);
    },
  };
  const openai: AdapterDescriptor<'tts'> = {
    ...openaiSpeech,
    async create(_scope, settings) {
      const parsed = openaiSpeech.settingsSchema.parse(settings ?? {}) as {
        model: string;
        voice: string;
        instructions?: string;
      };
      return fakeVoice(openaiSpeech.id, OPENAI_SHAPE, parsed, heard);
    },
  };
  return { adapters: [google, openai], heard };
}
