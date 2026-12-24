// S16-09 (PANT-3289): a typed interview somebody held with a real model, replayed turn by turn. The scripted
// model makes the same mistakes that one made (an answer filed under the wrong item, half of one dropped, a
// correction kept out of the read-back, the same question in other words). What the person hears and what the
// draft holds must be right all the same. The company and the people are placeholders.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type LlmResponse } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type Checklist, emptyChecklist } from '../../src/intake/checklist.js';
import { draftFile, draftsOf, NEEDS_A_PERSON, openQuestionsOf } from '../../src/intake/draft.js';
import { insiderRule, isUnsure, takesLeave, toldIn, unfiledIn } from '../../src/intake/hearing.js';
import type { ItemId } from '../../src/intake/items.js';
import { FINISHED_LINE, wordsIn } from '../../src/intake/lines.js';
import { linesOf } from '../../src/intake/readback.js';
import { withoutNumbers } from '../../src/intake/secrets.js';
import { createIntakeSession, type IntakeDecision } from '../../src/intake/session.js';

type Note = IntakeDecision['notes'][number];
const note = (item: ItemId, value: string, quote: string, more: Partial<Note> = {}): Note => ({
  item,
  about: 'company',
  value,
  quote,
  sure: true,
  choice: null,
  ...more,
});
type Turn = [line: string, step: Partial<IntakeDecision>];
const asks = (item: ItemId, about = 'company', follow_up = false) => ({ item, about, follow_up });

async function interview(turns: readonly Turn[], checklist: Checklist = emptyChecklist()) {
  const queue = turns.map(([, step]) => step);
  const requests: LlmRequest<unknown>[] = [];
  const llm: LlmAdapter = {
    id: 'llm.fake',
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(request as LlmRequest<unknown>);
      const base: IntakeDecision = { notes: [], drop: [], agrees: false, asks: null, end: false, say: 'Got it.' };
      const value = { ...base, ...queue.shift() } as T;
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
    },
  };
  const made = createIntakeSession({
    checklist,
    resumed: false,
    clock: { now: () => 0 },
    timeZone: 'America/New_York',
    save: async () => {},
  });
  const model = made.model(llm);
  const talk = [`Cardea: ${made.opening()}`];
  const replies: string[] = [];
  let ended = false;
  for (const [text] of turns) {
    const handler = made.handler(async function* (safe) {
      const { value } = await model.generate({
        input: { rules: {} as never, context: safe.parts },
        history: [],
        schema: {} as never,
        maxOutputTokens: firstNumberLimits.maxTokensPerTurn,
        timeoutMs: 1000,
        signal: new AbortController().signal,
        noTools: {} as never,
      });
      const decision = value as unknown as { say: string; action: unknown };
      replies.push(decision.say);
      ended = decision.action !== null;
      yield { type: 'end', sessionId: 's', reason: 'x' };
    });
    const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
    const parts = [{ type: 'text' as const, text, origin: 'party' as const }];
    for await (const _ of handler({ sessionId: 's', contact, modality: 'text', parts }, new AbortController().signal)) {
      // Read to the end.
    }
    talk.push(`Person: ${text}`, `Cardea: ${replies.at(-1)}`);
    if (ended) break;
  }
  return { talk, replies, requests, ended, list: made.checklist() };
}

