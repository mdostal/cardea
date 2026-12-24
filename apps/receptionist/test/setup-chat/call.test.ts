// PANT-3398: setting up on a call. A talk (typed or voice) or a meeting with the interview `setup-chat` writes the
// install's setup chat through the same service as `setup.chat.say` (PANT-3394), so the start page shows the same
// draft changing. Code answers "how do I start?", "I'll be right back", "I'm back" and what only a person can do in
// fixed words; nothing is created on a call; no key reaches the model. Invented names and text only.
import type { LlmAdapter, LlmRequest, LlmResponse, Turn, TurnDecision } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { BACK_LINE, WAIT_LINE } from '../../src/intake/lines.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { intakeBanner, runTalk } from '../../src/operations/interactive/talk.js';
import {
  asksHowToStartHere,
  asksWhatOnlyAPersonDoes,
  CALL_CANNOT_LINE,
  CALL_START_LINE,
  CALL_STOPPED_LINE,
  createSetupCall,
  SETUP_CHAT_INTAKE,
  SETUP_CHAT_PAGE_PATH,
} from '../../src/setup-chat/call.js';
import { createSetupChats } from '../../src/setup-chat/service.js';
import type { SetupDecision } from '../../src/setup-chat/session.js';
import { meetingClock } from '../meetings/rig.js';
import { LINK, type MeetingsHome, meetingsHome } from '../operations/meetings-home.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../support/fake-providers.js';
import type { ScriptedTextMedia } from '../support/scripted-joiner.js';

// Shaped like a key, and put together here so that the repository scan finds none.
const SECRET = ['sk', 'SENTINEL0000000000000000000000'].join('-');
let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

type Change = SetupDecision['changes'][number];
const put = (what: Change['what'], id: string, more: Partial<Change> = {}): Change => ({
  what,
  id,
  name: '',
  manner: '',
  character: '',
  kind: 'unknown',
  job: '',
  assistants: [],
  sure: true,
  ...more,
});

/** The setup chat's model, scripted: what it notes and says, in order. */
function model(steps: readonly Partial<SetupDecision>[]): LlmAdapter & { requests: LlmRequest<unknown>[] } {
  const queue = [...steps];
  const requests: LlmRequest<unknown>[] = [];
  return {
    id: 'llm.openai',
    requests,
    async generate<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
      requests.push(request as LlmRequest<unknown>);
      const step = queue.shift();
      if (step === undefined) throw new Error('the script ran out');
      const value: SetupDecision = {
        changes: [],
        drop: [],
        asks: 'none',
        answers: false,
        pause: false,
        just_do_it: false,
        say: '',
        ...step,
      };
      return { value: value as T, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
    },
  };
}

