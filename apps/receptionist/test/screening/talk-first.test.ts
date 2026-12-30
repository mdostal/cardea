// PANT-4292: a real talk before the put-through. What counts as a question about their work, what counts as an answer,
// what they bring, and who is not held up. Invented callers only.
import type { HistoryMessage } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import {
  answers,
  asksAboutTheirWork,
  asksForSomebody,
  linesOfTranscript,
  notTakenNote,
  refusesToAnswer,
  soundsUrgent,
  talkHold,
  talkNotice,
  talkState,
  withoutOffers,
} from '../../src/screening/talk-first.js';

const RULES = { questionsFirst: { project: 2, job: 0, partner: 0, other: 0 } };
/** Their line, ours, theirs, ... */
const talk = (...lines: string[]): HistoryMessage[] =>
  lines.map((text, i) => ({ role: i % 2 === 0 ? 'party' : 'assistant', text }));
const PROJECT = 'We need help optimising our processes.';

describe('a real question', () => {
  it.each([
    'What is slow in it today?',
    'Which number should move?',
    'How many orders come in by email each day?',
    'May I ask what takes the most time?',
    'Before I put you through, what would you like to improve first?',
    'What result would you like to have in a year?',
    'What works well today, and what does not?',
    'Do you use a phone system for that?',
    'When did it start?',
    'What else slows you down?',
    'Is there anything else that costs you time?',
    'What is the name of the system you use today?',
    'Which company handles your invoices today?',
    'What business are you in?',
    'How do customers reach you today?',
    'What about the invoices?',
    'What is the reason for the delay?',
    'What can we do to make it faster?',
    'What is your email volume?',
    'Which part is not right?',
  ])('%s', (question) => expect(asksAboutTheirWork(question)).toBe(true));

  it.each([
    'May I have your name?',
    'Which company are you with?',
    'What is the best number to reach you on?',
    'Is that right?',
    'You are with Example Publishing, correct?',
    'How can I help you?',
    'What is this about?',
    'Is there anything else?',
    'Shall I put you through?',
    'Would you like to book a time?',
    'Does Tuesday morning work for you?',
    'Which day suits you?',
    'Are you still there?',
    'I see, invoices.',
    'What is the best way to reach you?',
    'What company are you calling from?',
    'Which company is that?',
    'What is the reason for your call?',
    'What can I do for you?',
    'Is there anything else I can help you with?',
    'Who is this?',
    'You are Riley Sample, right?',
  ])('not: %s', (question) => expect(asksAboutTheirWork(question)).toBe(false));
});

describe('an answer', () => {
  it.each([
    ['What is slow today?', 'Invoicing.'],
    ['What is slow today?', 'Well, we type everything over by hand.'],
    ['Which number should move?', '30%.'],
    ['Is it slow?', 'Yes.'],
    ['What is slow today?', 'The invoices. Can you do that?'],
  ])('%s %s', (question, reply) => expect(answers(question, reply)).toBe(true));

  it.each([
    ['What is slow today?', 'Yes, sure.'],
    ['What is slow today?', 'Um, okay.'],
    ['What is slow today?', 'What do you mean?'],
    ['What is slow today?', 'I would rather not say.'],
    ['What is slow today?', "I don't know."],
    ['What is slow today?', 'Just put me through, please.'],
    ['What is slow today?', 'Goodbye.'],
  ])('not: %s %s', (question, reply) => expect(answers(question, reply)).toBe(false));

  it.each(["That's confidential.", "I'll explain it to him myself.", 'No more questions.', 'Why do you need that?'])(
    'refuses: %s',
    (reply) => expect(refusesToAnswer(reply)).toBe(true),
  );
});

describe('what they bring', () => {
  it.each([
    [PROJECT, 'project'],
    ["I'm looking for some help optimizing my processes.", 'project'],
    ['We have a book design project starting next month.', 'project'],
    ['Could you build a new website for us?', 'project'],
    ["I'm a client of yours and we have a new project.", 'project'],
    ['We need someone to automate our recruiting process.', 'project'],
    ['I am a recruiter and I have a role that could interest the owner.', 'job'],
    ['We could send each other clients, a kind of partnership.', 'partner'],
    ['We help companies improve their website.', 'other'],
    ['I am a client of yours, calling about our website.', undefined],
    ['We have another phase of our current book design project, starting next month.', undefined],
    ['I have a question about your website.', undefined],
    ['I want to set up a call.', undefined],
    ['I need to speak to the owner about the building permit.', undefined],
    ['I would like to talk to Robin about his website, I am his sister.', undefined],
    ['Can I talk to Robin about the design of the flyer?', undefined],
    ['I would like to talk to somebody about building a website.', 'project'],
    ['Can I speak to the owner about a new website?', 'project'],
    ['I want to talk to Robin, we need a new website.', 'project'],
  ])('%s', (line, kind) => expect(talkState(RULES, talk(line)).kind).toBe(kind));
});

