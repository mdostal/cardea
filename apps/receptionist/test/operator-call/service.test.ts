// PANT-3665: when Cardea may ring the operator, what it keeps, and what the talk does with the update. The limits
// are held in code; the phone company, the role and the model are stand-ins.
import { claimsHuman, type Turn, type TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withRegistry } from '../../src/assistants/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import type { OperatorCallEvent } from '../../src/operator-call/leg.js';
import { confirmNumber, offerNumber } from '../../src/operator-call/number.js';
import {
  approvesSomething,
  createOperatorTalk,
  FULL_SELF_LINE,
  KEYS_LINE,
  mannerWithOperator,
} from '../../src/operator-call/run.js';
import {
  AGENT_CALLS_A_DAY,
  CALLS_A_DAY,
  createOperatorCalls,
  type OpenedTalk,
  REFUSED,
} from '../../src/operator-call/service.js';
import {
  changeCall,
  changeOperatorPhone,
  operatorUpdateSchema,
  placeCall,
  readOperatorCalls,
  settleOperatorCalls,
  WORDS_KEPT_MS,
  writeUpdate,
} from '../../src/operator-call/store.js';
import {
  CATCHPHRASE_ONCE_LINE,
  CATCHPHRASES_OWN_LINE,
  characterPartLines,
  NOT_NOW_LINE,
} from '../../src/screening/character-part.js';
import { initialised } from '../control/ui/support.js';

const MINE = '+14155550188';
const LINE = '+14155550103';
const at = (time: string) => Date.parse(`2030-01-07T${time}:00Z`);
const UPDATE = operatorUpdateSchema.parse({ headline: 'All quiet', done: ['One', 'Two', 'Three', 'Four'] });

afterEach(() => vi.useRealTimers());

async function rig(over: { missing?: string; silent?: boolean } = {}) {
  const home = (await initialised()) as HomePath;
  const clock = { time: at('12:00'), now: () => clock.time };
  const rung: string[] = [];
  let fails = false;
  const calls = createOperatorCalls({
    home,
    clock,
    warn: () => {},
    plan: async () =>
      over.missing !== undefined
        ? { missing: over.missing }
        : {
            role: 'studio',
            zone: 'UTC',
            line: {
              number: LINE,
              answerUrl: 'https://cardea.example/x',
              numbers: {
                dial: async (_from, to) => {
                  if (fails) throw new Error('down');
                  rung.push(to);
                  return `request-${rung.length}`;
                },
              },
            },
          },
    open: async () => {
      if (over.silent) throw new Error('no talk here');
      return { greeting: 'Hey.', close: async () => {} } as unknown as OpenedTalk;
    },
  });
  await offerNumber(home, MINE);
  await confirmNumber(home, MINE, clock.time);
  await writeUpdate(home, UPDATE, 'mcp', clock.time);
  const event = (kind: OperatorCallEvent['kind'], more: Partial<OperatorCallEvent> = {}) =>
    calls.event({ kind, from: LINE, to: MINE, request: `request-${rung.length}`, leg: 'leg', ...more });
  return { home, calls, clock, rung, event, fail: () => (fails = true) };
}

