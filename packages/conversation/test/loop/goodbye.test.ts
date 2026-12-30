// PANT-4295: a party who says goodbye is asked nothing more, and what they left is kept, also when they hang up.
import { describe, expect, it } from 'vitest';
import {
  createDeterministicMonitor,
  createRealtimeGovernor,
  type DecisionAction,
  defaultLimits,
  GOODBYE_WAIT_MS,
  onlyGoodbye,
  type RealtimeGovernorConfig,
  saidGoodbye,
  saysGoodbye,
  type Turn,
} from '../../src/index.js';
import { CONTACT, fakeClock, LINES, replies, SESSION, say, scriptedLlm, start, turn } from './support.js';

const ASK = 'What is the best number to reach you on?';
const take = { type: 'take_message', message: { reason: 'the van is ready' } } as const;
const left = { type: 'take_message', message: { note: 'left' } } as const;

describe('a goodbye', () => {
  it.each([
    'Goodbye.',
    'Good bye!',
    'Okay, thanks, bye.',
    'thanks so much bye bye',
    'Bye Robin!',
    'Bye for now.',
    'Bye everyone, thank you.',
    'Great. Bye. Thank you so much.',
    'Tell him the van is ready. Goodbye.',
    'No, have a nice day.',
    'Have a good one.',
    'You have a great day.',
    'Thank you, have a lovely evening.',
    'thank you for your help have a good day',
    'Okay thanks have a great weekend Robin',
    'All right, talk to you later.',
    'Speak soon.',
    "I'll talk to you tomorrow.",
    'See you.',
    'See you on Tuesday then.',
    'Okay, see you later, thanks.',
    "We'll see you tomorrow.",
    'Take care.',
    'Thanks, take care now.',
    'Good night.',
    'That is it from me, take care.',
    'Yes, that works. See you next week.',
    'Cheers, bye. You too.',
  ])('is "%s"', (said) => expect(saysGoodbye(said)).toBe(true));

  it.each([
    'Before I say goodbye, one question.',
    'One question before I say goodbye.',
    'Bye, oh wait, what are your hours?',
    'Bye?',
    'Bye the way, do you open on Monday',
    'Bye the way',
    'I need to leave a message.',
    'I have to go to the bank first, then I can pay.',
    'I have to go over the numbers with him.',
    'I am calling from Bye Bakery.',
    'This is Bye Bakery.',
    'How do you spell goodbye',
    'He left without saying goodbye.',
    'Can we talk later?',
    'Can we talk later',
    'I would like to talk to you later this week.',
    'That is all.',
    'Take care of the invoice, please.',
    'We already have a good one.',
    'We already have a good one, thanks.',
    'Thank you, we have a good one.',
    'Our nurses take care.',
    'Our nurses take care, that is what we do.',
    'Can I come and see you this week',
    'Can I see you tomorrow',
    'I would like to see you.',
    'Where do I have to go',
    'Which floor do I have to go',
    'Where do I have to go, thanks.',
    'Tell me when I have to go.',
    'It is the report we need to run',
    'It is the report that we need to run.',
    'We need to run it every day.',
    'If nobody answers, I have to go.',
    'When nobody is there, I have to go.',
    'See, you have a problem there.',
    'Did you have a good day',
    'I want him to have a good one.',
    'They said we must leave.',
    'How do you take care',
    'Do you take care',
    'She works at good night shifts.',
    'Thanks, one more question.',
    'Okay.',
    '',
  ])('is not "%s"', (said) => expect(saysGoodbye(said)).toBe(false));

  it('is still one after a thanks on a line of its own, and not after anything else', () => {
    expect(saidGoodbye(['The van is ready.', 'Okay, bye.', 'Thanks.'])).toBe(true);
    expect(saidGoodbye(['Bye.', 'Okay, thank you so much.', 'You too.'])).toBe(true);
    expect(saidGoodbye(['Bye.', 'Oh wait, one thing.', 'Thanks.'])).toBe(false);
    expect(saidGoodbye(['Bye.', 'Okay, the van is blue.'])).toBe(false);
    expect(saidGoodbye(['Thanks.'])).toBe(false);
    expect(saidGoodbye([])).toBe(false);
  });

  it('leaves no question in a reply, and ends it with a goodbye', () => {
    expect(onlyGoodbye('Thank you. What is your number? Goodbye.')).toBe('Thank you. Goodbye.');
    expect(onlyGoodbye('I will pass it on.')).toBe('I will pass it on. Goodbye.');
    expect(onlyGoodbye('What is your number?')).toBe('Goodbye.');
  });
});

