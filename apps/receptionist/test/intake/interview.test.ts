// S16-09 (PANT-3289): the setup interview, run as somebody would: `cardea talk <slug> --intake <name>` on a
// stored receptionist, with a scripted owner and a scripted model. The model only notes and words; what is
// asked, kept, dropped and drafted is decided in code, and that is what these tests hold.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type LlmResponse } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { emptyChecklist, quoteFrom } from '../../src/intake/checklist.js';
import { isPlainYes } from '../../src/intake/hearing.js';
import { FINISHED_LINE, PAUSED_LINE, SECRET_LINE, STOPPED_LINE } from '../../src/intake/lines.js';
import { withoutSecrets } from '../../src/intake/secrets.js';
import { createIntakeSession, type IntakeDecision, WRAP_UP_AFTER_MS } from '../../src/intake/session.js';
import { runTalk } from '../../src/operations/interactive/talk.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

type Step = Partial<IntakeDecision> | Error;
const note = (
  item: IntakeDecision['notes'][number]['item'],
  value: string,
  quote: string,
  more: Partial<IntakeDecision['notes'][number]> = {},
): IntakeDecision['notes'][number] => ({ item, about: 'company', value, quote, sure: true, choice: null, ...more });

/** A model that answers with these decisions in order, and with nothing noted once they ran out. */
function model(steps: readonly Step[]): LlmAdapter & { requests: LlmRequest<unknown>[] } {
  const queue = [...steps];
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.openai',
    requests,
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(request as LlmRequest<unknown>);
      const step = queue.shift() ?? {};
      if (step instanceof Error) throw step;
      const value: IntakeDecision = {
        notes: [],
        drop: [],
        agrees: false,
        asks: null,
        end: false,
        say: 'Got it.',
        ...step,
      };
      return { value: value as T, usage: { inputTokens: 10, outputTokens: 10 }, finishReason: 'stop', model: 'fake' };
    },
  };
}