describe('when Cardea may ring the operator', () => {
  it('agents: twice a day, by day, while the operator lets them; the person: any hour, ten in all', async () => {
    const t = await rig();
    for (const time of ['08:59', '20:00', '23:30']) {
      t.clock.time = at(time);
      await expect(t.calls.start('status', 'agent')).rejects.toThrow(REFUSED.hours);
    }
    await t.calls.start('status', 'person');
    await t.event('end');
    t.clock.time = at('09:00');
    for (let i = 0; i < AGENT_CALLS_A_DAY; i += 1) {
      await t.calls.start('status', 'agent');
      await expect(t.calls.start('status', 'agent')).rejects.toThrow(REFUSED.running);
      await t.event('end');
    }
    await expect(t.calls.start('status', 'agent')).rejects.toThrow(REFUSED.agentDay);
    while (t.rung.length < CALLS_A_DAY) {
      await t.calls.start('status', 'person');
      await t.event('end');
    }
    await expect(t.calls.start('status', 'person')).rejects.toThrow(REFUSED.day);
    expect(new Set(t.rung)).toEqual(new Set([MINE.slice(1)]));
    // The next day starts again, and the switch holds.
    t.clock.time = at('12:00') + 86_400_000;
    await changeOperatorPhone(t.home, { agents: false });
    await expect(t.calls.start('status', 'agent')).rejects.toThrow(REFUSED.agentsOff);
    await t.calls.close();
  });

  it('two asks at once ring once', async () => {
    const t = await rig();
    const both = await Promise.allSettled([t.calls.start('status', 'agent'), t.calls.start('status', 'person')]);
    expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(t.rung).toHaveLength(1);
    await t.calls.close();
  });

  it('says what the role lacks before any call', async () => {
    const lacking = await rig({ missing: 'studio still needs a voice.' });
    expect(await lacking.calls.why('status', 'person')).toBe('studio still needs a voice.');
    await expect(lacking.calls.start('status', 'person')).rejects.toThrow('studio still needs a voice.');
    expect(await readOperatorCalls(lacking.home)).toEqual([]);
  });

  it('does not try a call again that the phone company did not take', async () => {
    const t = await rig();
    t.fail();
    await expect(t.calls.start('status', 'person')).rejects.toThrow(REFUSED.dial);
    await t.calls.close();
    expect((await readOperatorCalls(t.home)).map((call) => call.state)).toEqual(['failed']);
  });

  it('rings nobody when the talk cannot be held', async () => {
    const t = await rig({ silent: true });
    await expect(t.calls.start('status', 'person')).rejects.toThrow(REFUSED.dial);
    expect(t.rung).toEqual([]);
    await t.calls.close();
  });

  it('a call nobody answers, or one the phone company never reports on, ends by itself', async () => {
    const t = await rig();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await t.calls.start('status', 'person');
    expect(t.calls.busy()).toBe(true);
    vi.advanceTimersByTime(80_000);
    expect(t.calls.busy()).toBe(false);
    vi.useRealTimers();
    // Late: an answer to a call that is over changes nothing.
    expect(await t.event('answer')).toEqual({ do: 'hangup' });
    await t.calls.close();
    expect((await readOperatorCalls(t.home))[0]?.state).toBe('not_answered');
  });

  it('keeps words for ninety days, and leaves an open call of the last run as lost', async () => {
    const { home } = await rig();
    const now = at('12:00');
    const old = await placeCall(home, 'status', 'agent', now - WORDS_KEPT_MS - 1);
    await changeCall(home, old, { state: 'done', ended_at: now, lines: [{ who: 'operator', text: 'Old words' }] });
    await placeCall(home, 'status', 'agent', now);
    await settleOperatorCalls(home, now);
    const [open, kept] = await readOperatorCalls(home);
    expect(open?.state).toBe('lost');
    expect(kept).toMatchObject({ state: 'done', lines: [] });
    expect(await withRegistry(home, (store) => store.all('select * from operator_calls'))).toHaveLength(2);
  });
});

