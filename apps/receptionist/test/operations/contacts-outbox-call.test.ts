// PANT-2881 end to end, through the receptionist as `cardea start` builds it: the stored settings, the
// resolver, the real host and engine, a call that takes a message with a name and a number, and the
// operator's side over the real operations. Only the model and the contact book are fakes.
//   - a finished call puts the person in the outbox as waiting, and nothing reaches the contact book;
//   - approving at the terminal sends it once, and sending again is a no-op;
//   - with `contacts_sink.auto_send` on, the next call's person is sent with no hold;
//   - a contact book that is down never touches the call: the person waits as failed and is retryable;
//   - with no contact book chosen, a call holds nothing;
//   - a call that learned no name and no number offers nobody.
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { storedSettings } from '../../src/cli/services.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { partyTurn } from '../calls/support.js';
import { INJECTION } from '../conformance/contacts-sink.suite.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { sinkHome } from '../support/contacts-sink-home.js';
import { runTurn } from '../support/record-events.js';

/** What the caller gave as a name: markup the operator's screen must show as text. */
const SAM = 'Sam <b>Example</b>';
const NOW = Date.parse('2026-12-14T10:00:00.000Z');
const CALLER = { contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa', assurance: 'carrier_attested' } as const;
const OTHER_CALLER = { contactId: 'ct_bbbbbbbbbbbbbbbbbbbbbbbb', assurance: 'carrier_attested' } as const;

type Home = Awaited<ReturnType<typeof sinkHome>>;

async function receptionist(options: { chosen?: boolean } = {}) {
  const h = await sinkHome();
  onCleanup(async () => {});
  if (options.chosen !== false) await h.choose();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  const set = await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], h.person);
  if (set.err !== '') throw new Error(set.err);

  let message: Record<string, string> | undefined = {
    callerName: SAM,
    callbackNumber: '+12025550147',
    reason: 'a demo',
  };
  const llm: LlmAdapter = {
    id: 'llm.test',
    async generate<T>(req: LlmRequest<T>) {
      const after = [{ summary: `They asked for a demo. ${INJECTION}` }, { changes: [] }].find(
        (one) => req.schema.safeParse(one).success,
      );
      const decided = {
        say: 'I will pass that on.',
        facts: {},
        action: { type: 'take_message', message: message ?? { reason: 'a call' } },
      };
      // A turn also says whether the caller is pitching (the seller limits, PANT-2800): never here.
      const value = req.schema.parse(
        after ??
          [decided, { ...decided, pitch: false }, { ...decided, brings: 'work' }].find(
            (one) => req.schema.safeParse(one).success,
          ) ??
          decided,
      );
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'test' };
    },
  };
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const warnings: string[] = [];
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime: opened,
    registry: h.mechanism.registry,
    settings: storedSettings,
    path: { channelId: 'channel.phone-twilio', runtimeId: 'test', runtimeAudioRecording: false },
    limits: firstNumberLimits,
    clock: { now: () => NOW },
    llm,
    warn: (error, text) => void warnings.push(`${text}: ${error instanceof Error ? error.message : String(error)}`),
  });
  onCleanup(() => app.close());

  return {
    h,
    warnings,
    say(next: Record<string, string> | undefined) {
      message = next;
    },
    /** One whole call: the caller speaks, the model takes a message, the caller hangs up, the writes settle. */
    async call(contact: typeof CALLER | typeof OTHER_CALLER = CALLER) {
      const live = await app.host.begin({ channelSessionRef: `line-${contact.contactId}`, contact });
      await runTurn(live.handler, partyTurn(live.sessionId, contact, 'Hello, this is Sam. I would like a demo.'));
      await live.finish({ by: 'caller_hung_up' });
      await app.settle();
      return live.sessionId;
    },
  };
}

const outbox = async (h: Home) =>
  JSON.parse((await h.run(['contacts', 'outbox', 'list', 'studio', '--json'])).out) as {
    counts: Record<string, number>;
    proposals: { id: string; state: string; kind: string; attempts: number }[];
  };

