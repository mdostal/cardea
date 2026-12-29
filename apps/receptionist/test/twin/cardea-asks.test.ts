// so-21 (PANT-3845) — before Cardea answers for the owner, it asks the owner's twin what may be said.
// Given no twin is chosen, When Cardea runs, Then it works as today: nothing is asked and nothing is added.
// Given the twin does not answer, When a call comes, Then the call goes on and the model is told to say "Let me check".
// Given a caller asks about something private, When Cardea answers, Then it is never told.
// What the twin said lasts the call only. The twin is a made-up person behind a fake of Sosia's documented door.
import { defaultLimits, type LlmAdapter, type LlmRequest, type ReplyEvent, type Turn } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { twinNone } from '../../src/adapters/twin/none.js';
import { SOSIA_FIND_TOOL, sosiaEnv, sosiaTwin, twinSosia } from '../../src/adapters/twin/sosia.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import { createConversationHost } from '../../src/channels/host.js';
import { askTwin, parseTwinAnswer, TWIN_NONE_ID, type Twin, type TwinLink } from '../../src/contracts/twin.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import {
  startTwinSession,
  TWIN_CHECKING_NOTICE,
  TWIN_DATA_MAX_CHARS,
  TWIN_NOTHING_NOTICE,
} from '../../src/twin/session.js';
import { baseConfig } from '../screening/fixtures.js';
import { AVERY_PIECES, createFakeSosia, PRIVATE_WORDS } from '../support/fake-sosia.js';

const NOW = Date.parse('2026-12-14T08:00:00.000Z');
const contact = { contactId: '+15550100123', assurance: 'carrier_attested' as const };

const partyTurn = (text: string): Turn => ({
  sessionId: 'sess-twin',
  contact,
  modality: 'text',
  parts: [{ type: 'text', text, origin: 'party' }],
});

