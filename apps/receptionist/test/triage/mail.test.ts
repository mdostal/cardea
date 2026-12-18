// PANT-2985 (S13.7b): mapping an inbound mail message to what triage reads, the fail-closed hold when
// triage cannot run, the running service's triage factory (fixed RDAP-shaped lookup, the receptionist's
// own model) and the host's code gate: only escalate_or_book may be offered a booking.
import { defaultLimits, type LlmAdapter } from '@cardea/conversation';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BookingSession } from '../../src/booking/session.js';
import { createConversationHost } from '../../src/channels/host.js';
import type { InboundRoute } from '../../src/contracts/index.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { inboundTriage } from '../../src/core/inbound-triage.js';
import { createSafetyFactories } from '../../src/safety/factories.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import {
  createTriage,
  displayNameOf,
  type MailMessage,
  mailAuthOf,
  mailTriage,
  TRIAGE_FAILED_NOTE,
  triageInputOf,
  utcOffsetOf,
  workingHoursOf,
} from '../../src/triage/index.js';
import { examplePolicy } from '../policy/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { makeHome, slug } from '../store/fixtures.js';
import { ESTABLISHED, FREE_MAIL, fakeClassifier, fakeDomains, RECEIVED } from './fixtures.js';

let store: Store;
beforeEach(async () => {
  store = await openStore(':memory:');
  await migrate(store, RECEPTIONIST_MIGRATIONS);
});
afterEach(async () => {
  await store.close();
});

const message = (over: Partial<MailMessage> = {}): MailMessage => ({
  thread: 'thread-1',
  messageRef: 'm1',
  sender: 'casey@hireventure.example',
  text: 'Hello, could we talk next week?',
  receivedAt: RECEIVED,
  mail: {
    subject: 'Hello',
    headers: { from: '"Casey Moreno" <casey@hireventure.example>', date: 'Mon, 14 Dec 2026 10:00:00 -0500' },
    auth: { spf: 'pass', dkim: 'policy', dmarc: 'pass', domain: 'hireventure.example' },
  },
  ...over,
});

describe('mail to triage input', () => {
  it('reads the display name, the offset, the receiving server results and the contact level', async () => {
    const input = await triageInputOf(message(), {
      connection: 'channel.gmail:work',
      contacts: { levelOfEmail: async (a) => (a === 'casey@hireventure.example' ? 'client' : undefined) },
      workingHours: () => ({ timeZone: 'UTC', days: ['mon'], start: '09:00', end: '17:00' }),
    });
    expect(input).toEqual({
      channel: { id: 'channel.gmail:work', kind: 'message' },
      thread: 'thread-1',
      messageId: 'm1',
      from: { address: 'casey@hireventure.example', displayName: 'Casey Moreno' },
      subject: 'Hello',
      body: 'Hello, could we talk next week?',
      // `policy` is no result triage knows: left out, never taken for a pass.
      auth: { spf: 'pass', dmarc: 'pass', dmarcDomain: 'hireventure.example' },
      receivedAt: RECEIVED,
      senderUtcOffsetMinutes: -300,
      contact: { level: 'client' },
      workingHours: { timeZone: 'UTC', days: ['mon'], start: '09:00', end: '17:00' },
    });
  });

  it('parses Date offsets and From display names, and gives up on anything unclear', () => {
    expect(utcOffsetOf('Mon, 14 Dec 2026 22:00:00 +0900 (JST)')).toBe(540);
    expect(utcOffsetOf('Mon, 14 Dec 2026 10:00:00 +0530')).toBe(330);
    expect(utcOffsetOf('Mon, 14 Dec 2026 10:00:00 GMT')).toBe(0);
    expect(utcOffsetOf('Mon, 14 Dec 2026 10:00:00 +2500')).toBeUndefined();
    expect(utcOffsetOf('Mon, 14 Dec 2026 10:00:00 +0175')).toBeUndefined();
    expect(utcOffsetOf('yesterday')).toBeUndefined();
    expect(utcOffsetOf(undefined)).toBeUndefined();
    expect(displayNameOf('Avery Stone <avery@freemail.example>')).toBe('Avery Stone');
    expect(displayNameOf('"Stone, Avery" <avery@freemail.example>')).toBe('Stone, Avery');
    expect(displayNameOf('avery@freemail.example')).toBeUndefined();
    expect(displayNameOf('<avery@freemail.example>')).toBeUndefined();
    expect(mailAuthOf(undefined)).toBeUndefined();
    expect(mailAuthOf({ subject: '', headers: {}, auth: { spf: 'unknown', dkim: 'none', dmarc: 'fail' } })).toEqual({
      dkim: 'none',
      dmarc: 'fail',
    });
  });

  it('takes working hours from the policy, in its time zone: the Monday to Friday default, or what it states', () => {
    const policy = examplePolicy();
    // S13.6 (PANT-2941) gives every policy working hours, Monday to Friday 09:00-17:00 by default.
    expect(workingHoursOf(policy)).toEqual({
      timeZone: policy.time_zone,
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      start: '09:00',
      end: '17:00',
    });
    const stated = {
      ...policy,
      working_hours: { days: ['mon', 'tue'] as ('mon' | 'tue')[], start: '08:00', end: '16:00' },
    };
    expect(workingHoursOf(stated)).toEqual({
      timeZone: policy.time_zone,
      days: ['mon', 'tue'],
      start: '08:00',
      end: '16:00',
    });
  });
});