async function* typed(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

// biome-ignore lint/suspicious/noExplicitAny: the output of an operation, read loosely
type Out = any;
async function installed(): Promise<{ h: FakeInstall; show(): Promise<Out> }> {
  const h = fakeInstall();
  install = h;
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
  const ctx = createOperationContext({ home: h.home, via: 'api', services: h.services });
  return { h, show: () => operations.invoke(ctx, 'setup.chat.show', {}) };
}

async function talk(h: FakeInstall, lines: readonly string[]): Promise<string> {
  const out: string[] = [];
  await runTalk(
    { slug: SLUG, home: h.home, intake: SETUP_CHAT_INTAKE },
    { env: {}, write: (line) => void out.push(line), openStored: h.openTalk, lines: typed(lines) },
  );
  return out.join('\n');
}

describe('what a setup call hears', () => {
  it('knows "how do I start?" and what only a person can do, and leaves the rest to the chat', () => {
    for (const text of ['How do I start?', 'So what do I do next?', 'How does this work?']) {
      expect(asksHowToStartHere(text), text).toBe(true);
    }
    expect(asksHowToStartHere('We start at nine and close at six, how do I start the alarm is another question')).toBe(
      false,
    );
    for (const text of ['Can you switch it on?', 'Press create for me.', 'Go live now.', 'Connect my calendar.']) {
      expect(asksWhatOnlyAPersonDoes(text), text).toBe(true);
    }
    for (const text of ['Add an assistant called Nova.', 'Just set it up.', 'She should be cheerful.']) {
      expect(asksWhatOnlyAPersonDoes(text), text).toBe(false);
    }
  });

  it('a talk says where the plan is, not the interview command', () => {
    expect(intakeBanner(SLUG, SETUP_CHAT_INTAKE)).toContain(SETUP_CHAT_PAGE_PATH);
    expect(intakeBanner(SLUG, 'first-interview')).toContain('cardea intake show');
  });
});

describe('setting up on a call', () => {
  it('fills in the same setup chat the start page shows, with the same rules as typing', async () => {
    const { h, show } = await installed();
    const llm = model([
      {
        changes: [put('assistant', 'new:nova', { name: 'Nova', manner: 'cheerful' })],
        asks: 'assistant_role',
        say: 'Nova it is. What should Nova do?',
      },
      {
        changes: [put('role', 'new:front', { kind: 'external-receptionist', job: 'repairs', assistants: ['a1'] })],
        say: 'Clear.',
      },
    ]);
    h.script(llm);
    const said = await talk(h, ['Call her Nova, cheerful.', 'She takes the repair calls.']);
    // The chat's own words, and the next question chosen in code, as on the page.
    expect(said).toContain('receptionist: Nova it is.');

    const chat = await show();
    expect(chat.state).toBe('open');
    expect(chat.draft.assistants).toHaveLength(1);
    expect(chat.draft.assistants[0]).toMatchObject({ id: 'a1', name: { source: 'said' } });
    expect(chat.draft.roles[0]).toMatchObject({ kind: 'external-receptionist', assistants: ['a1'] });
    expect(chat.ready).toBe(true);
    // The person's words are kept in the chat, as typed lines are, and come back only as marked data.
    expect(JSON.stringify(chat.untrusted ?? chat)).toContain('Call her Nova');
    // Nothing is made on a call: Create stays on the page.
    expect(chat.made).toEqual([]);
    expect(llm.requests).toHaveLength(2);
  });

  it('answers how to start and what it cannot do in its own words, without the model or the draft', async () => {
    const { h, show } = await installed();
    const llm = model([]);
    h.script(llm);
    const said = await talk(h, ['How do I start?', 'Can you switch it on?']);
    expect(said).toContain(CALL_START_LINE);
    expect(said).toContain(CALL_CANNOT_LINE);
    expect(llm.requests).toHaveLength(0);
    expect((await show()).draft.assistants).toEqual([]);
  });

  it('waits when they will be right back, and asks the open question again when they are', async () => {
    const { h } = await installed();
    const llm = model([{ changes: [put('assistant', 'new:nova', { name: 'Nova' })], say: 'Nova it is. Who calls?' }]);
    h.script(llm);
    const said = await talk(h, ['Call her Nova.', 'Hold on, I will be right back.', "OK, I'm back."]);
    expect(said).toContain(WAIT_LINE);
    // The question that was open before the wait is asked again.
    const lines = said.split('\n');
    const before = lines[lines.findIndex((line) => line.includes(WAIT_LINE)) - 1] ?? '';
    const question = before.slice(before.lastIndexOf('. ') + 2);
    expect(question.endsWith('?')).toBe(true);
    expect(said).toContain(`${BACK_LINE} ${question}`);
    expect(llm.requests).toHaveLength(1);
  });

  it('keeps no key: not in the model, the chat or the record', async () => {
    const { h, show } = await installed();
    const llm = model([{ say: 'Thanks. What should your assistant be called?' }]);
    h.script(llm);
    await talk(h, [`My api key is ${SECRET} and we repair bikes.`]);
    expect(JSON.stringify(llm.requests)).not.toContain(SECRET);
    expect(JSON.stringify(await show())).not.toContain(SECRET);
  });
});

describe('setting up in a meeting', () => {
  let meeting: MeetingsHome | undefined;
  afterEach(async () => {
    await meeting?.close();
    meeting = undefined;
  });

  it('a meeting joined with setup-chat writes the same draft the start page shows', async () => {
    meeting = await meetingsHome({ meetingsClock: meetingClock(Date.now()) });
    meeting.script(
      model([{ changes: [put('assistant', 'new:nova', { name: 'Nova', manner: 'cheerful' })], say: 'Nova it is.' }]),
    );
    const service = await meeting.start();
    await meeting.addJoiner();
    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK, intake: SETUP_CHAT_INTAKE });
    expect(joined.status).toBe(200);
    await expect.poll(() => meeting?.link.media.length).toBe(1);
    const room = meeting.link.media[0] as ScriptedTextMedia;
    const said = () => room.spoken.join('\n');
    await expect.poll(said).toContain('What should your assistant be called?');

    room.hear('Call her Nova, cheerful.', 'Sam');
    await expect.poll(said).toContain('Nova it is.');
    const ctx = createOperationContext({ home: meeting.home, via: 'api', services: meeting.services });
    const chat: Out = await operations.invoke(ctx, 'setup.chat.show', {});
    expect(chat.draft.assistants[0]).toMatchObject({ id: 'a1', name: { source: 'said' } });

    room.hear('How do I start?', 'Sam');
    await expect.poll(said).toContain(CALL_START_LINE);
  }, 60_000);
});