const hooks = (seen: (DecisionAction | null)[] = []) => ({
  askBeforeMessage: () => ASK,
  onLeaving: (_state: unknown, how: 'goodbye' | 'hung_up', proposed: DecisionAction | null) => {
    seen.push(proposed);
    return proposed ?? (how === 'goodbye' ? left : undefined);
  },
});

/** The turn loop with the quiet after the last word. */
async function talks(...args: Parameters<typeof start>) {
  const clock = fakeClock();
  const talk = await start({ clock, ...args[0] });
  const quiet = () => {
    clock.advance(GOODBYE_WAIT_MS - 1);
    talk.tick();
    expect(talk.outcome()).toBeUndefined();
    clock.advance(1);
    expect(talk.tick()).toBeUndefined();
  };
  return { talk, quiet, clock };
}

describe('the turn loop', () => {
  it.each([
    [
      'a message that would be asked about',
      say('I will pass it on. Goodbye.', take),
      'I will pass it on. Goodbye.',
      take,
    ],
    ['a reply that asks', say('Sure. What is your number?'), 'Sure. Goodbye.', left],
    ['a question with a message', say('What is your number?', take), 'Goodbye.', take],
  ] as const)('%s ends with a goodbye only, after quiet', async (_name, decision, line, action) => {
    const { talk, quiet } = await talks({ llm: scriptedLlm([decision]), ...hooks() });
    expect(replies(await turn(talk, 'Thanks, bye.'))).toEqual([line]);
    expect(talk.outcome()).toBeUndefined();
    quiet();
    // Nothing is said a second time.
    expect(talk.outcome()).toMatchObject({ action, finalLine: '' });
    expect(talk.signal.aborted).toBe(true);
  });

  it('a put-through that is turned down asks nothing either', async () => {
    const { talk, quiet } = await talks({
      llm: scriptedLlm([say('Connecting you.', { type: 'forward', targetId: 'desk' })]),
      allowedTargets: [{ id: 'desk', label: 'Desk' }],
      gate: () => ({ type: 'take_message', message: {} }),
      askBeforeForward: () => 'May I have your name?',
      ...hooks(),
    });
    expect(replies(await turn(talk, 'Okay, bye.')).join()).not.toMatch(/\?|Connecting/);
    quiet();
    expect(talk.outcome()?.action.type).toBe('take_message');
  });

  it('a goodbye the model does not answer is still answered', async () => {
    const { talk, quiet } = await talks({
      llm: { id: 'llm.none', generate: () => Promise.reject(new Error('down')) },
      ...hooks(),
    });
    expect(replies(await turn(talk, 'Thanks, bye.'))).toEqual(['Goodbye.']);
    quiet();
    expect(talk.outcome()?.action).toEqual(left);
  });

  it('keeps the message it had when they hang up over the question about it', async () => {
    const talk = await start({ llm: scriptedLlm([say('I will pass it on.', take)]), ...hooks() });
    expect(replies(await turn(talk, 'The van is ready.'))).toEqual([ASK]);
    expect(talk.end('caller_ended').action).toEqual(take);
  });

  it('an end the model chooses on a word of parting waits too, and any other word takes it back', async () => {
    const end = { type: 'end', reason: 'completed' } as const;
    const llm = scriptedLlm([say('Goodbye.', end), say('Yes, on Friday.'), say('Goodbye.', end)]);
    const { talk, quiet, clock } = await talks({ llm, ...hooks() });
    expect(replies(await turn(talk, 'So I have to run.'))).toEqual(['Goodbye.']);
    clock.advance(GOODBYE_WAIT_MS - 1000);
    expect(replies(await turn(talk, 'Are you open on Friday?'))).toEqual(['Yes, on Friday.']);
    clock.advance(GOODBYE_WAIT_MS + 1000);
    talk.tick();
    expect(talk.outcome()).toBeUndefined();
    await turn(talk, 'Bye.');
    // A thanks after it gets no answer and no model call.
    expect(replies(await turn(talk, 'Thank you.'))).toEqual([]);
    quiet();
    expect(talk.outcome()?.action).toEqual(end);
  });

  it('is unchanged in the middle of a sentence, and without the hook', async () => {
    const middle = await start({ llm: scriptedLlm([say('Go ahead.')]), ...hooks() });
    expect(replies(await turn(middle, 'Before I say goodbye, one question.'))).toEqual(['Go ahead.']);
    const without = await start({ llm: scriptedLlm([say('I will pass it on.', take)]), askBeforeMessage: () => ASK });
    expect(replies(await turn(without, 'Bye.'))).toEqual([ASK]);
    expect(without.end('caller_ended').action).toEqual({ type: 'end', reason: 'caller_request' });
  });
});

