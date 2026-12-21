// From the bot's transcript to what somebody said (J3.96, J3.98). Pure: text and times in, utterances out.
//
// The bot sends everything said so far as short segments, again and again. Each segment is used once;
// those of one person that follow each other closely are one utterance; what the receptionist said
// itself is left out, by the bot's own mark and by its words.
import { z } from 'zod';
import type { MeetingUtterance } from '../../../contracts/index.js';

const SegmentSchema = z.object({
  text: z.string(),
  start: z.number(),
  end: z.number(),
  speaker: z.string().nullish(),
  role: z.string().nullish(),
});
type Segment = z.infer<typeof SegmentSchema>;

const TranscriptSchema = z.object({ segments: z.array(z.unknown()) });

/** Segments of one person no further apart than this are one utterance. */
const SAME_BREATH_SECONDS = 0.5;
/** How long after the receptionist stopped speaking its own words may still turn up. */
export const ECHO_MS = 15_000;
/** Fewer words than this are never taken for an echo: "yes please" is an answer. */
const ECHO_WORDS = 4;
const TEXT_MAX = 4_000;
const SPEAKER_MAX = 120;

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * How many word edits a caption may be from a stretch of a line and still be that line's echo: a
 * pronunciation hint respells a name for the voice, and the captions write down what they heard, never
 * what was written (PANT-2804). One edit in four words, of a caption of six words or more; shorter ones
 * must match word for word.
 */
export function echoMisses(captionWords: number): number {
  return captionWords >= 6 ? Math.floor(captionWords / 4) : 0;
}

/**
 * The fewest word edits (a word changed, added or dropped) that turn `said` into some stretch of `line`,
 * in order: an approximate substring match, so a long line's common words never match a short reply.
 */
export function wordEdits(said: readonly string[], line: readonly string[]): number {
  // row[j]: the edits for the caption so far, ending at line word j; a stretch may start anywhere.
  let row: number[] = new Array(line.length + 1).fill(0);
  for (let i = 1; i <= said.length; i++) {
    const next: number[] = [i];
    for (let j = 1; j <= line.length; j++) {
      const same = said[i - 1] === line[j - 1] ? 0 : 1;
      next.push(Math.min((row[j - 1] as number) + same, (row[j] as number) + 1, (next[j - 1] as number) + 1));
    }
    row = next;
  }
  return Math.min(...row);
}

/** What the receptionist is saying or has just said. */
export function createEchoGuard(now: () => number) {
  let lines: { words: string[]; endedAt?: number }[] = [];
  return {
    /** The receptionist begins a line; the returned function says it stopped. */
    begin(text: string): () => void {
      const line: { words: string[]; endedAt?: number } = { words: words(text) };
      lines.push(line);
      return () => {
        line.endedAt = now();
      };
    },
    isEcho(text: string): boolean {
      lines = lines.filter(({ endedAt }) => endedAt === undefined || now() - endedAt <= ECHO_MS);
      const said = words(text);
      if (said.length < ECHO_WORDS) return false;
      const allowed = echoMisses(said.length);
      return lines.some((line) => wordEdits(said, line.words) <= allowed);
    },
  };
}

export interface TranscriptReader {
  /**
   * The utterances `transcript` adds. `settled`: the bot said somebody finished. Otherwise it is a
   * look in between, and what is new is kept until a second look finds nothing newer.
   */
  take(transcript: unknown, settled: boolean): MeetingUtterance[];
}

export function createTranscriptReader(deps: { ownName: string; isEcho(text: string): boolean }): TranscriptReader {
  const used = new Set<string>();
  let waiting = '';
  const keyOf = ({ start, end, speaker, text }: Segment) => JSON.stringify([start, end, speaker ?? null, text]);
  const own = ({ speaker, role }: Segment) => role === 'assistant' || speaker === deps.ownName;

  return {
    take(transcript, settled) {
      const parsed = TranscriptSchema.safeParse(transcript);
      if (!parsed.success) return [];
      const fresh = new Map<string, Segment>();
      for (const item of parsed.data.segments) {
        const segment = SegmentSchema.safeParse(item);
        if (segment.success && !used.has(keyOf(segment.data))) fresh.set(keyOf(segment.data), segment.data);
      }
      if (fresh.size === 0) return [];
      const keys = [...fresh.keys()].sort().join('\n');
      if (!settled && keys !== waiting) {
        waiting = keys;
        return [];
      }
      waiting = '';
      for (const key of fresh.keys()) used.add(key);

      const said: Segment[] = [];
      for (const segment of [...fresh.values()].sort((a, b) => a.start - b.start || a.end - b.end)) {
        const text = segment.text.trim();
        if (text === '' || own(segment)) continue;
        const last = said.at(-1);
        if (
          last !== undefined &&
          (last.speaker ?? '') === (segment.speaker ?? '') &&
          segment.start - last.end <= SAME_BREATH_SECONDS
        ) {
          last.text = `${last.text} ${text}`;
          last.end = Math.max(last.end, segment.end);
        } else said.push({ ...segment, text });
      }
      return said
        .filter(({ text }) => !deps.isEcho(text))
        .map(({ text, speaker }) => ({
          text: text.slice(0, TEXT_MAX),
          ...(speaker ? { speaker: speaker.slice(0, SPEAKER_MAX) } : {}),
        }));
    },
  };
}