describe('the run of a setup call', () => {
  const turn = (text: string): Turn => ({
    sessionId: 's1',
    contact: { contactId: 'contact-fixture-1', assurance: 'claimed' },
    modality: 'text',
    parts: [{ type: 'text', text, origin: 'party' }],
  });

  async function setup() {
    const { h } = await installed();
    const chats = createSetupChats({ registry: h.registry, env: {} });
    const chat = await chats.start(h.home, { fresh: false });
    let now = 1_000_000;
    const clock = { now: () => now };
    const run = createSetupCall({ chats, home: h.home, chat, clock });
    const llm = run.session.model(model([]));
    /** One line heard, through the handler, as the host runs it; what is said back. */
    const hear = async (text: string): Promise<TurnDecision> => {
      let decision: TurnDecision | undefined;
      const inner = async function* (_turn: Turn) {
        decision = (await llm.generate({} as LlmRequest<TurnDecision>)).value;
        yield decision.say;
      };
      for await (const _ of run.session.handler(inner as never)(turn(text), new AbortController().signal)) {
        // what the fake inner handler yields is read from `decision`
      }
      if (decision === undefined) throw new Error('nothing was decided');
      return decision;
    };
    return {
      run,
      hear,
      later: (ms: number) => {
        now += ms;
      },
      now: () => now,
    };
  }

  it('silence is not counted while they are away, and any word ends the wait', async () => {
    const { run, hear, later } = await setup();
    expect((await hear('Hold on, I will be right back.')).say).toBe(WAIT_LINE);
    expect(run.session.waitingUntil?.()).toBeGreaterThan(0);
    later(60_000);
    expect(run.session.waitingUntil?.()).toBeGreaterThan(0);
    expect((await hear('Back.')).say).toContain(BACK_LINE);
    expect(run.session.waitingUntil?.()).toBeUndefined();
  });

  it('ends when they ask to stop the recording, and covers keys in what is recorded', async () => {
    const { run, hear } = await setup();
    // The same words as on any call: asking to stop the recording ends the call.
    const stop = await hear('Please stop recording.');
    expect(stop).toMatchObject({ action: { type: 'end' }, say: CALL_STOPPED_LINE });
    expect(run.session.mask(turn(`the key is ${SECRET}`))).not.toContain(SECRET);
    expect(run.session.mask(turn('we repair bikes'))).toBeUndefined();
  });
});
