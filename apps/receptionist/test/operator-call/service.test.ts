// PANT-3665: when Cardea may ring the operator, what it keeps, and what the talk does with the update. The limits
// are held in code; the phone company, the role and the model are stand-ins.
import { claimsHuman, type Turn, type TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalSecretBackend } from '../../src/adapters/secrets-local.js';
import { withRegistry } from '../../src/assistants/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import type { OperatorCallEvent } from '../../src/operator-call/leg.js';
import { confirmNumber, offerNumber } from '../../src/operator-call/number.js';
import { approvesSomething, createOperatorTalk, KEYS_LINE, WITHHELD_OPENING } from '../../src/operator-call/run.js';
import {
  AGENT_CALLS_A_DAY,
  CALLS_A_DAY,
  codeLine,
  createOperatorCalls,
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
import { initialised } from '../control/ui/support.js';

const MINE = '+14155550188';
const LINE = '+14155550103';
const at = (time: string) => Date.parse(`2030-01-07T${time}:00Z`);
const UPDATE = operatorUpdateSchema.parse({ headline: 'All quiet', done: ['One', 'Two', 'Three', 'Four'] });

afterEach(() => vi.useRealTimers());

async function rig(over: { missing?: string } = {}) {
  const home = (await initialised()) as HomePath;
  const secrets = createLocalSecretBackend({ home, env: {} });
  const clock = { time: at('12:00'), now: () => clock.time };
  const rung: string[] = [];
  let fails = false;
  const calls = createOperatorCalls({
    home,
    secrets,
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
      throw new Error('no talk here');
    },
  });
  await offerNumber(home, secrets, MINE, '4711');
  await confirmNumber(home, secrets, clock.time);
  await writeUpdate(home, UPDATE, 'mcp', clock.time);
  const event = (kind: OperatorCallEvent['kind'], more: Partial<OperatorCallEvent> = {}) =>
    calls.event({ kind, from: LINE, to: MINE, request: `request-${rung.length}`, leg: 'leg', digits: '', ...more });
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

  it('a call nobody answers, or one the phone company never reports on, ends by itself', async () => {
    const t = await rig();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await t.calls.start('status', 'person');
    expect(t.calls.busy()).toBe(true);
    vi.advanceTimersByTime(80_000);
    expect(t.calls.busy()).toBe(false);
    vi.useRealTimers();
    // Late: a key for a call that is over changes nothing.
    expect(await t.event('code', { digits: '4711' })).toEqual({ do: 'hangup' });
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
  const talk = (withholds: (text: string) => boolean = () => false) =>
    createOperatorTalk({ update: UPDATE, setAt: '11:00', withholds, save: () => {} });

  // PANT-3692, D136: the operator's own phone hears a name, the call they asked for and the code; nothing about what
  // the assistant is. Asked sincerely, the talk still says it is not a person.
  it('opens with the name and the call they asked for, without saying what it is', () => {
    expect(codeLine('Ada')).toBe('Hello, this is Ada, with the call you asked for. Please key in your code.');
    expect(codeLine(undefined)).toBe('Hello, this is the call you asked for. Please key in your code.');
    for (const line of [codeLine('Ada'), codeLine(undefined)]) {
      expect(line).not.toMatch(/\b(?:AI|automated|virtual|voice assistant)\b/i);
    }
    const rules = talk().run.rules as { text: string };
    expect(rules.text).toContain('If they sincerely ask whether you are a person, say plainly that you are not one.');
    expect(rules.text).toContain('Otherwise do not bring up what you are');
    expect(rules.text).not.toMatch(/You are an automated assistant/);
    // The guard of every talk still holds a reply that claims to be a person.
    expect(claimsHuman('Yes, I am a real person.')).toBe(true);
    expect(claimsHuman('No, I am not a person.')).toBe(false);
  });

  it('says three lines of a list and how many more; nothing of an update the guard would hold back', () => {
    expect(talk().opening).toBe(
      'Thank you. All quiet. Done: One. Two. Three. And 1 more. What would you like to know?',
    );
    expect(talk((text) => text.includes('Two')).opening).toBe(WITHHELD_OPENING);
  });

  it('gives keys pressed in the talk to nobody', async () => {
    const saved: unknown[] = [];
    const { run } = createOperatorTalk({
      update: UPDATE,
      setAt: '11:00',
      withholds: () => false,
      save: (lines) => saved.push(...lines),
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
    for (const text of ['Who approved it?', 'What waits for approval', 'Is it merged?', 'Tell me about the release.'])
      expect(approvesSomething(text), text).toBe(false);
  });
});
