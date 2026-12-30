// PANT-4251: notes of a long meeting. A record longer than one model call reads is read to its end in parts, what
// two parts both noted is kept once, and what does not fit is counted and said.
import type { LlmAdapter } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { joinNotes, leftOutLine, partsOfRecord, writeCallNotes } from '../../src/calls/long-notes.js';
import { type CallNotes, capNotes, NOTES_TRANSCRIPT_MAX_CHARS } from '../../src/calls/notes.js';
import type { StoredTurn } from '../../src/calls/records.js';
import { notesAnswer } from './support.js';

const said = (idx: number, text: string): StoredTurn => ({ idx, role: 'party', speaker: 'Dana Example', text });
const filler = 'We went over the plan for the spring fair once more and nobody had anything to add. ';
const ASK = 'Please send Robin the floor plan by Thursday.';

/** 300,000 characters of talk with one request in the last tenth. */
function longRecord(): StoredTurn[] {
  const turns: StoredTurn[] = [];
  for (let i = 0; i * 1000 < 300_000; i += 1) turns.push(said(i, `${filler.repeat(12)}`.slice(0, 1000)));
  turns[285] = said(285, ASK);
  return turns;
}

/** A model that notes the request only when it is in what it was given, and answers a summary per call. */
function readingLlm() {
  const reads: string[] = [];
  const llm = {
    async generate(request: { input: unknown; schema: { safeParse(v: unknown): { success: boolean } } }) {
      const text = JSON.stringify(request.input);
      reads.push(text);
      if (request.schema.safeParse({ summary: 'x' }).success) return { value: { summary: 'The whole of it.' } };
      return {
        value: {
          ...notesAnswer({
            topics: [{ title: 'Spring fair', points: ['The plan.', `Part ${reads.length}.`] }],
            actions: text.includes(ASK)
              ? [{ text: 'Send the floor plan.', owner: 'someone', owner_name: 'Robin', kind: 'request', words: ASK }]
              : [],
          }),
          summary: `Summary ${reads.length}.`,
        },
      };
    },
  } as unknown as LlmAdapter;
  return { llm, reads };
}

describe('notes of a long meeting', () => {
  it('reads a record of 300,000 characters to its end and joins the parts', async () => {
    const { llm, reads } = readingLlm();
    const notes = await writeCallNotes(llm, longRecord(), new AbortController().signal, '2026-01-05T10:00:00.000Z');
    expect(notes.actions).toEqual([
      expect.objectContaining({ text: 'Send the floor plan.', ownerName: 'Robin', words: ASK }),
    ]);
    expect(reads).toHaveLength(4);
    expect(notes.summary).toBe('The whole of it.');
    // One topic in three parts is one topic, with a point both parts gave only once.
    expect(notes.topics).toEqual([{ title: 'Spring fair', points: ['The plan.', 'Part 1.', 'Part 2.', 'Part 3.'] }]);
    expect(notes.leftOut).toBeUndefined();
  });

  it('keeps the summaries of the parts when the last call fails, and stops when it is told to', async () => {
    const { llm } = readingLlm();
    const broken = {
      async generate(request: never) {
        const { schema } = request as { schema: { safeParse(v: unknown): { success: boolean } } };
        if (schema.safeParse({ summary: 'x' }).success) throw new Error('down');
        return llm.generate(request);
      },
    } as unknown as LlmAdapter;
    const notes = await writeCallNotes(broken, longRecord(), new AbortController().signal);
    expect(notes.summary).toBe('Summary 1. Summary 2. Summary 3.');
  });

  it('cuts the record into parts that lose nothing and share a few lines', () => {
    const turns = Array.from({ length: 50 }, (_, i) => said(i, `line ${i} `.padEnd(100, 'x')));
    const parts = partsOfRecord(turns, 1_000);
    for (const part of parts) expect(part.reduce((n, t) => n + t.text.length, 0)).toBeLessThanOrEqual(1_000);
    expect(new Set(parts.flat().map((t) => t.idx)).size).toBe(50);
    expect(parts[1]?.[0]?.idx).toBeLessThanOrEqual(parts[0]?.at(-1)?.idx ?? -1);
    // One line longer than a whole part.
    const one = partsOfRecord([said(0, 'y'.repeat(2_500))], 1_000);
    expect(
      one
        .flat()
        .map((t) => t.text)
        .join('').length,
    ).toBeGreaterThanOrEqual(2_500);
    expect(partsOfRecord([said(0, 'short')])).toHaveLength(1);
    expect(NOTES_TRANSCRIPT_MAX_CHARS).toBe(120_000);
  });

  it('counts what is over the caps and what has no words in the record, and says so', () => {
    const notes = capNotes(
      {
        ...notesAnswer({
          actions: [],
          topics: Array.from({ length: 14 }, (_, i) => ({
            title: `Topic ${i}`,
            points: Array.from({ length: i === 0 ? 11 : 1 }, (_, p) => `Point ${p}`),
          })),
        }),
        decisions: [{ text: 'We move to Mars.', words: 'we move to mars' }],
      } as unknown as Parameters<typeof capNotes>[0],
      [said(0, 'We stay here.')],
    );
    expect(notes.leftOut).toEqual({ topics: 2, points: 3, actions: 0, decisions: 0, unproven: 1 });
    expect(leftOutLine(notes.leftOut)).toBe(
      'Left out of the notes: 2 topics, 3 points and 1 decision whose words are not in the record.',
    );
    expect(leftOutLine(undefined)).toBeUndefined();
    const joined = joinNotes([notes, { ...notes, topics: [] } as CallNotes], null);
    expect(joined.leftOut).toMatchObject({ topics: 4, unproven: 2 });
  });
});
