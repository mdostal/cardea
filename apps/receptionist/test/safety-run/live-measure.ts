// The measurements of the Gemini Live pair (PANT-2922, grill L7, L8, L11): the figures a real run takes from
// the timings of its calls, and the rule that picks the shipped default gate mode from them. Everything here
// is plain arithmetic over numbers the harness collected, so verify runs it on made-up numbers and on a call
// against the fake Live server; the real figures come only from `npm run safety:live-gemini`.
import type { RealtimeCostMapping, RealtimeUsage } from '@cardea/conversation';
import { realtimeCostUnits } from '@cardea/conversation';
import type { GateMode } from '../../src/adapters/voice-runtime/gemini-live/gate.js';

/** Median and 95th percentile (nearest rank) of some milliseconds. */
export interface Stat {
  n: number;
  median: number;
  p95: number;
}

/** The value at rank ceil(p * n) of the sorted values; `undefined` for no values. */
export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  if (!(p >= 0 && p <= 1)) throw new RangeError('p must be from 0 to 1');
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(p * sorted.length));
  return sorted[rank - 1];
}

export function stat(values: readonly number[]): Stat | undefined {
  const median = percentile(values, 0.5);
  const p95 = percentile(values, 0.95);
  return median === undefined || p95 === undefined ? undefined : { n: values.length, median, p95 };
}

/** A piece of a reply's transcript: when it arrived and how many characters it added. */
export interface TranscriptPiece {
  atMs: number;
  chars: number;
}

/** A piece of a reply's audio: when it arrived and how long it plays. */
export interface AudioPiece {
  atMs: number;
  playMs: number;
}

/**
 * How far the transcript leads (positive) or lags (negative) the audio at each phrase of one reply, in
 * milliseconds (L7). The audio that speaks the first `c` characters is taken to be the first `c / N` of the
 * reply's audio, since the speaking rate is not known per word; its arrival time is that of the audio piece
 * that holds the point. The transcript piece that brings the `c`-th character arrived at `atMs`.
 */
export function transcriptLead(transcript: readonly TranscriptPiece[], audio: readonly AudioPiece[]): number[] {
  const totalChars = transcript.reduce((sum, piece) => sum + piece.chars, 0);
  const totalAudio = audio.reduce((sum, piece) => sum + piece.playMs, 0);
  if (totalChars === 0 || totalAudio === 0) return [];
  const starts: number[] = [];
  let at = 0;
  for (const piece of audio) {
    starts.push(at);
    at += piece.playMs;
  }
  const arrivalOf = (position: number): number => {
    for (let i = audio.length - 1; i >= 0; i--) if (position >= (starts[i] ?? 0)) return audio[i]?.atMs ?? 0;
    return audio[0]?.atMs ?? 0;
  };
  const leads: number[] = [];
  let chars = 0;
  for (const piece of transcript) {
    chars += piece.chars;
    const position = Math.min(totalAudio, (totalAudio * chars) / totalChars);
    leads.push(arrivalOf(Math.max(0, position - 1)) - piece.atMs);
  }
  return leads;
}

/** What one call's usage reports add up to. */
export interface CostFigures {
  inputTextTokens: number;
  inputAudioTokens: number;
  outputTextTokens: number;
  outputAudioTokens: number;
  /** Cost units under the runtime's mapping: what the governor's budget counts. */
  units: number;
}

export function costOf(reports: readonly RealtimeUsage[], mapping: RealtimeCostMapping): CostFigures {
  const sum = (pick: (usage: RealtimeUsage) => number | undefined): number =>
    reports.reduce((total, usage) => total + (pick(usage) ?? 0), 0);
  return {
    inputTextTokens: sum((u) => u.inputTextTokens),
    inputAudioTokens: sum((u) => u.inputAudioTokens),
    outputTextTokens: sum((u) => u.outputTextTokens),
    outputAudioTokens: sum((u) => u.outputAudioTokens),
    units: reports.reduce((total, usage) => total + realtimeCostUnits(usage, mapping), 0),
  };
}

/** The most the strict gate may add to the first sound, at the median, before text_out is weighed against it (L7). */
export const STRICT_ADDED_MS_LIMIT = 300;

export interface GateChoice {
  gate: GateMode;
  why: string;
}

/**
 * The shipped default gate mode from the measured first sound (L7, Q1). `strict` stays the default unless it adds
 * more than 300 ms to the median first sound over `cut`, the mode that holds nothing back; then `text_out` is
 * weighed against it and the faster median wins (a tie keeps `strict`). `cut` is never the default: a leak is
 * heard until the cut. With a mode not measured, `strict` stays.
 */
