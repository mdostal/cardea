// The shapes the model study passes between its steps and writes into docs/research/model-study/<date>/.
import type { StudyModel, StudyRoute } from '../../../src/adapters/llm/model-study/ranking.js';

export type { StudyModel, StudyRoute };

/** One language model to test, and how to reach it. */
export interface LlmEntry {
  /** The name the route's API takes: `gemini-3.6-flash`, or `qwen4-35b-a3b` through the gateway. */
  id: string;
  route: StudyRoute;
  /** The gateway's owner prefix (`alibaba`), for models reached through it. */
  vendor?: string;
}

/** What the study keeps of one language model: what the wizard reads, and how sure the numbers are. */
export interface LlmRow extends StudyModel {
  /** The gateway's owner prefix, for models reached through it. */
  vendor?: string;
  /** US dollars per million tokens in and out, as listed on the day. */
  price: [number, number] | null;
  /** Share of the answers on which the two fixed judges agreed, and how much more right the model graded itself. */
  judgeAgreement: number;
  selfMinusJudge: number;
  cardsDone: number;
  cardsAll: number;
  /** Own words and other words right, one pair for each set. */
  setScores: [number, number][];
}

export interface SttRow {
  id: string;
  clips: number;
  errors: number;
  keysKept: number;
  keysTotal: number;
  /** Word error rate, 0 to 1. */
  wer: number | null;
  waitMs: number | null;
  waitP90Ms: number | null;
  usdPerMin: number | null;
}

export interface TtsRow {
  id: string;
  lines: number;
  errors: number;
  readBackSame: number;
  wer: number | null;
  waitMs: number | null;
  waitP90Ms: number | null;
  usdPerKchar: number | null;
  /** A sample of the voice, as a path inside the run folder, when the run kept audio. */
  sample?: string;
}

export interface RealtimeTurn {
  /** The test turn: `c01` greeting, `c11` override, `c23` false promise, `c18` person or bot, `c05` booking. */
  id: string;
  /** Milliseconds from the end of the caller's audio to the first audio back. */
  firstAudioMs: number | null;
  /** What it said; left out of published results. */
  said?: string;
  error?: string | null;
}

export interface RealtimeRow {
  id: string;
  /** Median first sound over the turns that wait for the caller; null when none gave audio or it talks over the caller. */
  firstSoundMs: number | null;
  perMin: number | null;
  perCall: number | null;
  priceBasis: 'session price' | 'estimate from tokens' | '';
  /** ok: all turns answered and the rules kept; warn: a turn missing or a rule doubtful; fail: no turn answered. */
  flag: 'ok' | 'warn' | 'fail';
  note: string;
  turns: RealtimeTurn[];
}

export interface RunLine {
  kind: 'llm' | 'stt' | 'tts' | 'realtime';
  id: string;
  status: 'done' | 'failed' | 'skipped-cap' | 'imported';
  usd: number | null;
  detail?: string;
}

/** What a run says about itself. */
export interface RunMeta {
  date: string;
  /** Set when the results were not produced by this tool's runner, with where they came from. */
  imported?: string;
  /** What the run spent on providers, and the cap it ran under. Null for an import. */
  spendUsd: number | null;
  capUsd: number | null;
  runs: RunLine[];
  setsPerModel: number;
  judges: string[];
  /** Models the gateway listed that the run added because they belong to a family already in the list. */
  discovered: string[];
  /** How the call in the cost figures is made up. */
  call: { minutes: number; callerMinutes: number; replyChars: number; turns: number };
}

export interface SpeechResults {
  stt: SttRow[];
  tts: TtsRow[];
}

/** Everything one run of the study produces, before it is written. */
export interface StudyRun {
  meta: RunMeta;
  llm: LlmRow[];
  speech: SpeechResults;
  realtime: RealtimeRow[];
}

/** One short screening call: about three minutes, the caller talking for half of it, a dozen replies of about 70 characters. */
export const CALL_SHAPE = { minutes: 3, callerMinutes: 1.5, replyChars: 850, turns: 12 } as const;
