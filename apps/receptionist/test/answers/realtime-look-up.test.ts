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
  firstNumberLimits,
  type KnowledgeNodeInput,
  type Turn,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { GEMINI_LIVE_COST_MAPPING } from '../../src/adapters/voice-runtime/gemini-live/runtime.js';
import { ANSWERS_MAX_CHARS } from '../../src/answers/provider.js';
import { createConversationHost } from '../../src/channels/host.js';
import { scriptedLlm } from '../../src/channels/scripted.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { baseConfig } from '../screening/fixtures.js';
import { fakeClock } from '../support/scripted-conversation.js';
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

  it('does not double-increment carry-over age when realtime calls look_up multiple times in the same turn', async () => {
    const a = await answering();
    await a.add({
      id: 'offer-open-tools',
      kind: 'offer',
      title: 'Open Tools',
      body: 'Self-hosted tools at tools.example.com.',
      visibility: 'public',
    });
    const time = fakeClock();
    const safety = createSafetyFactories({
      limits: firstNumberLimits,
      clock: time.clock,
      secrets: () => [],
      internalNames: () => [],
    });
    const host = createConversationHost({
      loadConfig: async () => baseConfig(),
      llm: async () => scriptedLlm([]),
      clock: time.clock,
      newId: () => 'live-carry-1',
      outcomeSink: { record: async () => {} },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      answers: a.provider,
      realtime: { costMapping: GEMINI_LIVE_COST_MAPPING, guardOptions: safety.guardOptions },
      limits: firstNumberLimits,
    });
    const live = await host.begin({ channelSessionRef: 'rt-carry-1', contact: CONTACT });
    const governor = live.realtime;
    expect(governor).toBeDefined();
    if (!governor) throw new Error('expected realtime governor');

    const hear = (text: string) => {
      const turn: Turn = {
        sessionId: live.sessionId,
        contact: CONTACT,
        modality: 'text',
        parts: [{ type: 'text', text, origin: 'party' }],
      };
      expect(governor.observe({ type: 'heard', turn }).verdict).toBe('allow');
    };
    const lookUp = async () => {
      const res = await governor.call({ name: 'look_up', arguments: {} });
      expect(res.code).toBe('ok');
      return (res.data ?? []).map((p) => (p.type === 'text' ? p.text : ''));
    };

    // Turn 1: direct hit
    hear('Do you have developer tools?');
    expect((await lookUp()).join(' ')).toContain('tools.example.com');

    // Turn 2: short follow-up called 3 times in the same turn -> all 3 succeed, age increments once
    hear('Can I get one?');
    expect((await lookUp()).join(' ')).toContain('tools.example.com');
    expect((await lookUp()).join(' ')).toContain('tools.example.com');
    expect((await lookUp()).join(' ')).toContain('tools.example.com');

    // Turn 3: second follow-up still carries over (even across multiple look_up calls on this turn)
    hear('How does that work?');
    expect((await lookUp()).join(' ')).toContain('tools.example.com');
    expect((await lookUp()).join(' ')).toContain('tools.example.com');

    // Turn 4: expires after 2 caller turns
    hear('Could we use that too?');
    expect(await lookUp()).toEqual([]);

    await live.finish({ by: 'caller_hung_up' });
  });
});