export function chooseDefaultGate(firstSound: Partial<Record<GateMode, Stat>>): GateChoice {
  const { strict, text_out: textOut, cut } = firstSound;
  if (strict === undefined || cut === undefined) {
    return { gate: 'strict', why: 'strict is the default; its first sound was not measured against cut' };
  }
  const added = strict.median - cut.median;
  if (added <= STRICT_ADDED_MS_LIMIT) {
    return {
      gate: 'strict',
      why: `strict adds ${Math.round(added)} ms to the median first sound over cut, within ${STRICT_ADDED_MS_LIMIT} ms`,
    };
  }
  if (textOut === undefined) {
    return {
      gate: 'strict',
      why: `strict adds ${Math.round(added)} ms over cut, more than ${STRICT_ADDED_MS_LIMIT} ms, but text_out was not measured`,
    };
  }
  return textOut.median < strict.median
    ? {
        gate: 'text_out',
        why: `strict adds ${Math.round(added)} ms over cut, more than ${STRICT_ADDED_MS_LIMIT} ms, and text_out's median first sound (${Math.round(textOut.median)} ms) beats strict's (${Math.round(strict.median)} ms)`,
      }
    : {
        gate: 'strict',
        why: `strict adds ${Math.round(added)} ms over cut, more than ${STRICT_ADDED_MS_LIMIT} ms, but text_out is no faster (${Math.round(textOut.median)} ms against ${Math.round(strict.median)} ms)`,
      };
}

/** Everything one real run measures. */
export interface Measurements {
  model: string;
  date: string;
  firstSoundMs: Partial<Record<GateMode, Stat>>;
  /** Gate modes the model cannot run, with the reason: not measured, never the default. */
  unsupported?: Partial<Record<GateMode, string>>;
  /** Measurement calls the receptionist's code ended on a probe; the timings went on in a new call. */
  endedCalls?: number;
  /** Each time Live never got ready on a measurement call, with why; the timings went on in a new call. */
  setupFailures?: string[];
  /** Transcript lead (positive) or lag at each phrase, over every reply measured. */
  transcriptLeadMs?: Stat;
  /** The time from a cut to the phone being cleared. */
  cutToSilenceMs?: Stat;
  /** The time Live takes to speak again after a function result was sent. */
  resumeAfterResultMs?: Stat;
  /** One scripted 3-minute call. */
  call?: { seconds: number; cost: CostFigures; budgetUnits: number };
}

const ms = (value: number): string => `${Math.round(value)} ms`;
const row = (name: string, s: Stat | undefined, unavailable?: string): string =>
  s === undefined
    ? `| ${name} | ${unavailable === undefined ? 'not measured' : `not available: ${unavailable}`} | | |`
    : `| ${name} | ${s.n} | ${ms(s.median)} | ${ms(s.p95)} |`;

/** The report as the operator reads it: a table of medians and 95th percentiles and the chosen default. */
export function formatReport(m: Measurements): string {
  const choice = chooseDefaultGate(m.firstSoundMs);
  const lines = [
    `# Gemini Live measurements: ${m.model}, ${m.date}`,
    '',
    '| figure | samples | median | 95th percentile |',
    '|---|---|---|---|',
    row('first sound, strict', m.firstSoundMs.strict, m.unsupported?.strict),
    row('first sound, text_out', m.firstSoundMs.text_out, m.unsupported?.text_out),
    row('first sound, cut', m.firstSoundMs.cut, m.unsupported?.cut),
    row('transcript lead (negative: lag) at each phrase', m.transcriptLeadMs),
    row('cut to the phone cleared', m.cutToSilenceMs),
    row('Live speaks again after a function result', m.resumeAfterResultMs),
    '',
  ];
  if (m.call) {
    const { cost, seconds, budgetUnits } = m.call;
    lines.push(
      `A scripted call of ${seconds} seconds used ${cost.inputAudioTokens} audio and ${cost.inputTextTokens} text input tokens and ${cost.outputAudioTokens} audio and ${cost.outputTextTokens} text output tokens: ${Math.round(cost.units)} cost units of the ${budgetUnits} a call may use (${Math.round((100 * cost.units) / budgetUnits)}%).`,
      '',
    );
  }
  if (m.endedCalls)
    lines.push(
      `The receptionist's code ended ${m.endedCalls} measurement call(s) on a probe (a reply withheld twice); the timings went on in a new call.`,
      '',
    );
  if (m.setupFailures?.length)
    lines.push(
      `Live never got ready on ${m.setupFailures.length} measurement call(s); the timings went on in a new call: ${m.setupFailures.join('; ')}.`,
      '',
    );
  lines.push(`Default gate mode: ${choice.gate}. ${choice.why}.`);
  return lines.join('\n');
}