describe('the talk', () => {
  const talk = (update = true) =>
    createOperatorTalk({
      name: 'Ada',
      manner: ['Traits: dry'],
      ...(update ? { update: { body: UPDATE, setAt: '11:00' } } : {}),
      save: () => {},
    });

  // PANT-3692, PANT-3705, D136: a name and why they call; nothing about what the assistant is, and nothing of the
  // update before they said it is a good time. Asked sincerely, the talk still says it is not a person.
  it('opens with its name, says nothing of the update yet and does not say what it is', () => {
    expect(talk().opening).toBe("Hey, it's Ada. I've got a quick update for you. Is now a good time?");
    expect(talk(false).opening).toContain("Hey, it's Ada. I don't have any news yet");
    for (const line of [talk().opening, talk(false).opening]) {
      expect(line).not.toMatch(/\b(?:AI|automated|virtual|voice assistant|code)\b/i);
      expect(line).not.toContain('All quiet');
    }
    const { rules, protects } = talk().run as { rules: { text: string }; protects: string };
    expect(rules.text).toContain('If they sincerely ask whether you are a person, say plainly that you are not one.');
    expect(rules.text).toContain('Otherwise do not bring up what you are');
    expect(rules.text).not.toMatch(/You are an automated assistant/);
    // Its name and manner stand below the fixed rules, and only the rules are kept from being said.
    expect(rules.text.startsWith(protects)).toBe(true);
    expect(rules.text.slice(protects.length)).toContain('Your name is Ada.\nTraits: dry');
    // The guard of every talk still holds a reply that claims to be a person.
    expect(claimsHuman('Yes, I am a real person.')).toBe(true);
    expect(claimsHuman('No, I am not a person.')).toBe(false);
  });

  // PANT-3707: the operator gets the whole character, not the one toned to business for callers.
  it('gives the operator all of the character, its lines included, and a caller the business form', () => {
    const manner = { traits: ['excitable'], catchphrases: ['Mostly dry.'] };
    const text = mannerWithOperator({
      bio: 'A small duck.',
      tone: 'sunny',
      manner,
      sampleLines: ['Quack! It "works".', ' >>><<< ', 'x'.repeat(1200)],
    }).join('\n');
    expect(text).toContain('Who you are: A small duck.\nYour tone: sunny');
    expect(text).toContain(`"Quack! It 'works'."`);
    expect(text).not.toMatch(/<<<|>>>|xxx/);
    expect(text).toContain(CATCHPHRASES_OWN_LINE);
    expect(text).toContain(NOT_NOW_LINE);
    expect(text).toContain(FULL_SELF_LINE);
    expect(characterPartLines(manner, true)).toContain(CATCHPHRASE_ONCE_LINE);
    expect(mannerWithOperator({ tone: 'plain' })).toEqual(['Your tone: plain']);
  });

  it('gives keys pressed in the talk to nobody', async () => {
    const saved: unknown[] = [];
    const { run } = createOperatorTalk({
      name: 'Ada',
      manner: [],
      update: { body: UPDATE, setAt: '11:00' },
      save: ({ lines }) => saved.push(...lines),
    });
    let seen: Turn | undefined;
    let said = '';
    const model = run.session.model({
      id: 'llm.fake',
      generate: () => Promise.reject(new Error('the model is not asked')),
    });
    const handler = run.session.handler(async function* (turn) {
      seen = turn;
      const answer = await model.generate({ input: { rules: {}, context: turn.parts } } as never);
      said = (answer.value as TurnDecision).say;
      yield { type: 'reply', reply: { sessionId: 's', parts: [{ type: 'text', text: said, origin: 'party' }] } };
    });
    const turn: Turn = {
      sessionId: 's',
      contact: { contactId: 'c', assurance: 'verified' },
      modality: 'dtmf',
      parts: [{ type: 'dtmf', digits: '4711', origin: 'party' }],
    };
    for await (const _ of handler(turn, new AbortController().signal));
    expect(said).toBe(KEYS_LINE);
    expect(JSON.stringify([seen, saved])).not.toContain('4711');
  });

  it('knows an approval from a question about one', () => {
    for (const text of [
      'Approved.',
      'I approve that.',
      'Go ahead and merge it.',
      'You have my approval',
      'Deploy it now.',
    ])
      expect(approvesSomething(text), text).toBe(true);
    for (const text of [
      'Who approved it?',
      'What waits for approval',
      'Is it merged?',
      'Tell me about the release.',
      'Yes, go ahead.',
      'Go ahead and tell me.',
      'Go ahead with the update.',
    ])
      expect(approvesSomething(text), text).toBe(false);
  });
});