const SALES = 'The sales people should be turned down politely.';
const PRACTICE: Turn[] = [
  [
    'We are a small dental practice, two dentists and a hygienist.',
    {
      notes: [note('business', 'a small dental practice, two dentists and a hygienist', 'a small dental practice')],
      asks: asks('callers'),
      say: 'Sounds like a close team. Who usually calls you?',
    },
  ],
  [
    'Sample Dental.',
    {
      notes: [note('company_name', 'Sample Dental', 'Sample Dental')],
      asks: asks('callers'),
      say: 'Nice. Who usually calls you?',
    },
  ],
  [
    'Mostly patients who want to book or move an appointment, some are in pain, and a lot of sales people.',
    {
      notes: [
        note(
          'callers',
          'patients who book or move appointments, some in pain, and a lot of sales people',
          'Mostly patients who want to book or move an appointment, some are in pain, and a lot of sales people',
        ),
      ],
      asks: asks('how_many'),
      say: 'That is quite a mix. Would one receptionist do?',
    },
  ],
  ["I don't know, what would you suggest?", { say: 'Happy to suggest something.' }],
  [
    'Just one. It answers when the front desk is busy or closed.',
    {
      notes: [
        note('how_many', 'one', 'Just one'),
        note(
          'purpose',
          'answer when the front desk is busy or closed',
          'It answers when the front desk is busy or closed',
          {
            about: 'new:Receptionist',
          },
        ),
      ],
      // The first of three wordings of the same question.
      asks: asks('call_kinds', 'r1'),
      say: 'Good. What kinds of calls should it handle?',
    },
  ],
  ['Yes.', { asks: asks('call_kinds', 'r1', true), say: 'So every call, or only some?' }],
  [
    'Mostly outside callers. If one of us calls it can just take a message.',
    {
      // Half of it is dropped.
      notes: [note('levels', 'mostly outside callers', 'Mostly outside callers', { about: 'r1', choice: 'outside' })],
      say: 'Makes sense.',
    },
  ],
  [
    'Our own people are the two dentists and Sam.',
    { notes: [note('people', 'the two dentists and Sam', 'the two dentists and Sam')], say: 'Clear.' },
  ],
  [
    'It can tell people our opening hours, where we are, and that we take new patients.',
    {
      // Filed as the calls it takes.
      notes: [
        note('call_kinds', 'tell opening hours, location', 'It can tell people our opening hours', { about: 'r1' }),
      ],
      say: 'Useful.',
    },
  ],
  [
    'Never anything about a patient, not even whether somebody is one, and no medical advice.',
    {
      notes: [
        note(
          'never_say',
          'anything about a patient, not even whether somebody is one, and medical advice',
          'Never anything about a patient, not even whether somebody is one, and no medical advice',
        ),
      ],
      say: 'Understood.',
    },
  ],
  [
    'Anybody in pain or bleeding goes to a person right away.',
    {
      notes: [note('hand_over', 'anybody in pain or bleeding, right away', 'in pain or bleeding goes to a person')],
      say: 'Of course.',
    },
  ],
  [
    'Sam does, on 555 010 0100.',
    { notes: [note('hand_over_to', 'Sam, on 555 010 0100', 'Sam does, on 555 010 0100')], say: 'Thanks.' },
  ],
  [
    'It can offer a time, but Sam confirms it.',
    {
      notes: [
        note('booking', 'it offers a time and Sam confirms it', 'It can offer a time, but Sam confirms', {
          choice: 'hold',
        }),
      ],
      say: 'Good.',
    },
  ],
  [
    'Monday to Friday, eight to five.',
    {
      notes: [
        note('hours', 'Monday to Friday, eight to five', 'Monday to Friday, eight to five'),
        // Nobody said this.
        note('time_zone', 'Pacific time', 'Monday to Friday, eight to five'),
      ],
      say: 'Noted.',
    },
  ],
  [
    'It should say so and take a message.',
    { notes: [note('unknown', 'it says so and takes a message', 'say so and take a message')], say: 'Sure.' },
  ],
  [
    'Friendly and calm. Call it Robin.',
    {
      notes: [
        note('tone', 'friendly and calm', 'Friendly and calm', { choice: 'casual' }),
        note('name', 'Robin', 'Call it Robin'),
      ],
      say: 'Robin it is.',
    },
  ],
  ['A warm one.', { notes: [note('voice', 'a warm voice', 'A warm one')], say: 'Lovely.' }],
];
/** The read-back: a yes to each piece but the last, where the correction comes. */
const READ: Turn[] = [
  ['Yes.', { say: 'Great.' }],
  ['Yes, right.', { say: 'Good.' }],
  ['Right.', { say: 'Good.' }],
];