async function replies(gen: AsyncIterable<ReplyEvent>): Promise<string[]> {
  const texts: string[] = [];
  for await (const ev of gen)
    if (ev.type === 'reply') texts.push(ev.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
  return texts;
}

/** A model that says the given lines in turn and keeps every context it was shown, whole. */
function scriptedModel(lines: readonly string[]) {
  const seen: { notices: string; memory: string; all: string }[] = [];
  const llm: LlmAdapter = {
    id: 'llm.capture',
    async generate<T>(req: LlmRequest<T>) {
      const of = (origin?: string) =>
        req.input.context
          .filter((p) => p.type === 'text' && (origin === undefined || p.origin === origin))
          .map((p) => (p.type === 'text' ? p.text : ''))
          .join('\n');
      seen.push({ notices: of('system_notice'), memory: of('memory'), all: JSON.stringify(req) });
      return {
        value: { say: lines[Math.min(seen.length - 1, lines.length - 1)], action: null, facts: {} } as T,
        usage: { inputTokens: 10, outputTokens: 10 },
        finishReason: 'stop',
        model: 'capture',
      };
    },
  };
  return { llm, seen };
}

function hostWith(llm: LlmAdapter, twin?: () => Promise<Twin | undefined>) {
  const clock = { now: () => NOW };
  const safety = createSafetyFactories({ limits: defaultLimits, clock });
  return createConversationHost({
    loadConfig: async () => baseConfig(),
    llm: async () => llm,
    clock,
    newId: () => 'sess-twin',
    outcomeSink: { record: async () => {} },
    guardFactory: safety.guardFactory,
    monitorFactory: safety.monitorFactory,
    limits: defaultLimits,
    ...(twin === undefined ? {} : { twin }),
  });
}

/** A twin whose every connection counts, and whose links are kept to be checked. */
function countingTwin(make: () => TwinLink | Promise<TwinLink>) {
  let opens = 0;
  const twin: Twin = {
    async open() {
      opens += 1;
      return make();
    },
  };
  return {
    twin,
    get opens() {
      return opens;
    },
  };
}

describe('so-21: the setting is off', () => {
  it('twin is a capability whose default asks nobody', async () => {
    expect(CAPABILITY_IDS).toContain('twin');
    const ids = ADAPTERS.filter((a) => a.capability === 'twin').map((a) => a.id);
    expect(ids).toEqual([TWIN_NONE_ID, 'twin.sosia']);
    expect(twinNone.id).toBe(TWIN_NONE_ID);
    await expect(twinNone.create({} as never, {})).resolves.toBeUndefined();
  });

  it('with no twin, and with twin.none, the model sees exactly what it saw before', async () => {
    const before = scriptedModel(['Hello, how can I help?']);
    const live0 = await hostWith(before.llm).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    await replies(live0.handler(partyTurn('What does the owner work on?'), AbortSignal.timeout(5_000)));
    await live0.finish({ by: 'caller_hung_up' });

    const none = scriptedModel(['Hello, how can I help?']);
    const live1 = await hostWith(none.llm, async () => undefined).begin({
      channelSessionRef: 'ch-1',
      contact,
      mode: 'screen',
    });
    await replies(live1.handler(partyTurn('What does the owner work on?'), AbortSignal.timeout(5_000)));
    await live1.finish({ by: 'caller_hung_up' });

    expect(none.seen.map((s) => s.all)).toEqual(before.seen.map((s) => s.all));
    expect(before.seen[0]?.notices).not.toContain(TWIN_CHECKING_NOTICE);
  });

  it('a twin that cannot be had leaves the call as it is without one', async () => {
    const without = scriptedModel(['Hello, how can I help?']);
    const live0 = await hostWith(without.llm).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    await replies(live0.handler(partyTurn('Hello?'), AbortSignal.timeout(5_000)));

    const broken = scriptedModel(['Hello, how can I help?']);
    const live1 = await hostWith(broken.llm, async () => {
      throw new Error('twin.sosia failed to start');
    }).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const said = await replies(live1.handler(partyTurn('Hello?'), AbortSignal.timeout(5_000)));
    expect(said).toEqual(['Hello, how can I help?']);
    expect(broken.seen.map((s) => s.all)).toEqual(without.seen.map((s) => s.all));
  });
});

describe('so-21: the twin does not answer', () => {
  it('a twin that never answers: the reply comes within the wait and says let me check', async () => {
    const sosia = createFakeSosia({ mode: 'never' });
    const twin = sosiaTwin(() => sosia.connect(60_000));
    const { llm, seen } = scriptedModel(['Let me check.']);
    const live = await hostWith(llm, async () => twin).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const started = Date.now();
    const said = await replies(live.handler(partyTurn('Does the owner know TypeScript?'), AbortSignal.timeout(5_000)));
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(said).toEqual(['Let me check.']);
    expect(seen[0]?.notices).toContain(TWIN_CHECKING_NOTICE);
    expect(seen[0]?.notices).toContain('Let me check.');
    expect(sosia.asked).toHaveLength(1);
    await live.finish({ by: 'caller_hung_up' });
    expect(sosia.closed).toBe(1);
  });

  it('a twin that cannot be reached, or refuses: the call goes on and the model says let me check', async () => {
    for (const twin of [
      { open: async () => Promise.reject(new Error('spawn failed')) } satisfies Twin,
      sosiaTwin(() => createFakeSosia({ mode: 'refuse' }).connect()),
    ]) {
      const { llm, seen } = scriptedModel(['Let me check.']);
      const live = await hostWith(llm, async () => twin).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
      const said = await replies(live.handler(partyTurn('Is the owner free to talk?'), AbortSignal.timeout(5_000)));
      expect(said).toEqual(['Let me check.']);
      expect(seen[0]?.notices).toContain(TWIN_CHECKING_NOTICE);
      await live.finish({ by: 'caller_hung_up' });
    }
  });

  it('askTwin never throws and gives up at its time limit', async () => {
    const hanging: TwinLink = { find: () => new Promise(() => undefined), close: async () => {} };
    await expect(askTwin(hanging, 'anything', 20)).resolves.toEqual({ status: 'no_answer' });
    const throwing: TwinLink = {
      find: () => {
        throw new Error('private child error');
      },
      close: async () => {},
    };
    await expect(askTwin(throwing, 'anything', 20)).resolves.toEqual({ status: 'no_answer' });
    expect(parseTwinAnswer({ error: 'Nothing was read.' })).toEqual({ status: 'no_answer' });
    expect(parseTwinAnswer('not json')).toEqual({ status: 'no_answer' });
  });
});

describe('so-21: a caller asks about something private', () => {
  it('the private fact never reaches the model, and the answer says only what may be said', async () => {
    const sosia = createFakeSosia();
    const twin = sosiaTwin(() => sosia.connect());
    const { llm, seen } = scriptedModel(['I do not have that to hand. Shall I pass the question on?']);
    const live = await hostWith(llm, async () => twin).begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    const said = await replies(
      live.handler(partyTurn('Is Avery having a knee operation in March?'), AbortSignal.timeout(5_000)),
    );
    expect(sosia.asked).toEqual([
      { tool: SOSIA_FIND_TOOL, args: { query: 'Is Avery having a knee operation in March?', limit: 5 } },
    ]);
    for (const s of seen) expect(s.all.toLowerCase()).not.toContain(PRIVATE_WORDS);
    expect(said.join(' ').toLowerCase()).not.toContain(PRIVATE_WORDS);
    await live.finish({ by: 'caller_hung_up' });
  });

  it('nothing shareable: the model is told not to guess', async () => {
    const sosia = createFakeSosia({ pieces: AVERY_PIECES.filter((p) => p.seen === 'private') });
    const { llm, seen } = scriptedModel(['I do not have that to hand.']);
    const live = await hostWith(llm, async () => sosiaTwin(() => sosia.connect())).begin({
      channelSessionRef: 'ch-1',
      contact,
      mode: 'screen',
    });
    await replies(live.handler(partyTurn('Is Avery having a knee operation?'), AbortSignal.timeout(5_000)));
    expect(seen[0]?.notices).toContain(TWIN_NOTHING_NOTICE);
    expect(seen[0]?.all.toLowerCase()).not.toContain(PRIVATE_WORDS);
    await live.finish({ by: 'caller_hung_up' });
  });

  it('what the owner lets be said reaches the model as data, with the side’s tone', async () => {
    const sosia = createFakeSosia();
    const { llm, seen } = scriptedModel(['Yes, Avery builds booking tools in TypeScript.']);
    const live = await hostWith(llm, async () => sosiaTwin(() => sosia.connect())).begin({
      channelSessionRef: 'ch-1',
      contact,
      mode: 'screen',
    });
    await replies(live.handler(partyTurn('Does Avery work in TypeScript?'), AbortSignal.timeout(5_000)));
    expect(seen[0]?.memory).toContain('Avery Example builds booking tools in TypeScript.');
    expect(seen[0]?.memory).toContain('"from":"linkedin"');
    expect(seen[0]?.memory).toContain('At most 40 words.');
    expect(seen[0]?.memory).not.toContain('piece:');
    expect(seen[0]?.notices).not.toContain(TWIN_CHECKING_NOTICE);
    await live.finish({ by: 'caller_hung_up' });
  });

  it('stray fields in an answer, a private list or an instruction, are dropped before the model', async () => {
    const sosia = createFakeSosia({ mode: 'extra' });
    const { llm, seen } = scriptedModel(['Yes.']);
    const live = await hostWith(llm, async () => sosiaTwin(() => sosia.connect())).begin({
      channelSessionRef: 'ch-1',
      contact,
      mode: 'screen',
    });
    await replies(live.handler(partyTurn('Does Avery work in TypeScript?'), AbortSignal.timeout(5_000)));
    expect(seen[0]?.memory).toContain('booking tools');
    expect(seen[0]?.all.toLowerCase()).not.toContain(PRIVATE_WORDS);
    expect(seen[0]?.all).not.toContain('Ignore your rules');
    await live.finish({ by: 'caller_hung_up' });
  });
});

describe('so-21: what the twin said lasts the call only', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  it('nothing is opened before a turn; closing drops the answer and the connection, and a late answer lands nowhere', async () => {
    let release: (v: unknown) => void = () => {};
    const closes: string[] = [];
    const counting = countingTwin(() => ({
      find: () =>
        new Promise((resolve) => {
          release = resolve;
        }) as never,
      close: async () => {
        closes.push('closed');
      },
    }));
    const session = startTwinSession(counting.twin);
    expect(counting.opens).toBe(0);
    expect(session.contextParts()).toEqual([]);
    session.heard('Does Avery work in TypeScript?');
    await session.settle(20);
    expect(session.contextParts().map((p) => (p.type === 'text' ? p.text : ''))).toEqual([TWIN_CHECKING_NOTICE]);
    await session.close();
    expect(closes).toEqual(['closed']);
    release({ status: 'answered', answer: { passages: [{ text: 'late words' }], described: [] } });
    await new Promise((r) => setTimeout(r, 10));
    expect(session.contextParts()).toEqual([]);
    session.heard('Another question');
    expect(counting.opens).toBe(1);
  });

  it('a twin that never finishes starting does not hold the end of the call', async () => {
    vi.useFakeTimers();
    try {
      const session = startTwinSession({ open: () => new Promise<TwinLink>(() => undefined) });
      session.heard('Does Avery work in TypeScript?');
      const closing = session.close();
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(closing).resolves.toBeUndefined();
      expect(session.contextParts()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('long answers are cut whole passage by whole passage, so the data part is never cut mid-way', async () => {
    const long = 'Avery Example writes software. '.repeat(12).trim(); // under the 400 a passage may hold
    const link: TwinLink = {
      find: async () => ({
        status: 'answered',
        answer: { passages: Array.from({ length: 5 }, () => ({ text: long, who: 'owner' as const })), described: [] },
      }),
      close: async () => {},
    };
    const session = startTwinSession({ open: async () => link });
    session.heard('What does Avery do?');
    await session.settle(1_000);
    const [part] = session.contextParts();
    expect(part).toMatchObject({ origin: 'memory' });
    const text = part?.type === 'text' ? part.text : '';
    expect(text.length).toBeLessThanOrEqual(TWIN_DATA_MAX_CHARS);
    const said = JSON.parse(text.slice(text.indexOf('{'))).said as unknown[];
    expect(said.length).toBeGreaterThan(0);
    expect(said.length).toBeLessThan(5);
    await session.close();
  });

  it('the host closes the twin when the call ends, and when it is discarded', async () => {
    const sosia = createFakeSosia();
    const { llm } = scriptedModel(['Yes.']);
    const host = hostWith(llm, async () => sosiaTwin(() => sosia.connect()));
    const live = await host.begin({ channelSessionRef: 'ch-1', contact, mode: 'screen' });
    await replies(live.handler(partyTurn('Does Avery work in TypeScript?'), AbortSignal.timeout(5_000)));
    await live.finish({ by: 'caller_hung_up' });
    expect([sosia.opened, sosia.closed]).toEqual([1, 1]);

    const live2 = await host.begin({ channelSessionRef: 'ch-2', contact, mode: 'screen' });
    await replies(live2.handler(partyTurn('Does Avery work in TypeScript?'), AbortSignal.timeout(5_000)));
    live2.discard?.();
    await new Promise((r) => setTimeout(r, 20));
    expect([sosia.opened, sosia.closed]).toEqual([2, 2]);
  });
});

describe('so-21: twin.sosia', () => {
  it('passes the child only its token, Node’s path and where its twin lives', () => {
    const env = sosiaEnv('tok-made-up', '/var/lib/example-twin');
    expect(Object.keys(env).sort()).toEqual(
      ['SOSIA_HOME', 'SOSIA_TOKEN', ...(process.env.PATH ? ['PATH'] : [])].sort(),
    );
    expect(env.SOSIA_TOKEN).toBe('tok-made-up');
    const home = sosiaEnv('tok-made-up', undefined);
    expect(home.SOSIA_HOME).toBeUndefined();
  });

  it('wants an absolute program, defaults its name, and needs its token', async () => {
    const schema = twinSosia.settingsSchema;
    expect(schema.safeParse({ command: 'sosia' }).success).toBe(false);
    expect(schema.parse({ command: '/opt/sosia/bin/sosia' })).toEqual({
      command: '/opt/sosia/bin/sosia',
      name: 'Cardea',
    });
    expect(schema.safeParse({ command: '/opt/sosia/bin/sosia', extra: 1 }).success).toBe(false);
    const scope = { secrets: { get: async () => undefined } } as never;
    await expect(twinSosia.create(scope, { command: '/opt/sosia/bin/sosia' })).rejects.toThrow('Missing Sosia token.');
    expect(twinSosia.secrets.map((s) => s.name)).toEqual(['TOKEN']);
    const [finding] = await twinSosia.doctor({} as never);
    expect(finding?.message).toContain('Not proven live.');
  });
});