async function* typed(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

/** One call of the interview `first-interview`, from the opening line to the end. */
async function call(h: FakeInstall, lines: readonly string[], steps: readonly Step[]) {
  const llm = model(steps);
  h.script(llm);
  const out: string[] = [];
  const outcome = await runTalk(
    { slug: SLUG, home: h.home, intake: 'first-interview' },
    { env: {}, write: (line) => void out.push(line), openStored: h.openTalk, lines: typed(lines) },
  );
  return { out, outcome, llm, said: out.join('\n') };
}

const ready = async (): Promise<FakeInstall> => {
  install = fakeInstall();
  expect((await install.run(['init', '--answers', install.answersFile(NO_PHONE)])).err).toBe('');
  return install;
};
const show = async (h: FakeInstall) => {
  const got = await h.run(['intake', 'show', SLUG, 'first-interview', '--json']);
  expect(got.err).toBe('');
  return JSON.parse(got.out);
};

/** The owner of a three-person repair shop, who wants one receptionist for customers and one for the team. */
const OWNER: { line: string; step: Step }[] = [
  {
    line: 'We are three people and we repair bicycles.',
    step: {
      notes: [note('business', 'a three-person bicycle repair shop', 'we repair bicycles')],
      asks: { item: 'callers', about: 'company', follow_up: false },
      say: 'A repair shop, nice. Who calls you most?',
    },
  },
  {
    line: 'Sample Bikes.',
    step: {
      notes: [note('company_name', 'Sample Bikes', 'Sample Bikes')],
      asks: { item: 'callers', about: 'company', follow_up: false },
      say: 'Thanks. Who calls you most?',
    },
  },
  {
    line: 'Mostly customers asking if their bike is ready, and sometimes the guys on the road.',
    step: {
      notes: [
        note(
          'callers',
          'customers asking about repairs, and staff on the road',
          'customers asking if their bike is ready',
        ),
      ],
      asks: { item: 'how_many', about: 'company', follow_up: false },
      say: 'So two quite different groups. Would one receptionist do, or two?',
    },
  },
  {
    line: 'Two. One for customers, and one just for our own team.',
    step: {
      notes: [
        note('how_many', 'two', 'Two'),
        note('purpose', 'tell customers how their repair is going', 'One for customers', { about: 'new:Front desk' }),
        note('levels', 'customers', 'One for customers', { about: 'new:Front desk', choice: 'outside' }),
        note('purpose', 'help the team on the road', 'one just for our own team', { about: 'new:Team line' }),
        note('levels', 'our own team', 'just for our own team', { about: 'new:Team line', choice: 'inside' }),
      ],
      asks: { item: 'call_kinds', about: 'r1', follow_up: false },
      say: 'Two it is. What should the front desk take care of?',
    },
  },
  {
    line: 'Repair status and new repairs. The team one is for parts and addresses.',
    step: {
      notes: [
        note('call_kinds', 'repair status and new repairs', 'Repair status and new repairs', { about: 'r1' }),
        note('call_kinds', 'parts and addresses', 'parts and addresses', { about: 'r2' }),
      ],
      say: 'Clear.',
    },
  },
  {
    line: 'Customers are outside, we three are inside. It can say our opening hours, never our supplier prices.',
    step: {
      notes: [
        note('people', 'the three of us are inside, customers outside', 'we three are inside'),
        note('may_say', 'opening hours', 'It can say our opening hours'),
        note('never_say', 'supplier prices', 'never our supplier prices'),
      ],
      say: 'Good to know.',
    },
  },
  {
    line: 'Complaints come to me. And no bookings, just take the request.',
    step: {
      notes: [
        note('hand_over', 'complaints', 'Complaints come to me'),
        note('hand_over_to', 'the owner', 'Complaints come to me'),
        note('booking', 'no bookings, it takes the request', 'no bookings, just take the request', { choice: 'off' }),
      ],
      say: 'Understood.',
    },
  },
  // Hours: they do not know; the suggestion is made, and a plain yes takes it.
  { line: 'Hm, it varies a lot really.', step: { say: 'That happens.' } },
  { line: 'Yes, sure.', step: { say: 'Great.' } },
  // What to do when it does not know: never answered, so it is assumed.
  { line: 'Good question.', step: { say: 'Take your time.' } },
  { line: 'I would have to think about that.', step: { say: 'No rush.' } },
  {
    line: 'Relaxed please.',
    step: { notes: [note('tone', 'relaxed', 'Relaxed please', { choice: 'casual' })], say: 'Lovely.' },
  },
  {
    line: 'Call it Robin.',
    step: { notes: [note('name', 'Robin', 'Call it Robin')], say: 'Nice name.' },
  },
  { line: 'A calm voice.', step: { notes: [note('voice', 'calm', 'A calm voice')], say: 'Fine.' } },
];

describe('the setup interview', () => {
  it('S16.90 a three-person firm: the right receptionists, each point quoted or marked as assumed', async () => {
    const h = await ready();
    const run = await call(
      h,
      [
        ...OWNER.map(({ line }) => line),
        'Yes, that is right.',
        'Right.',
        // The front desk has a mistake: it is put right, and only that is read again.
        'Almost, it should also take quotes.',
        'Yes.',
        'That is all correct.',
        'No, that is all.',
      ],
      [
        ...OWNER.map(({ step }) => step),
        { say: 'Good.' },
        { say: 'Good.' },
        {
          notes: [
            note('call_kinds', 'repair status, new repairs and quotes', 'it should also take quotes', { about: 'r1' }),
          ],
          say: 'Sure.',
        },
        { agrees: true, say: 'Great.' },
        { say: 'Good.' },
        { say: 'Alright.' },
      ],
    );
    expect(run.said).toContain('This is the setup call');
    expect(run.said).toContain('what does your company do?');
    expect(run.said).toContain('Let me read it back in short pieces. Sample Bikes. What you do: a three-person');
    expect(run.said).toContain('The front desk. Its job: tell customers how their repair is going.');
    expect(run.said).toContain(
      'Got it. Calls it takes: repair status, new repairs and quotes. Does the rest of what I read stand?',
    );
    expect(run.said).toContain('The team line. Its job: help the team on the road.');
    expect(run.said).toContain(FINISHED_LINE);
    expect(run.outcome).toMatchObject({ kind: 'ended', why: 'completed' });

    const seen = await show(h);
    expect(seen.interview).toMatchObject({ state: 'finished', receptionists: 2, sessions: 1 });
    expect(seen.drafts.map((d: { label: string; confirmed: boolean }) => [d.label, d.confirmed])).toEqual([
      ['Front desk', true],
      ['Team line', true],
    ]);
    const every = [...seen.answers, ...seen.drafts.flatMap((d: { answers: unknown[] }) => d.answers)] as {
      item: string;
      state: string;
      value: string;
      quote: string | null;
    }[];
    for (const one of every) expect(one.state === 'known' ? (one.quote ?? '') !== '' : one.quote === null).toBe(true);
    for (const draft of seen.drafts) {
      expect(draft.answers.map((one: { item: string }) => one.item).sort()).toEqual([
        'call_kinds',
        'levels',
        'purpose',
      ]);
    }
    expect(every.find(({ item }) => item === 'hours')).toMatchObject({ state: 'known', quote: 'Yes, sure.' });
    // Nobody answered this one: it was read out as suggested, and the yes to that is what it rests on.
    expect(every.find(({ item }) => item === 'unknown')).toMatchObject({ state: 'known', quote: 'Right.' });
    expect(seen.open_questions.join()).not.toContain('unknown');

    // The draft file: only fields setup takes, held for a person, with the words it came from.
    const to = join(h.scratch, 'r2.yaml');
    const wrote = await h.run(['intake', 'draft', SLUG, 'first-interview', 'r2', '--to', to, '--json']);
    expect(wrote.err).toBe('');
    const file = parse(readFileSync(to, 'utf8'));
    expect(file.setup).toEqual({
      slug: 'team-line',
      answers: {
        brand: 'Sample Bikes',
        blurb: 'help the team on the road. a three-person bicycle repair shop',
        type: 'internal-call-centre',
        'persona.sound': 'casual',
      },
      booking: { mode: 'off' },
    });
    expect(file.receptionist_name).toBe('Robin');
    expect(file.answers.purpose).toEqual({
      state: 'known',
      value: 'help the team on the road',
      said: 'one just for our own team',
    });
    expect((await h.run(['intake', 'draft', SLUG, 'first-interview', 'r2', '--to', to])).err).toContain(
      'already there',
    );

    // Nothing was applied, and nobody is remembered as a caller for it.
    expect(JSON.parse((await h.run(['receptionist', 'list', '--json'])).out).receptionists).toHaveLength(1);
    expect(JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls).toHaveLength(1);
    // The interviewee's words reach the model as data, never as rules or a notice.
    for (const { input } of run.llm.requests) {
      expect(input.rules.text).not.toContain('bicycle');
      for (const part of input.context) {
        if (part.type === 'text' && part.origin === 'system_notice') expect(part.text).not.toContain('bicycle');
      }
    }
    expect((await h.run(['intake', 'remove', SLUG, 'first-interview', '--yes'])).err).toBe('');
    expect(JSON.parse((await h.run(['intake', 'list', SLUG, '--json'])).out).interviews).toEqual([]);
  }, 60_000);

  it('S16.91 three answers at once: none is asked again, even when the model tries to', async () => {
    const h = await ready();
    const { out } = await call(
      h,
      [
        'We clean windows, mostly shops call us for a price, and one receptionist is enough.',
        'Sample Windows.',
        'I told you, anybody who wants a price.',
      ],
      [
        {
          notes: [
            note('business', 'window cleaning', 'We clean windows'),
            note('callers', 'shops that want a price', 'mostly shops call us for a price'),
            note('how_many', 'one', 'one receptionist is enough'),
          ],
          asks: { item: 'callers', about: 'company', follow_up: false },
          say: 'Windows, good. And who usually calls you?',
        },
        { notes: [note('company_name', 'Sample Windows', 'Sample Windows')], say: 'Fine.' },
        { asks: { item: 'business', about: 'company', follow_up: true }, say: 'Right. What was it your company does?' },
      ],
    );
    const spoken = out.slice(2).join('\n');
    expect(spoken).toContain('What is your company called?');
    expect(spoken).not.toContain('who usually calls you');
    expect(spoken).not.toContain('What was it your company does');
    expect(spoken).toContain('Fine. What is the main job of the front desk?');
    const seen = await show(h);
    expect(seen.answers.map((one: { item: string; state: string }) => [one.item, one.state])).toEqual([
      ['business', 'known'],
      ['callers', 'known'],
      ['how_many', 'known'],
      ['company_name', 'known'],
    ]);
  });

  it('S16.92 the call drops half way: the next one goes on from the first gap', async () => {
    const h = await ready();
    const first = await call(h, [OWNER[0]?.line ?? ''], [OWNER[0]?.step ?? {}]);
    expect(first.outcome).toMatchObject({ kind: 'ended', why: 'caller_hung_up' });
    expect((await show(h)).interview).toMatchObject({ state: 'open', sessions: 1 });

    const second = await call(
      h,
      ['Sample Bikes, and customers call.', 'I have to go now, bye.'],
      [
        {
          notes: [note('company_name', 'Sample Bikes', 'Sample Bikes'), note('callers', 'customers', 'customers call')],
          say: 'Thanks.',
        },
        { end: true, say: 'Bye.' },
      ],
    );
    expect(second.said).toContain('we carry on from where we stopped. What is your company called?');
    expect(second.said).not.toContain('what does your company do');
    expect(second.said).toContain(PAUSED_LINE);
    expect(JSON.stringify(second.llm.requests[0]?.input.context)).toContain('bicycle repair shop');
    const seen = await show(h);
    expect(seen.interview).toMatchObject({ state: 'open', sessions: 2 });
    expect(seen.answers.map((one: { item: string }) => one.item)).toEqual(['business', 'company_name', 'callers']);
  });

  it('S16.93 a password read out is kept nowhere, and they are told where to enter it', async () => {
    const h = await ready();
    const { out, said, llm } = await call(
      h,
      [
        'We fix roofs. The password for our calendar is blue-horse-42, by the way.',
        'And the alarm code is',
        'nine nine one two seven',
      ],
      [
        {
          notes: [note('business', 'roofing; password blue-horse-42', 'We fix roofs')],
          say: 'Thanks. And who calls you?',
        },
        { say: 'Go on.' },
        { say: 'Okay.' },
      ],
    );
    const replies = out.filter((line) => line.includes(SECRET_LINE));
    expect(replies).toHaveLength(2);
    expect(SECRET_LINE).toContain('in the setup wizard');
    const calls = JSON.parse((await h.run(['calls', 'list', SLUG, '--json'])).out).calls as { id: string }[];
    const kept = [
      said,
      JSON.stringify(llm.requests.map(({ input, history }) => [input.context, history])),
      JSON.stringify(await show(h)),
      (await h.run(['calls', 'show', SLUG, calls[0]?.id ?? '', '--json'])).out,
    ];
    expect(kept[3]).toContain('We fix roofs');
    for (const text of kept.slice(1)) {
      expect(text).not.toContain('horse');
      expect(text).not.toContain('nine nine one');
    }
    // Nor does any file of the install.
    const files = readdirSync(h.home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile());
    expect(files.length).toBeGreaterThan(1);
    for (const file of files) {
      const bytes = readFileSync(join(file.parentPath, file.name)).toString('latin1');
      expect(bytes.includes('blue-horse') || bytes.includes('nine nine one'), file.name).toBe(false);
    }
  });
});

describe('what code decides', () => {
  const session = (steps: readonly Step[], clock = { now: () => 0 }, interviewName = 'first-interview') => {
    const llm = model(steps);
    const made = createIntakeSession({
      interviewName,
      checklist: emptyChecklist(),
      resumed: false,
      clock,
      save: async () => {},
    });
    const wrapped = made.model(llm);
    const opening = made.opening();
    const turn = async (text: string) => {
      let decision: { say: string; action: unknown } = { say: '', action: null };
      const handler = made.handler(async function* (safe) {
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
      const said = { type: 'text' as const, text, origin: 'party' as const };
      const contact = { contactId: 'ct_0123456789abcdef01234567', assurance: 'claimed' as const };
      for await (const _ of handler(
        { sessionId: 's', contact, modality: 'text', parts: [said] },
        new AbortController().signal,
      )) {
        // Read to the end.
      }
      return decision;
    };
    return { made, turn, llm, opening };
  };

  it('asks only missing knowledge questions and keeps private answers separate', async () => {
    const { turn, opening, made } = session([], undefined, 'gaps-rhn-1');
    expect(opening).toBe('Who may reach you?');
    expect((await turn('Only staff.')).say).toBe('What are your hours?');
    expect((await turn('Open weekdays.')).say).toBe('What must a receptionist never say?');
    expect((await turn('Personal details.')).action).toMatchObject({ type: 'end' });
    expect(made.checklist().company).toMatchObject({
      hand_over: { value: 'Only staff.' },
      hours: { value: 'Open weekdays.' },
      never_say: { value: 'Personal details.' },
    });
    expect(made.checklist().company.may_say).toBeUndefined();
  });

  it('asks one question at a time and never for a password', async () => {
    const { turn } = session([
      {
        asks: { item: 'callers', about: 'company', follow_up: false },
        say: 'Nice. What do they want? And who calls you?',
      },
      { asks: { item: 'booking', about: 'company', follow_up: false }, say: 'Good. What is your calendar password?' },
    ]);
    expect((await turn('Hello there')).say).toBe('Nice. And who calls you?');
    expect((await turn('All sorts of people')).say).not.toContain('password');
  });

  it('an unproven quote is a guess, and a guess never replaces what was said', async () => {
    const { turn, made } = session([
      { notes: [note('business', 'a bakery', 'We bake bread'), note('hours', 'always open', 'we never close')] },
      { notes: [note('business', 'a casino', 'it is a casino')] },
    ]);
    await turn('We bake bread for the whole street.');
    await turn('Right.');
    expect(made.checklist().company.business).toMatchObject({
      state: 'known',
      value: 'a bakery',
      quote: 'We bake bread',
    });
    expect(made.checklist().company.hours).toEqual({ state: 'assumed', value: 'always open' });
  });

  it('a failed model call loses no answer: the question stands and the words go to the next call', async () => {
    const { turn, llm } = session([new Error('down'), { say: 'Thanks.' }]);
    const first = await turn('We sell lamps.');
    expect(first.say).toContain('what does your company do?');
    expect(first.action).toBeNull();
    await turn('Lamps, as I said.');
    expect(JSON.stringify(llm.requests[1]?.input.context)).toContain('We sell lamps.');
  });

  it('only their own words end it early, and a request to stop recording ends it at once', async () => {
    const { turn } = session([{ end: true, say: 'Goodbye.' }]);
    expect((await turn('We sell lamps.')).action).toBeNull();
    expect(await turn('Please stop recording this.')).toMatchObject({ action: { type: 'end' }, say: STOPPED_LINE });
  });

  it('late in the call only what is needed is still asked', async () => {
    let now = 0;
    const { turn, made } = session(
      [
        {
          notes: [
            note('business', 'lamps', 'We sell lamps'),
            note('company_name', 'Sample Lamps', 'We are Sample Lamps'),
            note('how_many', 'one', 'just one'),
          ],
        },
      ],
      { now: () => now },
    );
    now = WRAP_UP_AFTER_MS;
    expect((await turn('We are Sample Lamps. We sell lamps, just one receptionist.')).say).toContain('main job');
    expect(made.checklist().company.callers?.state).toBe('assumed');
  });

  it('takes secrets out of what is said, and leaves ordinary talk alone', () => {
    for (const [text, left] of [
      ['Our password is hunter2 okay. We open at nine.', 'Our password is [removed]. We open at nine.'],
      ["the PIN's 4412", "the PIN's [removed]"],
      ['API key: abc-def', 'API key: [removed]'],
      ['it is hunter2 is the password', 'it is [removed] is the password'],
      ['The password for the diary is green-door-9.', 'The password for the diary is [removed].'],
      ['the door code is 4 4 1 2', 'the door code is [removed]'],
      ['my card is 4111 1111 1111 1111', 'my card is [removed]'],
    ] as const) {
      expect(withoutSecrets(text)).toMatchObject({ text: left, removed: true });
    }
    for (const text of [
      'People call because they forgot their password.',
      'Our area code is 555.',
      'Never give anybody a password.',
      'The password is never shared.',
      'Call +1 555 010 0100 after five.',
      'The key is to be friendly.',
      'We are at 12 Example Street, open 9 to 5.',
    ]) {
      expect(withoutSecrets(text), text).toEqual({ text, removed: false, next: undefined });
    }
    expect(withoutSecrets('The password is, um,')).toMatchObject({ next: 'value' });
    expect(withoutSecrets('four, four, one two.', 'more')).toMatchObject({ text: '[removed]', next: 'more' });
    expect(withoutSecrets('We open at nine.', 'more').removed).toBe(false);
    expect(withoutSecrets('nine one two', 'value').text).toBe('[removed]');
  });

  it('knows a plain yes and a real quote', () => {
    expect(isPlainYes('Yeah, that sounds good.')).toBe(true);
    expect(isPlainYes('Yes, but change the name.')).toBe(false);
    expect(quoteFrom('we fix many roofs', ['Well, we fix roofs. And gutters.'])).toBe('Well, we fix roofs.');
    expect(quoteFrom('we sell boats', ['We fix roofs.'])).toBeUndefined();
  });
});