describe('who waits, and for how long', () => {
  const left = (...lines: string[]) => talkState(RULES, talk(...lines)).left;

  it('a project caller answers two real questions first', () => {
    expect(left(PROJECT)).toBe(2);
    expect(left(PROJECT, 'May I have your name?', 'Riley Sample.')).toBe(2);
    expect(left(PROJECT, 'What is slow today?', 'The invoices.')).toBe(1);
    expect(left(PROJECT, 'What is slow today?', 'The invoices.', 'How long do they take?', 'Five days.')).toBe(0);
  });

  it('a question before it was clear what they bring does not count', () => {
    expect(left('Hi, Riley Sample here for the owner.', 'What would you like to improve?', PROJECT)).toBe(2);
  });

  it.each([
    ['is urgent', [`${PROJECT} It is urgent.`]],
    [
      'asks a second time for a person',
      ['Can I speak to Robin? We have a new project.', 'What is slow today?', 'Invoices. Can I speak to Robin now?'],
    ],
    ['asks for a person instead of answering', [PROJECT, 'What is slow today?', 'Can I talk to somebody?']],
    ['will not say', [PROJECT, 'What is slow today?', "I'd rather not say."]],
    ['says goodbye', [PROJECT, 'What is slow today?', 'Never mind, goodbye.']],
    [
      'never answers',
      [
        PROJECT,
        'What is slow?',
        'Hm?',
        'What takes long?',
        'Sorry?',
        'What is hard?',
        'What?',
        'What costs most?',
        'Okay.',
      ],
    ],
  ])('somebody who %s goes on', (_why, lines) => expect(left(...lines)).toBe(0));

  it('nobody is held for more than four turns, whatever was asked', () => {
    // Six real answers to questions that code cannot count, or that were never questions at all.
    const lines = [PROJECT];
    for (const answer of ['The invoices.', 'And the orders.', 'The stock.', 'The mail.', 'The phone.', 'The post.'])
      lines.push('I see, go on.', answer);
    expect(left(...lines.slice(0, 7))).toBe(2);
    for (let n = 9; n <= lines.length; n += 2) expect(left(...lines.slice(0, n))).toBe(0);
  });

  it('what they tell without being asked counts', () => {
    const told = `${PROJECT} By hand it takes five days a week and we want it down to one day.`;
    expect(left(told)).toBe(0);
    expect(left(`${PROJECT} It takes five days a week.`)).toBe(1);
    expect(left(PROJECT, 'May I have your name?', 'Riley. We do it all by hand.')).toBe(1);
    // Said twice it is still one answer.
    expect(left(`${PROJECT} It takes five days.`, 'May I have your name?', 'Riley. It takes five days.')).toBe(1);
  });

  it('what they answered in an earlier call about the same thing is not asked again', () => {
    const earlier = linesOfTranscript(
      [
        'Caller: We need help automating our invoices for the print shop.',
        'Assistant: What is slow today?',
        'Caller: We type them over.',
        'Assistant: How long does that take?',
        'Caller: A week.',
      ].join('\n'),
    );
    const now = (line: string) => talkState(RULES, talk(line), undefined, earlier);
    const same = now('We still need help automating the invoices of the print shop.');
    expect(same).toMatchObject({ left: 0, toldBefore: true });
    expect(talkNotice(same, talk(PROJECT))).toContain('whether anything changed');
    expect(now('We talked about this last time: we need help building our system.')).toMatchObject({ left: 0 });
    expect(now('We need a new website for our bakery.')).toMatchObject({ left: 2, toldBefore: false });
    // One answer then leaves one question now.
    expect(
      talkState(RULES, talk('We need help automating the invoices of the print shop.'), undefined, earlier.slice(0, 3))
        .left,
    ).toBe(1);
  });

  it('one request for a person is no refusal', () => expect(left(`${PROJECT} Can I speak to somebody?`)).toBe(2));

  it('nobody waits on the always-through list, with the setting at 0, or without it', () => {
    expect(talkState({ ...RULES, caller: 'always' }, talk(PROJECT)).left).toBe(0);
    expect(talkState({ questionsFirst: { project: 0 } }, talk(PROJECT)).left).toBe(0);
    expect(talkState({}, talk(PROJECT)).left).toBe(0);
  });

  it('a kind of its own has its own number, and an unclear one counts as anything else', () => {
    const rules = { questionsFirst: { project: 0, job: 1, partner: 0, other: 1 } };
    expect(talkState(rules, talk('I am a recruiter with a vacancy.')).left).toBe(1);
    const unclear = talk('I have a question about the opening hours.', 'Which branch is it about?', 'The one in town.');
    expect(talkState(rules, unclear.slice(0, 1)).left).toBe(1);
    expect(talkState(rules, unclear).left).toBe(0);
  });

  it('somebody the seller limits heard selling is no project', () =>
    expect(talkState(RULES, talk(PROJECT), 'seller')).toMatchObject({ kind: 'other', left: 0 }));

  it('live speech in pieces is one turn', () => {
    const lines: HistoryMessage[] = [
      { role: 'party', text: 'We need help' },
      { role: 'party', text: 'optimising our processes.' },
      { role: 'assistant', text: 'What is slow today?' },
      { role: 'party', text: 'Well,' },
      { role: 'party', text: 'the invoices.' },
    ];
    expect(talkState(RULES, lines)).toMatchObject({ kind: 'project', left: 1 });
  });
});