describe('mail triage', () => {
  it('a triage that cannot run holds the message with its note; it never quarantines', async () => {
    const t = mailTriage({
      triage: createTriage({ domains: fakeDomains(ESTABLISHED) }),
      store,
      connection: 'channel.gmail',
      contacts: {
        async levelOfEmail() {
          throw new Error('the contact file is unavailable');
        },
      },
    });
    const vetted = await t.vet(message());
    expect(vetted.decision).toMatchObject({ held: true, mayDraft: false, notes: [TRIAGE_FAILED_NOTE] });
    expect(vetted.decision.route).not.toBe('quarantine_scam');
    const published: unknown[] = [];
    await t.record(vetted, {
      session: { scopeId: 'studio', sessionId: 's1', channel: { id: 'channel.gmail', kind: 'message' } },
      publish: (e) => published.push(e),
    });
    expect(published).toMatchObject([{ type: 'triage.routed', data: { held: true, heldWhy: 'triage_failed' } }]);
  });

  it('a quarantine is stored even when no session was opened for the message', async () => {
    const t = mailTriage({
      triage: createTriage({ domains: fakeDomains(ESTABLISHED), freeMailDomains: [FREE_MAIL] }),
      store,
      connection: 'channel.gmail',
    });
    const vetted = await t.vet(
      message({
        sender: 'avery@freemail.example',
        text: 'Please send your bank details and a copy of your passport to start.',
      }),
    );
    expect(vetted.decision.route).toBe('quarantine_scam');
    const out = await t.record(vetted, {});
    expect(out.quarantineId).toMatch(/^qrn_/);
  });
});

describe('the running service triage factory', () => {
  it('classifies with the receptionist’s own model, asks the given lookup, and works without a policy', async () => {
    const model = fakeClassifier({ subject_role: 'none', body_role: 'leadership', sender_kind: 'direct_hirer' });
    const asked: string[] = [];
    const runtime = {
      resolver: {
        async get(s: string, capability: string) {
          asked.push(`${s}:${capability}`);
          return { ok: true, instance: model };
        },
      },
    } as unknown as HomeRuntime;
    const domains = fakeDomains(ESTABLISHED);
    const make = inboundTriage({ home: makeHome(), slug: slug('studio'), runtime: () => runtime, domains });
    const vetted = await make(store, 'channel.gmail').vet(
      message({ text: 'We would like to offer you a fractional CTO role at our company.' }),
    );
    expect(domains.asked).toEqual(['hireventure.example']);
    expect(asked).toEqual(['studio:llm']);
    expect(model.calls).toHaveLength(1);
    expect(vetted.decision.classifier).toBe('used');
    expect(vetted.input.workingHours).toBeUndefined();
  });

  it('a receptionist without a usable model is triaged by the rules alone', async () => {
    const runtime = {
      resolver: { get: async () => ({ ok: false, reason: 'no model chosen' }) },
    } as unknown as HomeRuntime;
    const make = inboundTriage({
      home: makeHome(),
      slug: slug('studio'),
      runtime: () => runtime,
      domains: fakeDomains(ESTABLISHED),
    });
    const vetted = await make(store, 'channel.gmail').vet(
      message({ text: 'We would like to offer you a fractional CTO role at our company.' }),
    );
    expect(vetted.decision).toMatchObject({ classifier: 'failed', held: false, mayDraft: true });
  });
});

describe('the host: only escalate_or_book may be offered a booking', () => {
  async function bookingAsked(inbound: InboundRoute | undefined): Promise<boolean> {
    let asked = false;
    const model: LlmAdapter = fakeClassifier({}) as LlmAdapter;
    const clock = { now: () => Date.parse(RECEIVED) };
    const safety = createSafetyFactories({ limits: defaultLimits, clock });
    const host = createConversationHost({
      loadConfig: async () => baseConfig(),
      llm: async () => model,
      clock,
      newId: () => 'sess-gate-1',
      outcomeSink: { record: async () => {} },
      guardFactory: safety.guardFactory,
      monitorFactory: safety.monitorFactory,
      limits: defaultLimits,
      booking: async () => {
        asked = true;
        return undefined as BookingSession | undefined;
      },
    });
    const live = await host.begin({
      channelSessionRef: 'thread-1#1',
      contact: { contactId: 'ct_gate', assurance: 'claimed' },
      mode: 'screen',
      ...(inbound === undefined ? {} : { inbound }),
    });
    live.discard?.();
    return asked;
  }

  it('builds a booking for escalate_or_book and for a session with no route (a call), and never for the others', async () => {
    expect(await bookingAsked({ route: 'escalate_or_book', seller: false })).toBe(true);
    expect(await bookingAsked(undefined)).toBe(true);
    expect(await bookingAsked({ route: 'request_context_first', seller: false })).toBe(false);
    expect(await bookingAsked({ route: 'rolodex_or_deflect', seller: true })).toBe(false);
    expect(await bookingAsked({ route: 'quarantine_scam', seller: false })).toBe(false);
  });
});
