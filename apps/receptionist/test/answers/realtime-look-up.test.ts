// PANT-2920: `look_up` on a speech-to-speech conversation answers from the same switches and the same
// public knowledge as the turn loop's context hook. Answering switched off between two caller turns
// finds nothing on the next look-up, and what it finds is public entries only, at most
// `max_entries_per_turn` of them and 2,000 characters together. Invented text only.
import {
  CONTEXT_HOOK_MAX_CHARS,
  type ContactRef,
  createDeterministicMonitor,
  createRealtimeGovernor,
  defaultLimits,
  type KnowledgeNodeInput,
  type Turn,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ANSWERS_MAX_CHARS } from '../../src/answers/provider.js';
import { answering, HOURS } from './support.js';

const CONTACT: ContactRef = Object.freeze({ contactId: 'ct_000000000000000000000001', assurance: 'claimed' });
const SESSION = 'realtime-session-1';

const entry = (id: string, visibility: 'public' | 'private', body: string): KnowledgeNodeInput => ({
  id,
  kind: 'faq',
  title: `Opening hours ${id}`,
  body,
  visibility,
});

const PUBLIC = ['hours-june', 'hours-july', 'hours-august', 'hours-holidays', 'hours-weekend'].map((id) =>
  entry(id, 'public', `Opening hours for ${id}: ${'the studio keeps its usual weekday opening hours. '.repeat(14)}`),
);
const PRIVATE = entry('hours-staff', 'private', 'Opening hours staff only: the back door code changes every week.');

async function rig(maxEntries: number) {
  const a = await answering();
  await a.add(...PUBLIC, PRIVATE);
  await a.set({ answers: { max_entries_per_turn: maxEntries } });
  const clock = { now: () => 1_000 };
  const limits = { ...defaultLimits, maxCostUnits: 1_000_000 };
  const governor = createRealtimeGovernor(
    {
      limits,
      clock,
      allowedTargets: [],
      scriptedLines: {
        apology: 'Sorry?',
        limit: 'I have to end the call now.',
        refusal: 'I cannot help with that.',
        handoff: 'I will take a message.',
      },
      guard: { protectedTexts: [], confidentialTexts: [], forbiddenSubstrings: [], maxOutputChars: 600 },
      monitor: createDeterministicMonitor({ limits, clock }),
      costMapping: { inputText: 1, inputAudio: 1, outputText: 4, outputAudio: 4 },
      // The same search the host gives the turn loop: the answers provider, read again on every call.
      context: (turn) => a.provider.context(turn),
    },
    { sessionId: SESSION, contact: CONTACT },
  );
  const hear = (text: string) => {
    const turn: Turn = {
      sessionId: SESSION,
      contact: CONTACT,
      modality: 'text',
      parts: [{ type: 'text', text, origin: 'party' }],
    };
    expect(governor.observe({ type: 'heard', turn }).verdict).toBe('allow');
  };
  const lookUp = async () => {
    const result = await governor.call({ name: 'look_up' });
    expect(result.code).toBe('ok');
    return (result.data ?? []).map((part) => {
      expect(part).toMatchObject({ type: 'text', origin: 'memory' });
      return part.type === 'text' ? part.text : '';
    });
  };
  return { a, hear, lookUp };
}

const publicTexts = [HOURS, ...PUBLIC].map((node) => `knowledge entry: ${node.title}\n${node.body}`);

describe('look_up on a realtime conversation (PANT-2920)', () => {
  it('finds nothing once answering is switched off between two caller turns', async () => {
    const { a, hear, lookUp } = await rig(3);
    hear('What are your opening hours?');
    const first = await lookUp();
    expect(first.length).toBeGreaterThan(0);
    for (const text of first) expect(publicTexts.some((whole) => whole.startsWith(text))).toBe(true);

    await a.set({ may_respond: false });
    hear('And what are your opening hours in June?');
    expect(await lookUp()).toEqual([]);

    await a.set({ level: 'basic' });
    hear('Are you open on the weekend?');
    expect(await lookUp()).toEqual([]);
  });

  it.each([1, 2, 5])(
    'returns public entries only, at most max_entries_per_turn (%i) and 2,000 characters',
    async (maxEntries) => {
      const { hear, lookUp } = await rig(maxEntries);
      hear('What are your opening hours for the staff and in June?');
      const found = await lookUp();
      expect(found.length).toBeGreaterThan(0);
      expect(found.length).toBeLessThanOrEqual(maxEntries);
      expect(found.join('').length).toBeLessThanOrEqual(ANSWERS_MAX_CHARS);
      expect(found.join('').length).toBeLessThanOrEqual(CONTEXT_HOOK_MAX_CHARS);
      for (const text of found) {
        // Whole public entries, or the last one cut to the budget; never the private one.
        expect(publicTexts.some((whole) => whole.startsWith(text))).toBe(true);
        expect(text).not.toMatch(/staff only|door code/);
      }
    },
  );
});
