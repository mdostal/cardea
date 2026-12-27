// PANT-2904 through the receptionist as `cardea start` builds it: `brain.model` in the settings, the
// brain as another model of the same llm adapter, the real host, engine and guards, the live event
// bus and the call's notes. Only the models and the clock are fakes; every name is invented.
import {
  type BrainAnswer,
  firstNumberLimits,
  type LlmAdapter,
  type LlmRequest,
  type ThoughtRecord,
  type TurnDecision,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { FOLLOW_UPS_MAX_CHARS, SUMMARY_MAX_CHARS, withFollowUps } from '../../src/calls/summary.js';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { createLiveSide } from '../../src/core/live-side.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { createEventBus } from '../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { brainOf, parseSettingsDocument } from '../../src/settings/schema.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome, snapshot } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { runTurn } from '../support/record-events.js';
import { partyTurn } from './support.js';

const person = { confirm: async () => true };
const NOW = Date.parse('2026-12-18T10:00:00.000Z');
const QUESTION = 'What was agreed about the brochure reprint on the last call?';
const ANSWER = 'A reprint of 4,200 brochures, delivered by 28 March.';

describe('PANT-2904 settings: brain', () => {
  it('brain.model is a protected key; left to the default until chosen; the numbers are checked', async () => {
    expect(protectedBlockOf('brain.model')).toBe('brain');
    expect(protectedBlockOf('brain.timeout_ms')).toBeUndefined();
    const h = await settingsHome();
    const shown = (await h.run(['settings', 'show', 'studio'])).out;
    expect(shown).toMatch(/^brain\.model\s+default$/m);
    expect(shown).toMatch(/^brain\.timeout_ms\s+20000$/m);
    expect(shown).toMatch(/^brain\.max_thoughts\s+4$/m);

    const before = await snapshot(h);
    for (const extra of [[], ['--yes']]) {
      const scripted = await h.run(['settings', 'set', 'studio', 'brain.model', 'strong-model-1', ...extra]);
      expect(scripted.code).toBe(1);
      expect(scripted.err).toMatch(/A person must confirm this in an interactive terminal/);
    }
    expect(await snapshot(h)).toEqual(before);

    const asked: string[] = [];
    const set = await h.run(['settings', 'set', 'studio', 'brain.model', 'strong-model-1'], {
      confirm: async (description) => {
        asked.push(description);
        return true;
      },
    });
    expect(set.code, set.err).toBe(0);
    expect(asked[0]).toMatch(/a deep thinker works behind the quick model/);
    expect(brainOf((await h.stored('studio')).document as object).model).toBe('strong-model-1');

    for (const [key, value] of [
      ['brain.timeout_ms', '1999'],
      ['brain.timeout_ms', '60001'],
      ['brain.max_thoughts', '0'],
      ['brain.max_thoughts', '9'],
      ['brain.model', 'two words'],
      ['brain.model', 'x'.repeat(101)],
    ] as const) {
      const refused = await h.run(['settings', 'set', 'studio', key, value], person);
      expect(refused.code, `${key} ${value}`).toBe(1);
    }
    expect((await h.run(['settings', 'set', 'studio', 'brain.timeout_ms', '8000'], person)).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'brain.max_thoughts', '2'], person)).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'brain.model', 'off'], person)).code).toBe(0);
    expect(brainOf((await h.stored('studio')).document as object)).toEqual({
      mode: 'quick',
      model: undefined,
      timeout_ms: 8000,
      max_thoughts: 2,
    });

    const document = (await h.stored('studio')).document as object;
    expect(() => parseSettingsDocument({ ...document, brain: { model: 'bad model' } })).toThrow(/brain\.model/);
    expect(() => parseSettingsDocument({ ...document, brain: { extra: 1 } })).toThrow();
  });
});