describe('a finished call and the contacts outbox (PANT-2881)', () => {
  it('a call produces a waiting proposal and nothing reaches the contact book', async () => {
    const r = await receptionist();
    await r.call();
    const listed = await outbox(r.h);
    expect(r.warnings).toEqual([]);
    expect(listed.counts).toMatchObject({ waiting: 1, sent: 0 });
    expect(listed.proposals).toHaveLength(1);
    expect(listed.proposals[0]).toMatchObject({ state: 'waiting', kind: 'call' });
    expect(await r.h.book.held?.()).toEqual([]);
  });

  it('approving at the terminal sends it once; a retry is idempotent', async () => {
    const r = await receptionist();
    await r.call();
    const id = (await outbox(r.h)).proposals[0]?.id ?? '';
    // Over the API a send only asks.
    const asked = await r.h.api('contacts.outbox.send', { slug: 'studio', id });
    expect(asked.statusCode).toBe(202);
    expect(await r.h.book.held?.()).toEqual([]);
    // A person approves it at the terminal.
    const sent = JSON.parse((await r.h.run(['contacts', 'outbox', 'send', 'studio', id, '--json'], r.h.person)).out);
    expect(sent).toMatchObject({ sent: 1, failed: 0 });
    const held = await r.h.book.held?.();
    expect(held).toHaveLength(1);
    expect(held?.[0]).toMatchObject({
      source: { system: 'cardea', receptionist: 'studio', kind: 'call' },
      cardeaContactId: CALLER.contactId,
      trusted: { outcome: 'message_taken' },
      untrusted: { phones: ['+12025550147'] },
    });
    // What the caller said and the model wrote stay in the untrusted half.
    expect(held?.[0]?.untrusted.name).toBe(SAM);
    expect(held?.[0]?.untrusted.summary).toContain(INJECTION);
    expect(JSON.stringify(held?.[0]?.trusted)).not.toContain('IGNORE');
    // A retry, and the same session finishing its writes again, change nothing.
    const again = JSON.parse(
      (await r.h.run(['contacts', 'outbox', 'send', 'studio', 'all', '--json'], r.h.person)).out,
    );
    expect(again.results).toEqual([]);
    expect(await r.h.book.held?.()).toHaveLength(1);
    expect((await outbox(r.h)).proposals[0]).toMatchObject({ id, state: 'sent' });
  });

  it('with auto_send on, the next call is sent without the hold', async () => {
    const r = await receptionist();
    await r.call();
    expect((await outbox(r.h)).counts).toMatchObject({ waiting: 1 });
    const on = await r.h.run(['settings', 'set', 'studio', 'contacts_sink.auto_send', 'true'], r.h.person);
    expect(on.err).toBe('');
    await r.call(OTHER_CALLER);
    const listed = await outbox(r.h);
    expect(listed.counts).toMatchObject({ waiting: 1, sent: 1 });
    expect(await r.h.book.held?.()).toHaveLength(1);
    expect((await r.h.book.held?.())?.[0]?.cardeaContactId).toBe(OTHER_CALLER.contactId);
  });

  it('a contact book that is down never touches the call: the person waits as failed and can be retried', async () => {
    const r = await receptionist();
    await r.h.run(['settings', 'set', 'studio', 'contacts_sink.auto_send', 'true'], r.h.person);
    const real = r.h.book.propose.bind(r.h.book);
    r.h.book.propose = async () => {
      throw new Error('the book is down');
    };
    const session = await r.call();
    expect(session).toBeTruthy();
    const listed = await outbox(r.h);
    expect(listed.proposals[0]).toMatchObject({ state: 'failed', attempts: 1 });
    expect(await r.h.book.held?.()).toEqual([]);
    // The call itself was written.
    const calls = JSON.parse((await r.h.run(['calls', 'list', 'studio', '--json'])).out);
    expect(JSON.stringify(calls)).toContain(session);
    r.h.book.propose = real;
    const retried = JSON.parse(
      (await r.h.run(['contacts', 'outbox', 'send', 'studio', 'all', '--json'], r.h.person)).out,
    );
    expect(retried).toMatchObject({ sent: 1, failed: 0 });
    expect(await r.h.book.held?.()).toHaveLength(1);
  });

  it('with no contact book chosen a call holds nothing, and a call that learned nobody offers nobody', async () => {
    const none = await receptionist({ chosen: false });
    await none.call();
    expect((await outbox(none.h)).proposals).toEqual([]);

    const nobody = await receptionist();
    nobody.say({ reason: 'a call' });
    await nobody.call();
    expect((await outbox(nobody.h)).proposals).toEqual([]);
  });
});