describe('the interview somebody held with a real model, replayed', () => {
  it('hears the whole of every answer, proposes in place of asking again, and reads back what it holds', async () => {
    const run = await interview([
      ...PRACTICE,
      ...READ,
      // The model writes nothing down for it.
      [SALES, { say: 'I will note that.' }],
      ['ok', { say: 'Great.' }],
      ['Yes.', { say: 'Good.' }],
      ['No, that is all.', { say: 'Alright.' }],
    ]);
    const out = process.env.INTAKE_TRANSCRIPT_DIR;
    if (out !== undefined) {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'transcript.txt'), `${run.talk.join('\n')}\n`);
      const [first] = draftsOf(run.list);
      if (first) writeFileSync(join(out, 'draft.yaml'), draftFile(run.list, first));
    }
    const heard = run.replies.join('\n');
    const last = run.replies.at(-1);
    expect(last).toBe(FINISHED_LINE);
    expect(run.ended).toBe(true);

    // 1. The company's name is asked right after what it does, and is not the receptionist's.
    expect(run.replies[0]).toBe('Sounds like a close team. What is your company called?');
    const [draft] = draftsOf(run.list);
    if (draft === undefined) throw new Error('no draft');
    expect(draft.setup.answers.brand).toBe('Sample Dental');
    const file = parse(draftFile(run.list, draft));
    expect(file.receptionist_name).toBe('Robin');
    expect(file.setup.answers.brand).toBe('Sample Dental');

    // 2. The correction is what the next reply says, not the same text again.
    const at = run.talk.indexOf(`Person: ${SALES}`);
    expect(run.talk[at + 1]).toBe(
      'Cardea: Got it. Also: The sales people should be turned down politely. Does the rest of what I read stand?',
    );

    // 3. Everything in the draft was heard, in pieces of at most 60 words that each end in a question.
    for (const text of [
      'Sample Dental.',
      'two dentists and a hygienist',
      'the two dentists and Sam',
      'our opening hours, where we are, and that we take new patients',
      'not even whether somebody is one, and medical advice',
      'in pain or bleeding',
      'Who takes those: Sam.',
      'Sam confirms it',
      'Hours: Monday to Friday, eight to five, New York time.',
      "When it doesn't know: it says so and takes a message.",
      'How it sounds: friendly and calm.',
      'Its name: Robin.',
      'a warm voice',
      'Its job: answer when the front desk is busy or closed.',
      'if one of us calls it can just take a message',
    ]) {
      expect(heard, text).toContain(text);
    }
    const pieces = run.replies.filter((say) => say.endsWith('Is that right so far?') || say.endsWith('Is that right?'));
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    for (const piece of pieces) expect(wordsIn(piece), piece).toBeLessThanOrEqual(60);
    expect(draft.confirmed).toBe(true);

    // 4. What it may tell people is there and known, and the calls it takes are calls.
    const answers = Object.fromEntries(draft.items.map((one) => [one.item, one]));
    expect(answers.may_say).toMatchObject({
      state: 'known',
      value: 'our opening hours, where we are, and that we take new patients',
    });
    expect(answers.call_kinds?.value).toContain('sales people');
    expect(heard).not.toContain('Calls it takes: tell');
    // Turning sales calls down is no selling job: the research suggested is the defaults (PANT-3342).
    expect(file.suggested_research).toEqual({ in_calls: 'when_hosting', depth: 'basic', drive: false });

    // 5. Both halves.
    expect(answers.levels?.value).toBe('mostly outside callers; if one of us calls it can just take a message');

    // 6. The calls are proposed once and not asked about in other words.
    expect(heard.match(/So the receptionist takes all of those: patients who book/g)).toHaveLength(1);
    expect(heard).not.toMatch(/what kinds of call|every call, or only some/i);

    // 7. This machine's zone is suggested with the hours; the one nobody said is not taken.
    expect(heard).toContain("What are your working hours? I'd go by New York time, if that is right for you.");
    expect(answers.time_zone).toMatchObject({ state: 'known', value: 'America/New_York' });
    expect(JSON.stringify(run.list)).not.toContain('Pacific');

    // 8. Who takes the urgent calls is asked once; the number is for the wizard.
    expect(heard.match(/who takes those calls\?/g)).toHaveLength(1);
    expect(file.needs_a_person).toContain('Enter the number to forward to in the setup wizard.');
    expect(JSON.stringify(run.list)).not.toMatch(/555|0100/);
    expect(draftFile(run.list, draft)).not.toMatch(/555|0100/);

    // About 25 exchanges: well inside the 15 to 25 minutes.
    expect(run.replies.length).toBeLessThanOrEqual(26);
    // What they said is never in a notice of the system.
    for (const { input } of run.requests) {
      for (const part of input.context) {
        if (part.type !== 'text' || part.origin !== 'system_notice') continue;
        expect(part.text).not.toMatch(/dentist|Robin|sales people/);
      }
    }
  });

  it('without a company name the draft has no brand and says so; the receptionist keeps its own name', async () => {
    const { list } = await interview([
      ['We mend kites.', { notes: [note('business', 'kite repairs', 'We mend kites')], say: 'Fun.' }],
      ['Hm.', {}],
      ['Not sure.', {}],
      [
        'Just one, and call it Robin.',
        { notes: [note('how_many', 'one', 'Just one'), note('name', 'Robin', 'call it Robin')] },
      ],
    ]);
    const [draft] = draftsOf(list);
    expect(draft?.setup.answers).not.toHaveProperty('brand');
    expect(draft?.receptionistName).toBe('Robin');
    expect(openQuestionsOf(list).join('\n')).toContain('company_name: not given (what the company is called');
  });

  it('a correction filed where it belongs is read back alone, and lines agreed before are not read again', async () => {
    const run = await interview([
      ...PRACTICE,
      ...READ,
      ['No.', { say: 'Oh.' }],
      [
        'We also open on Saturday morning.',
        {
          notes: [
            note('hours', 'Monday to Friday, eight to five, and Saturday morning', 'We also open on Saturday morning'),
          ],
        },
      ],
      ['Yes.', {}],
      ['Yes.', {}],
      ['No.', {}],
    ]);
    expect(run.replies.at(-5)).toBe('Oh. What should I change?');
    expect(run.replies.at(-4)).toBe(
      'Got it. Hours: Monday to Friday, eight to five, and Saturday morning, New York time. Does the rest of what I read stand?',
    );
    expect(run.replies.at(-2)).toContain('Is there anything I have not asked');
    expect(run.replies.join('\n').match(/What you do:/g)).toHaveLength(1);
    expect(draftsOf(run.list)[0]?.confirmed).toBe(true);
  });

  it('a piece nobody agrees to is left open after a few tries, and never counted as agreed', async () => {
    const run = await interview([...PRACTICE, ['Hm.', {}], ['What was that again?', {}], ['Hm.', {}]]);
    expect(run.replies.at(-3)).toContain('Is what I read out right');
    expect(run.replies.at(-2)).toContain('Once more. Sample Dental.');
    expect(run.replies.at(-1)).not.toContain('Sample Dental');
    expect(draftsOf(run.list)[0]?.confirmed).toBe(false);
    expect(draftsOf(run.list)[0]?.open).toContain('Not all of what was read back was agreed to yet.');
  });

  it('a long answer is split over pieces and never cut', () => {
    const list = emptyChecklist();
    const points = Array.from({ length: 60 }, (_, at) => `point${at}`);
    list.company.never_say = { state: 'known', value: points.join(', '), quote: 'x' };
    const lines = linesOf(list);
    expect(lines.length).toBeGreaterThan(1);
    const whole = lines.map(({ text }) => text).join(' ');
    for (const point of points) expect(whole).toMatch(new RegExp(`\\b${point}\\b`));
    for (const { text } of lines) expect(wordsIn(text)).toBeLessThanOrEqual(40);
  });

  it('a sentence nobody filed is kept, shown to the model again, and listed in the draft', async () => {
    const run = await interview([
      ['We mend kites.', { notes: [note('business', 'kite repairs', 'We mend kites')] }],
      [
        'Sample Kites. The lawyers phone every Tuesday about the lease.',
        {
          notes: [note('company_name', 'Sample Kites', 'Sample Kites')],
        },
      ],
      ['Schools and children.', { notes: [note('callers', 'schools and children', 'Schools and children')] }],
    ]);
    expect(run.list.unfiled).toEqual(['The lawyers phone every Tuesday about the lease.']);
    expect(JSON.stringify(run.requests[2]?.input.context)).toContain('said_but_not_filed');
    expect(openQuestionsOf(run.list).join()).toContain('see also_said');
  });

  it('a first job described after one was agreed on is that one, not a second receptionist', async () => {
    const { list } = await interview([
      [
        'We mend kites as Sample Kites. One will do.',
        {
          notes: [
            note('business', 'kite repairs', 'We mend kites'),
            note('company_name', 'Sample Kites', 'Sample Kites'),
            note('how_many', 'one', 'One will do'),
          ],
        },
      ],
      [
        'It takes repair requests.',
        { notes: [note('purpose', 'take repair requests', 'It takes repair requests', { about: 'new:Repair line' })] },
      ],
    ]);
    expect(draftsOf(list).map(({ id, label }) => [id, label])).toEqual([['r1', 'Repair line']]);
  });

  it('a yes to what was read out adds nothing, and no goodbye comes before the end', async () => {
    const yes: Turn = [
      'Ok.',
      {
        agrees: true,
        notes: [
          note('other', 'agreed to the read-back', 'Ok.'),
          note('business', 'a small dental practice, two dentists and a hygienist', 'Ok.'),
        ],
        say: 'We are all done, and thank you for your time! Have a wonderful day!',
      },
    ];
    const run = await interview([...PRACTICE, ...READ, yes, yes, yes, yes]);
    expect(run.list.company.other?.value ?? '').not.toContain('agreed');
    expect(run.list.company.business?.quote).not.toBe('Ok.');
    for (const reply of run.replies.slice(0, -1))
      expect(reply).not.toMatch(/all done|wonderful day|thank you for your time/i);
  });

  it('hears that somebody is unsure, and that the model says goodbye', () => {
    expect(isUnsure("Hmm, I don't know, what would you suggest?")).toBe(true);
    expect(isUnsure('I know what I want.')).toBe(false);
    expect(takesLeave('Have a wonderful day!')).toBe(true);
    expect(takesLeave("We're all set.")).toBe(true);
    expect(takesLeave('That sounds like a busy day.')).toBe(false);
    expect(takesLeave('Monday is a busy day for everybody.')).toBe(false);
  });

  it('tells apart what may be told, a rule for their own people, and a phone number', () => {
    expect(toldIn('It can tell people our opening hours.')?.value).toBe('our opening hours');
    expect(toldIn('They can let callers know we have parking.')?.value).toBe('we have parking');
    for (const text of [
      'It should say so and take a message.',
      'It can never tell people our prices.',
      'It should take bookings.',
      'Can it tell people our hours?',
    ]) {
      expect(toldIn(text), text).toBeUndefined();
    }
    expect(insiderRule('If one of us calls it can just take a message.')).toMatchObject({ onlyMessage: true });
    expect(insiderRule('When our staff ring, it can look up an address.')).toMatchObject({ onlyMessage: false });
    expect(insiderRule('When we call back, it is late.')).toBeUndefined();
    expect(withoutNumbers('Sam, +1 555 010 0100')).toBe('Sam, [number]');
    expect(withoutNumbers('five five five oh one oh oh one oh oh')).toBe('[number]');
    expect(withoutNumbers('open 9 to 5, 24 people')).toBe('open 9 to 5, 24 people');
    expect(unfiledIn('Yes, that is right. Good question.', [])).toEqual([]);
    expect(NEEDS_A_PERSON.join()).toContain('number to forward to');
  });
});