describe('PANT-2904 the brain through the receptionist', () => {
  async function receptionist(brainModel: string | undefined) {
    const h = await settingsHome();
    const { operatorSegments: _segments, ...screening } = baseInput();
    await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
    expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], person)).err).toBe('');
    if (brainModel !== undefined) {
      expect((await h.run(['settings', 'set', 'studio', 'brain.model', brainModel], person)).code).toBe(0);
    }

    const clock = { now: () => NOW };
    const bus = createEventBus({ clock });
    const live = createLiveSide({ bus, journal: createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock }) });
    onCleanup(() => live.close());
    const events: ConversationEvent[] = [];
    bus.subscribeAll((event) => events.push(event));

    const front: LlmRequest<unknown>[] = [];
    const brain: LlmRequest<unknown>[] = [];
    const models: string[] = [];
    const decision: TurnDecision = {
      say: "I'll have to get back to you on that one, and I'll pass your message on.",
      action: { type: 'take_message', message: { reason: 'brochure reprint' } },
      thought: { ask: QUESTION, add: [], drop: [], told: [] },
    };
    const brainLlm: LlmAdapter = {
      id: 'llm.test',
      model: 'strong',
      async generate<T>(req: LlmRequest<T>) {
        brain.push(req);
        const value = req.schema.parse({ found: true, answer: ANSWER } satisfies BrainAnswer);
        return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'strong' };
      },
    };
    const llm: LlmAdapter = {
      id: 'llm.test',
      model: 'fast',
      async generate<T>(req: LlmRequest<T>) {
        front.push(req);
        const after = [{ summary: 'They called about a reprint.' }, { changes: [] }].find(
          (one) => req.schema.safeParse(one).success,
        );
        // A turn also says whether the caller is pitching (the seller limits, PANT-2800): never here.
        const decided = { ...decision, facts: {} };
        const value = req.schema.parse(
          after ??
            // With sellers heard out (PANT-3540) the turn asks what the caller brings instead.
            [decided, { ...decided, pitch: false }, { ...decided, brings: 'work' }].find(
              (one) => req.schema.safeParse(one).success,
            ) ??
            decided,
        );
        return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fast' };
      },
      withModel(model: string) {
        models.push(model);
        return brainLlm;
      },
    };
    const opened = h.mechanism.open(h.home);
    onCleanup(() => opened.close());
    const app = await openReceptionistRuntime({
      home: h.home,
      slug: slug('studio'),
      runtime: opened,
      registry: h.mechanism.registry,
      settings: storedSettings,
      path: { channelId: 'channel.console', runtimeId: 'test', runtimeAudioRecording: false },
      limits: firstNumberLimits,
      clock,
      llm,
      live,
      warn: () => {},
    });
    onCleanup(() => app.close());

    const call = async (): Promise<string> => {
      const contact = consoleContact(app.salt, 'caller');
      const session = await app.host.begin({ channelSessionRef: 'two-speed', contact });
      const out = await runTurn(
        session.handler,
        partyTurn(
          session.sessionId,
          contact,
          'What did we agree about the reprint? I have to run. Call me back on this number.',
        ),
      );
      await session.finish({ by: 'engine' });
      return out
        .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('');
    };
    return { call, events, front, brain, models };
  }

  it('with brain.model set, a question the front holds on goes to the brain, and its answer reaches the operator', async () => {
    const r = await receptionist('strong-model-1');
    const heard = await r.call();
    expect(heard).toBe("I'll have to get back to you on that one, and I'll pass your message on.");
    expect(r.models).toEqual(['strong-model-1']);

    // The front was offered the thought field and told it can think; the brain got the same rules and the question.
    const turn = r.front[0] as LlmRequest<unknown>;
    expect(turn.input.context.some((part) => part.type === 'text' && part.text.includes('thought.ask'))).toBe(true);
    // Notes for the talk were started too (PANT-3537); this is the question.
    const thought = r.brain.find((req) =>
      req.input.context.some((part) => part.type === 'text' && part.text.startsWith('Question: ')),
    ) as LlmRequest<unknown>;
    expect(thought.input.rules.text).toBe(turn.input.rules.text);
    expect(thought.input.context).toContainEqual({ type: 'text', text: `Question: ${QUESTION}`, origin: 'brain' });

    // The live view hears when it was asked and when it answered; the text is untrusted, the data holds codes.
    const changes = r.events.filter((event) => event.type === 'thought.changed' && event.data.kind === 'answer');
    expect(changes.map((event) => event.data)).toEqual([
      { thoughtId: 't2', change: 'asked', kind: 'answer', status: 'thinking' },
      { thoughtId: 't2', change: 'answered', kind: 'answer', status: 'answered', found: true, ms: 0 },
    ]);
    expect(changes[0]?.untrusted).toEqual({ question: { text: QUESTION, source: 'assistant', truncated: false } });
    expect(changes[1]?.untrusted).toMatchObject({ answer: { text: ANSWER, source: 'brain', truncated: false } });

    // The caller left before the answer was brought in: the operator's message lists it.
    const taken = r.events.find((event) => event.type === 'message.taken');
    const summary = taken?.untrusted?.summary?.text ?? '';
    expect(summary).toContain('They called about a reprint.');
    expect(summary).toContain(`Open questions to get back on: "${QUESTION}" (found: "${ANSWER}").`);
  });

  it('with no stronger model of the company and none chosen, the front is offered no thought and no second model is made', async () => {
    const r = await receptionist(undefined);
    await r.call();
    expect(r.models).toEqual([]);
    expect(r.brain).toEqual([]);
    const turn = r.front[0] as LlmRequest<unknown>;
    expect(turn.input.context.some((part) => part.type === 'text' && part.text.includes('thought.ask'))).toBe(false);
    expect(r.events.some((event) => event.type === 'thought.changed')).toBe(false);
  });
});

describe('PANT-2904 the notes of a call with open questions', () => {
  const thought = (patch: Partial<ThoughtRecord>): ThoughtRecord => ({
    id: 't1',
    kind: 'answer',
    question: QUESTION,
    status: 'answered',
    found: true,
    answer: ANSWER,
    details: 0,
    askedAtMs: 0,
    ...patch,
  });

  it('lists each open question with what was found, quoted, within the summary cap', () => {
    expect(withFollowUps('A caller called.', [])).toBe('A caller called.');
    expect(withFollowUps('A caller called.', [thought({}), thought({ status: 'failed', failure: 'timeout' })])).toBe(
      `A caller called. Open questions to get back on: "${QUESTION}" (found: "${ANSWER}"); "${QUESTION}" (no answer found).`,
    );
    const crowded = withFollowUps(
      '',
      Array.from({ length: 8 }, (_, i) =>
        thought({ question: `Q${i} ${'x'.repeat(200)}`, answer: `A${i} ${'y'.repeat(400)}` }),
      ),
    );
    expect(crowded).toContain('Q7');
    expect(crowded).toContain('A7');
    expect(crowded.length).toBeLessThanOrEqual(FOLLOW_UPS_MAX_CHARS);
    const long = withFollowUps('x'.repeat(SUMMARY_MAX_CHARS), [thought({ answer: 'y\n'.repeat(400) })]);
    expect(long.length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(long).toContain('Open questions to get back on:');
    expect(long).not.toContain('\n');
    expect(long.length - long.indexOf('Open questions')).toBeLessThanOrEqual(FOLLOW_UPS_MAX_CHARS);
  });
});
