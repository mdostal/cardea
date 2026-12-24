// PANT-3398: on a setup call (talk, voice or meeting) the assistant waits when told "I will be right back",
// answers "how do I start?" with what really happens next, and says plainly what it cannot do from the call.
// Code answers those in fixed words; the open question stays open and nothing is noted from them.
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type LlmResponse, type Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyChecklist } from '../../src/intake/checklist.js';
import { asksForAChange, asksHowToStart, asksToWait, saysBack } from '../../src/intake/hearing.js';
import { BACK_LINE, CANNOT_LINE, START_LINE, WAIT_LINE } from '../../src/intake/lines.js';
import { createIntakeSession, type IntakeDecision, WAIT_MS } from '../../src/intake/session.js';
import { runTalk } from '../../src/operations/interactive/talk.js';
import { meetingClock, settle } from '../meetings/rig.js';
import { LINK, type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';

const MINUTE = 60_000;
const FIRST_QUESTION = 'what does your company do?';
const none: IntakeDecision = { notes: [], drop: [], agrees: false, asks: null, end: false, say: 'Got it.' };

/** A model that answers with these decisions in order, then with nothing noted. */
function model(steps: readonly Partial<IntakeDecision>[]): LlmAdapter & { calls: () => number } {
  const queue = [...steps];
  let calls = 0;
  return {
    id: 'llm.openai',
    calls: () => calls,
    async generate<T>(_request: LlmRequest<T>): Promise<LlmResponse<T>> {
      calls += 1;
      const value = { ...none, ...(queue.shift() ?? {}) } as T;
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
    },
  };
}

describe('what it hears', () => {
  it('knows a request to wait, a return, a question about starting and a request it cannot do', () => {
    for (const text of [
      'Hold on, I will be right back.',
      "Give me a minute, I'll be right back.",
      'One sec.',
      'Hang on, let me get my laptop.',
      'BRB',
      'Could you wait while I find it?',
    ]) {
      expect(asksToWait(text), text).toBe(true);
    }
    for (const text of [
      'I have to go now, goodbye.',
      'We call customers back within a day.',
      "OK, I'm back.",
      'Can you give me the price list?',
      'Hold on, we repair bicycles and scooters, mostly for commuters who ride to work every single day of the week.',
    ]) {
      expect(asksToWait(text), text).toBe(false);
    }
    for (const text of ["OK, I'm back.", 'Back.', 'Sorry about that.', 'Hi, I am here again.']) {
      expect(saysBack(text), text).toBe(true);
    }
    expect(saysBack('Back to the hours: we open at nine.')).toBe(false);
    for (const text of ['How do I start?', 'So what do I do next?', 'How does this work?']) {
      expect(asksHowToStart(text), text).toBe(true);
    }
    expect(asksHowToStart('We start at nine.')).toBe(false);
    for (const text of ['Can you switch it on?', 'Could you create the receptionist now?', 'Just set it up for me.']) {
      expect(asksForAChange(text), text).toBe(true);
    }
    expect(asksForAChange('We turn the phones off at six.')).toBe(false);
  });
});

describe('on a setup call', () => {
  const session = (steps: readonly Partial<IntakeDecision>[] = []) => {
    let now = 0;
    const clock = { now: () => now };
    const llm = model(steps);
    const made = createIntakeSession({ checklist: emptyChecklist(), resumed: false, clock, save: async () => {} });
    const wrapped = made.model(llm);
    const opening = made.opening();
    const turn = async (text: string) => {
      let decision: { say: string; action: unknown } = { say: '', action: null };
      const handler = made.handler(async function* (safe: Turn) {
        const answer = await wrapped.generate({
          input: { rules: {} as never, context: safe.parts },
          history: [],
          schema: {} as never,
          maxOutputTokens: firstNumberLimits.maxTokensPerTurn,
          timeoutMs: 1000,
          signal: new AbortController().signal,
          noTools: {} as never,
        });
        decision = answer.value as typeof decision;
        yield { type: 'end', sessionId: 's', reason: 'x' };
      });
      const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
      const parts = [{ type: 'text' as const, text, origin: 'party' as const }];
      for await (const _ of handler(
        { sessionId: 's', contact, modality: 'text', parts },
        new AbortController().signal,
      )) {
        // Read to the end.
      }
      return decision;
    };
    return {
      made,
      turn,
      llm,
      opening,
      pass: (ms: number) => {
        now += ms;
      },
    };
  };

  it('waits when told "I will be right back", and carries on with the same question', async () => {
    const { made, turn, llm, opening, pass } = session();
    expect(opening).toContain(FIRST_QUESTION);
    expect(await turn('Hold on, I will be right back.')).toEqual({ facts: {}, action: null, say: WAIT_LINE });
    expect(made.waitingUntil()).toBe(WAIT_MS);
    pass(10 * MINUTE);
    expect(made.waitingUntil()).toBe(WAIT_MS);
    const back = await turn("OK, I'm back.");
    expect(back.say.startsWith(BACK_LINE)).toBe(true);
    expect(back.say).toContain(FIRST_QUESTION);
    expect(made.waitingUntil()).toBeUndefined();
    expect(llm.calls()).toBe(0);
    expect(made.checklist().company).toEqual({});
  });

  it('stops waiting after the limit, and anything they say ends the wait', async () => {
    const { made, turn, pass } = session([{ say: 'Bikes, nice.' }]);
    await turn('One sec.');
    pass(WAIT_MS);
    expect(made.waitingUntil()).toBeUndefined();
    await turn('Give me a minute.');
    expect(made.waitingUntil()).toBeDefined();
    expect((await turn('We repair bicycles.')).say).toContain('Bikes, nice.');
    expect(made.waitingUntil()).toBeUndefined();
  });

  it('answers "how do I start?" and "can you switch it on?" plainly, then asks the open question again', async () => {
    const { turn, llm } = session();
    const start = await turn('How do I start?');
    expect(start.say.startsWith(`${START_LINE} `)).toBe(true);
    expect(start.say).toContain(FIRST_QUESTION);
    const cannot = await turn('Can you switch it on for me?');
    expect(cannot.say.startsWith(CANNOT_LINE)).toBe(true);
    expect(cannot.say).toContain(FIRST_QUESTION);
    expect(cannot.action).toBeNull();
    expect(llm.calls()).toBe(0);
  });

  it('an answer that only mentions waiting still goes to the model', async () => {
    const { turn, llm } = session([{ say: 'Bikes, lovely.' }]);
    const said = await turn(
      'Hold on, we repair bicycles and scooters, mostly for commuters who ride to work every day.',
    );
    expect(said.say).toContain('Bikes, lovely.');
    expect(llm.calls()).toBe(1);
  });
});

describe('the paths people use', () => {
  let install: FakeInstall | undefined;
  let meeting: MeetingsHome | undefined;
  afterEach(async () => {
    await install?.close();
    await meeting?.close();
    install = undefined;
    meeting = undefined;
  });

  it('a talk in the browser or terminal: "how do I start?" gets the real next steps', async () => {
    install = fakeInstall();
    expect((await install.run(['init', '--answers', install.answersFile(NO_PHONE)])).err).toBe('');
    install.script(model([]));
    const out: string[] = [];
    async function* typed(lines: readonly string[]): AsyncIterable<string> {
      for (const line of lines) yield line;
    }
    await runTalk(
      { slug: SLUG, home: install.home, intake: 'first-interview' },
      {
        env: {},
        write: (line) => void out.push(line),
        openStored: install.openTalk,
        lines: typed(['How do I start?', 'Can you switch it on?']),
      },
    );
    const said = out.join('\n');
    expect(said).toContain(START_LINE);
    expect(said).toContain(CANNOT_LINE);
  });

  it('a meeting: it stays while they are away for ten minutes, and goes on when they are back', async () => {
    const clock = meetingClock(Math.floor(Date.now() / MINUTE) * MINUTE);
    meeting = await meetingsHome({ meetingsClock: clock });
    meeting.script(model([]));
    const service = await meeting.start();
    await meeting.addJoiner();
    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK, intake: 'garden-team' });
    expect(joined.status).toBe(200);
    await expect.poll(() => meeting?.link.media.length).toBe(1);
    const room = meeting.link.media[0] as ScriptedTextMedia;
    const said = () => room.spoken.join('\n');
    await expect.poll(said).toContain(FIRST_QUESTION);

    room.hear('Hold on, I will be right back.', 'Sam');
    await expect.poll(said).toContain(WAIT_LINE);
    for (let i = 0; i < 10 * 12; i += 1) {
      clock.elapse(5_000);
      await settle(4);
    }
    expect((await meeting.states()).some(([state]) => state === 'ended')).toBe(false);
    room.hear("OK, I'm back.", 'Sam');
    await expect.poll(said).toContain(`${BACK_LINE} `);
  }, 60_000);
});