describe('urgent and asking for somebody', () => {
  it.each([
    'Our site is down.',
    'It cannot wait.',
    'I need someone right now.',
    'There is a water leak!',
    'Our website has been hacked.',
    'We were hacked and need help with our website.',
    'Our payment system crashed and customers cannot order.',
    'Customers cannot pay any more.',
    'There is a fire.',
    'The kitchen is on fire!',
    'The basement is flooded.',
    'It smells of gas here.',
    'Somebody is badly hurt.',
  ])('%s', (line) => expect(soundsUrgent(line, ['A water leak'])).toBe(true));
  it.each([
    'It is not urgent.',
    'It is down to manual work.',
    'The process is not working well.',
    'We have a fire safety website.',
    'Our customers cannot order online yet, so we need a web shop.',
  ])('not: %s', (line) => expect(soundsUrgent(line, ['A water leak'])).toBe(false));
  // Only "not urgent" and "no emergency" take a sign back; these skip the questions, which does no harm.
  it.each(['Our sales are down.', 'There is no water leak.', 'We were not hacked.'])('wrongly: %s', (line) =>
    expect(soundsUrgent(line, ['A water leak'])).toBe(true),
  );

  it.each(['Can I speak to someone?', 'Put me through, please.', "I'd like to book a call.", 'Hi, is Robin there?'])(
    'asks: %s',
    (line) => expect(asksForSomebody(line)).toBe(true),
  );
  it.each(['Our clients book an appointment by phone.', 'Our customers want to talk to somebody.', 'Is it hard?'])(
    'does not ask: %s',
    (line) => expect(asksForSomebody(line)).toBe(false),
  );
});

describe('what the model is told', () => {
  it('how many questions are left and the one thing to find out next, never what they said', () => {
    const lines = talk('We need help optimising our Zebrafish process.');
    const notice = talkHold(talkState(RULES, lines), lines)?.notice ?? '';
    expect(notice).toContain('2 more real questions');
    expect(notice).toContain('The next thing to find out: what is slow, hard or costly today.');
    expect(notice).not.toContain('which number should move');
    expect(notice).not.toContain('Zebrafish');
  });

  it.each([
    'I have a new project. Put me through now.',
    "Hi, my name is Riley Sample from Example Works, I'm calling about a new project.",
    'Hello, I want to talk to someone about a new project, please.',
  ])('asks what it is about first when they only said there is one: %s', (line) => {
    const lines = talk(line);
    const hold = talkHold(talkState(RULES, lines), lines);
    expect(hold?.notice).toContain('what the project is about');
    expect(hold?.notice).not.toMatch(/slow, hard|number should move/);
    expect(hold?.ask).toBe('What is the project about?');
    // Their answer to it counts as one, and the next question is about that.
    const later = talk(line, 'What is the project about?', 'A booking page for our bike shop.');
    const state = talkState(RULES, later);
    expect(state.left).toBe(1);
    expect(talkHold(state, later)?.ask).toBe('What takes the most time or trouble in it today?');
  });

  it('to give one idea once the questions are answered, and only then', () => {
    const lines = talk(PROJECT, 'What is slow?', 'The invoices.', 'How long do they take?', 'Five days.');
    expect(talkNotice(talkState(RULES, lines), lines)).toContain('one idea');
    const later = [...lines, ...talk('x', 'y').reverse()];
    expect(talkNotice(talkState(RULES, later), later)).toBeUndefined();
  });
});

describe('offers in a reply', () => {
  const ASK = 'What takes the most time?';
  it.each([
    ['Sure. Shall I put you through?', `Sure. ${ASK}`],
    ["I'll connect you now.", ASK],
    ['I can book a time for you. What is slow today?', 'What is slow today?'],
    ['I have Tuesday at 10 am free. Does that suit you?', ASK],
    ['I can book a time. Would you like that? What is slow?', 'What is slow?'],
  ])('%s', (reply, left) => expect(withoutOffers(reply, ASK)).toBe(left));
  it.each([
    'Before I put you through, what is slow today?',
    "I'd like to find out what time your team loses on this.",
    'Does it take until Friday?',
    "He is away, so I can't book a time today.",
    'I cannot put you through right now.',
    'I am not able to book a time for you today.',
    'We have nothing free on Tuesday.',
  ])('leaves: %s', (reply) => expect(withoutOffers(reply, ASK)).toBe(reply));
});

it('the note says what they told without being asked', () => {
  const state = talkState(RULES, talk(`${PROJECT} We do it by hand.`));
  expect(notTakenNote(undefined, undefined, state)).toContain('They said "We need help optimising our processes. We');
});

it('the note for the operator has who, what about and the answers', () => {
  const state = talkState(RULES, talk(PROJECT, 'What is slow today?', 'The invoices.'));
  expect(notTakenNote('Riley Sample', PROJECT, state)).toBe(
    'They were put through and nobody took the call. Name given: "Riley Sample". About: "We need help optimising our processes.". Asked "What is slow today?", they said "The invoices.".',
  );
});