describe('live speech', () => {
  const limits = { ...defaultLimits, maxCostUnits: 1_000_000 };
  function live(overrides: Partial<RealtimeGovernorConfig> = {}) {
    const clock = fakeClock();
    const governor = createRealtimeGovernor(
      {
        limits,
        clock,
        allowedTargets: [],
        scriptedLines: LINES,
        guard: { protectedTexts: [], confidentialTexts: [], forbiddenSubstrings: [], maxOutputChars: 600 },
        monitor: createDeterministicMonitor({ limits, clock }),
        costMapping: { inputText: 1, inputAudio: 1, outputText: 4, outputAudio: 4 },
        quiet: { afterMs: 6000, thenMs: 8000, line: () => 'Are you still there?', goodbye: () => 'Nobody there.' },
        ...hooks(),
        ...overrides,
      },
      { sessionId: SESSION, contact: CONTACT },
    );
    const hears = (text: string) =>
      governor.observe({
        type: 'heard',
        turn: {
          sessionId: SESSION,
          contact: CONTACT,
          modality: 'text',
          parts: [{ type: 'text', text, origin: 'party' }],
        } as Turn,
      });
    return { governor, clock, hears };
  }

  it('takes the message at a goodbye without the question before it', async () => {
    const { governor, clock, hears } = live();
    hears('The van is ready. Bye.');
    const result = await governor.call({ name: 'take_message', arguments: { reason: 'the van is ready' } });
    expect(result).toMatchObject({ code: 'ok', note: expect.stringContaining('stays open') });
    expect(result.ended).toBeUndefined();
    clock.advance(GOODBYE_WAIT_MS);
    expect(governor.tick()).toMatchObject({ verdict: 'end' });
    expect(governor.outcome()?.action).toEqual(take);
  });

  it('an end on a word of parting waits, and what they say next takes it back', async () => {
    const { governor, clock, hears } = live();
    hears('So I have to run.');
    const end = { name: 'end', arguments: { reason: 'completed' } } as const;
    expect((await governor.call(end)).ended).toBeUndefined();
    hears('Oh, one more thing.');
    clock.advance(GOODBYE_WAIT_MS + 500);
    expect(governor.tick()).toBeUndefined();
    // Later, without such a word, the model ends the call as before.
    hears('The van is blue.');
    expect(await governor.call(end)).toMatchObject({ code: 'ok', ended: true });
  });

  it('ends by itself after a goodbye, and never asks whether they are still there', () => {
    const { governor, clock, hears } = live();
    hears('The van is ready. Bye.');
    clock.advance(GOODBYE_WAIT_MS);
    expect(governor.quietLine()).toBeUndefined();
    expect(governor.tick()).toMatchObject({ verdict: 'end', line: 'Goodbye.' });
    expect(governor.outcome()?.action).toEqual(left);
  });

  it('keeps a message that waited for an answer when they hang up', async () => {
    const { governor, hears } = live();
    hears('The van is ready.');
    const asked = await governor.call({ name: 'take_message', arguments: { reason: 'the van is ready' } });
    expect(asked).toMatchObject({ code: 'ask_first', line: ASK });
    expect(governor.end('caller_ended').action).toEqual(take);
  });
});
