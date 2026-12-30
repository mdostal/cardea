// PANT-2985 (S13.7b): every inbound Gmail message goes through the triage router before anything is
// drafted. quarantine_scam is stored in the quarantine and never answered; a sender that cannot be
// checked is held; the route is on the thread's session as `triage.routed`; the From with its DMARC
// result and the route reach `host.begin`. Fake Gmail, fake RDAP and fake models only; every firm and
// address is invented.
import { describe, expect, it } from 'vitest';
import type { Message } from '../../../../src/adapters/channel/gmail/mail.js';
import { contactStore, setContactLevel } from '../../../../src/handover/store.js';
import { contactIdFor } from '../../../../src/knowledge/contact-id.js';
import { recipientTier, storedContactLevels } from '../../../../src/policy/index.js';
import { type FallbackOffer, policyFallbacks } from '../../../../src/policy/slots.js';
import type { ContextAsks } from '../../../../src/settings/context-asks.js';
import type { ReceptionistStore } from '../../../../src/store/receptionist-store.js';
import type { Store } from '../../../../src/store/sqlite.js';
import { setThreadOwner } from '../../../../src/threads/owners.js';
import {
  createTriage,
  HELD_LOOKUP_NOTE,
  listInbox,
  listQuarantine,
  mailTriage,
  releaseQuarantined,
  type TriageWorkingHours,
} from '../../../../src/triage/index.js';
import { examplePolicy } from '../../../policy/support.js';
import { incoming } from '../../../support/fake-gmail.js';
import {
  ESTABLISHED,
  FREE_MAIL,
  fakeClassifier,
  fakeDomains,
  RECEIVED,
  unreachableDomains,
} from '../../../triage/fixtures.js';
import { mailRig } from './rig.js';

const auth = (domain: string, dmarc = 'pass', spf = 'pass') =>
  `mx.google.com; dkim=pass header.i=@${domain} header.s=s1; spf=${spf} smtp.mailfrom=${domain}; dmarc=${dmarc} (p=REJECT) header.from=${domain}`;

/** One inbound message in the fake mailbox's thread, with the headers Gmail would show. */
function mail(o: {
  id?: string;
  from: string;
  subject: string;
  body: string;
  authResults?: string;
  date?: string;
  labels?: string[];
}): Message {
  const m = incoming(o.body, o.id ?? 'm1', o.labels ?? ['INBOX']);
  m.internalDate = String(Date.parse(RECEIVED));
  m.payload.headers = [
    ...(o.authResults === undefined ? [] : [{ name: 'Authentication-Results', value: o.authResults }]),
    { name: 'From', value: o.from },
    { name: 'Subject', value: o.subject },
    { name: 'Message-ID', value: `<${o.id ?? 'm1'}@example.com>` },
    { name: 'Date', value: o.date ?? 'Mon, 14 Dec 2026 10:00:00 -0500' },
  ];
  return m;
}

/** A free-mail sender who signs as a managing partner at an invented firm. */
const partner = (id = 'm1', labels?: string[]) =>
  mail({
    id,
    ...(labels === undefined ? {} : { labels }),
    from: 'Avery Stone <avery.stone@freemail.example>',
    subject: 'Board advisory opportunity',
    body: [
      'Hello,',
      '',
      'We are looking for an advisor for one of our portfolio companies and your background stood out.',
      'Could you send a short bio and your availability for a call this week?',
      '',
      'Best regards,',
      'Avery Stone',
      'Managing Partner',
      'Northbridge Partners',
    ].join('\n'),
    authResults: auth(FREE_MAIL),
  });

/** A known client at an invented firm, DMARC passing for their own domain, asking for a meeting. */
const CLIENT = 'quinn@lindenworks.example';
const client = () =>
  mail({
    from: `Quinn Harper <${CLIENT}>`,
    subject: 'Catch up next week?',
    body: 'Hi, could we find thirty minutes next week to go over the next phase of the project? Thanks, Quinn',
    authResults: auth('lindenworks.example'),
  });

/** Someone at a company domain nobody stored, with mail that authenticates. */
const stranger = () =>
  mail({
    from: 'Jordan Reyes <jordan@tallowmere.example>',
    subject: 'Quick question',
    body: 'Hi, do you have time to talk about a small integration next month? Jordan',
    authResults: auth('tallowmere.example'),
  });

/** Puts exactly these messages in the fake mailbox. */
const only =
  (...messages: Message[]) =>
  (f: { messages: Message[] }) => {
    f.messages = messages;
  };

const quiet = fakeClassifier({ subject_role: 'none', body_role: 'none', sender_kind: 'other' });

function triageWith(
  opts: {
    domains?: ReturnType<typeof fakeDomains>;
    hours?: TriageWorkingHours;
    asks?: ContextAsks;
    fallbacks?: FallbackOffer[];
  } = {},
) {
  const domains = opts.domains ?? fakeDomains(ESTABLISHED);
  const triage = createTriage({ domains, llm: quiet, freeMailDomains: [FREE_MAIL] });
  return {
    domains,
    make: (store: Store, connection: string) =>
      mailTriage({
        triage,
        store,
        connection,
        contacts: storedContactLevels(store),
        ...(opts.hours === undefined ? {} : { workingHours: () => opts.hours }),
        ...(opts.asks === undefined ? {} : { contextAsks: () => opts.asks ?? {} }),
        ...(opts.fallbacks === undefined ? {} : { fallbacks: () => opts.fallbacks }),
      }),
  };
}

async function storeLevel(store: ReceptionistStore, email: string, level: string) {
  await setContactLevel(
    store,
    {
      contact_id: contactIdFor(contactStore(store).salt, 'email', email),
      person_name: 'Quinn Harper',
      level,
      reason: 'Retainer client',
    },
    RECEIVED,
  );
}

describe('PANT-2985 inbound triage on a Gmail connection', () => {
  it('Given a free-mail partner at an invented firm, when the poll runs, then triage.routed and triage.quarantined are on the thread session, quarantine list shows it and no held reply exists', async ({
    onTestFinished,
  }) => {
    const t = triageWith();
    const r = await mailRig(only(partner()), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);

    const heard = r.ofType('turn.heard');
    expect(heard).toHaveLength(1);
    const session = heard[0]?.sessionId;
    const routed = r.ofType('triage.routed');
    expect(routed.map((e) => ({ sessionId: e.sessionId, ...e.data }))).toMatchObject([
      { sessionId: session, route: 'quarantine_scam', held: false, verified: false, signals: ['impersonation'] },
    ]);
    const quarantined = r.ofType('triage.quarantined');
    expect(quarantined.map((e) => ({ sessionId: e.sessionId, ...e.data }))).toMatchObject([
      { sessionId: session, signals: ['impersonation'], knownContact: false },
    ]);
    // Events carry ids, enums and flags only: nothing the sender wrote.
    expect(JSON.stringify([...routed, ...quarantined])).not.toMatch(/Avery|Northbridge|advisor/);
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'quarantined' }]);

    // `cardea quarantine list` shows it, sender text as untrusted data.
    const list = await r.call('quarantine.list', { slug: r.slug });
    expect(JSON.stringify(list)).toContain(quarantined[0]?.data.quarantineId);
    expect(await listQuarantine(r.store)).toMatchObject([
      {
        channelId: 'channel.gmail',
        threadId: 'thread1',
        messageId: 'm1',
        senderAddress: 'avery.stone@freemail.example',
      },
    ]);

    // Never answered: no model turn, nothing written to Gmail, nothing held.
    expect(r.model.requests).toHaveLength(0);
    expect(r.fake.writes).toEqual([]);
    expect(await r.replies()).toEqual([]);
    // The session began with the route and the identity the mail carried.
    expect(r.begun).toMatchObject([
      {
        mode: 'message_only',
        inbound: { route: 'quarantine_scam', seller: false },
        identity: {
          kind: 'mail',
          address: 'avery.stone@freemail.example',
          authentication: { dmarc: 'pass', dmarcDomain: FREE_MAIL },
        },
      },
    ]);
  });

  it('Given fake RDAP unreachable, when a message from an unknown company domain arrives, then it is held with the note and nothing is drafted', async ({
    onTestFinished,
  }) => {
    const t = triageWith({ domains: unreachableDomains() });
    const r = await mailRig(only(stranger()), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);
    expect(t.domains.asked).toEqual(['tallowmere.example']);

    expect(r.ofType('triage.routed').map((e) => e.data)).toMatchObject([
      { route: 'request_context_first', held: true, heldWhy: 'lookup_failed', verified: false },
    ]);
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'held' }]);
    // The note the operator is shown for `lookup_failed`; a held message is never quarantined.
    const vetted = await t.make(r.store, 'channel.gmail').vet({
      thread: 'thread1',
      messageRef: 'm1',
      sender: 'jordan@tallowmere.example',
      text: 'Hi',
      receivedAt: RECEIVED,
    });
    expect(vetted.decision.notes).toEqual([HELD_LOOKUP_NOTE]);
    expect(r.ofType('triage.quarantined')).toEqual([]);
    expect(await listQuarantine(r.store)).toEqual([]);

    expect(r.model.requests).toHaveLength(0);
    expect(r.fake.writes).toEqual([]);
    expect(await r.replies()).toEqual([]);
  });

  it('Given a verified stored contact (DMARC pass) asking for a meeting, then the route is escalate_or_book, a draft is held as today and the identity gives them their tier', async ({
    onTestFinished,
  }) => {
    const t = triageWith();
    const r = await mailRig(only(client()), {}, undefined, {
      triage: t.make,
      before: (rig) => storeLevel(rig.store, CLIENT, 'client'),
    });
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);

    expect(r.ofType('triage.routed').map((e) => e.data)).toMatchObject([
      { route: 'escalate_or_book', held: false, verified: true, signals: [] },
    ]);
    // A verified sender's domain is never looked up.
    expect(t.domains.asked).toEqual([]);
    // Drafted and held as today.
    expect(r.model.requests).toHaveLength(1);
    expect(r.fake.writes).toEqual(['drafts']);
    expect(await r.replies()).toMatchObject([{ state: 'held', threadId: 'thread1' }]);
    expect(r.ofType('channel.note')).toEqual([]);
    // The Gmail thread reaches the Inbox page (PANT-2943) with its route.
    expect(await listInbox(r.store)).toMatchObject([{ threadId: 'thread1', route: 'escalate_or_book' }]);

    // The From with its DMARC result reached host.begin, and with it the calendar policy's tier.
    const begun = r.begun[0];
    expect(begun).toMatchObject({
      inbound: { route: 'escalate_or_book', seller: false },
      identity: {
        kind: 'mail',
        address: CLIENT,
        authentication: { dmarc: 'pass', dmarcDomain: 'lindenworks.example' },
      },
    });
    const tier = await recipientTier(
      examplePolicy(),
      begun?.identity ?? { kind: 'unknown' },
      storedContactLevels(r.store),
    );
    expect(tier).toEqual({ tier: 'clients', verified: true, why: 'verified_contact' });
  });

  it('an unknown sender with clean mail is asked for context first: drafted, never escalated, and the tier stays outsiders', async ({
    onTestFinished,
  }) => {
    const t = triageWith({ domains: fakeDomains({ 'tallowmere.example': 3000 }) });
    const r = await mailRig(only(stranger()), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    expect(r.ofType('triage.routed').map((e) => e.data)).toMatchObject([
      { route: 'request_context_first', held: false, verified: false },
    ]);
    expect(r.fake.writes).toEqual(['drafts']);
    expect(r.begun[0]?.inbound).toEqual({ route: 'request_context_first', seller: false });
    const tier = await recipientTier(
      examplePolicy(),
      r.begun[0]?.identity ?? { kind: 'unknown' },
      storedContactLevels(r.store),
    );
    expect(tier.tier).toBe('outsiders');
  });

  it('PANT-2946: with context_asks written, the held draft is the operator lines and the policy fallbacks, and no model writes it', async ({
    onTestFinished,
  }) => {
    const asks: ContextAsks = {
      opening: 'Thanks for writing.',
      general: 'Could you tell me what the work is and when it would start?',
      async_video: 'A short recorded video is welcome too.',
      screener_call: 'A short call with my screener is possible',
    };
    const fallbacks = policyFallbacks(examplePolicy(), 1_000_000); // the clock of the rig
    const call = fallbacks.find((one) => one.kind === 'screener_call');
    const t = triageWith({ domains: fakeDomains({ 'tallowmere.example': 3000 }), asks, fallbacks });
    const r = await mailRig(only(stranger()), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);
    expect(r.ofType('triage.routed').map((e) => e.data)).toMatchObject([{ route: 'request_context_first' }]);
    // The model takes no turn: the reply is the operator's own lines.
    expect(r.model.requests).toHaveLength(0);
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'context_ask' }]);
    expect(r.fake.writes).toEqual(['drafts']);
    const raw = r.fake.drafts[0]?.raw ?? '';
    const body = Buffer.from(raw.split('\r\n\r\n').slice(1).join(''), 'base64').toString();
    expect(call).toMatchObject({ label: expect.stringMatching(/^from \w{3}, \w{3} \d+$/) });
    expect(body.split('\r\n\r\n').slice(0, 4)).toEqual([
      asks.opening,
      asks.general,
      asks.async_video,
      `${asks.screener_call} (${call?.kind === 'screener_call' ? call.label : ''})`,
    ]);
    // Nothing about why it asked: no signal, no note, no route.
    expect(body).not.toMatch(/request_context_first|missing_|signal|young|dmarc/i);
    const held = await r.replies();
    expect(held).toMatchObject([{ state: 'held', threadId: 'thread1' }]);
  });

  it('PANT-2946: with no context_asks written, the context-first reply is drafted by the model as before', async ({
    onTestFinished,
  }) => {
    const t = triageWith({ domains: fakeDomains({ 'tallowmere.example': 3000 }), asks: {} });
    const r = await mailRig(only(stranger()), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    expect(r.model.requests).toHaveLength(1);
    expect(r.ofType('channel.note')).toEqual([]);
    expect(r.fake.writes).toEqual(['drafts']);
  });

  it('a forged From (DMARC failing) of a stored contact is not verified and never reaches their tier', async ({
    onTestFinished,
  }) => {
    const t = triageWith();
    const forged = client();
    forged.payload.headers = forged.payload.headers?.map((h) =>
      h.name === 'Authentication-Results' ? { ...h, value: auth('lindenworks.example', 'fail', 'fail') } : h,
    );
    const r = await mailRig(only(forged), {}, undefined, {
      triage: t.make,
      before: (rig) => storeLevel(rig.store, CLIENT, 'client'),
    });
    onTestFinished(() => r.close());
    const routed = r.ofType('triage.routed')[0]?.data;
    expect(routed).toMatchObject({ verified: false });
    expect(routed?.route).not.toBe('escalate_or_book');
    const tier = await recipientTier(
      examplePolicy(),
      r.begun[0]?.identity ?? { kind: 'unknown' },
      storedContactLevels(r.store),
    );
    expect(tier).toMatchObject({ tier: 'outsiders', verified: false, why: 'dmarc_not_pass' });
  });

  it('observe-only is triaged too: the route and the quarantine are recorded, and nothing is drafted', async ({
    onTestFinished,
  }) => {
    const t = triageWith();
    const r = await mailRig(only(partner()), {}, undefined, {
      triage: t.make,
      audience: 'operator_only',
    });
    onTestFinished(() => r.close());
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'observe_only' }]);
    expect(r.ofType('triage.routed').map((e) => e.data.route)).toEqual(['quarantine_scam']);
    expect(r.ofType('triage.quarantined')).toHaveLength(1);
    expect(r.fake.writes).toEqual([]);
  });

  it('Spam is read for scam records only: a scam is quarantined, anything else leaves no route', async ({
    onTestFinished,
  }) => {
    const t = triageWith();
    const r = await mailRig(
      only(
        mail({
          from: 'Jordan <jordan@hireventure.example>',
          subject: 'Hi',
          body: 'Hello there',
          authResults: auth('hireventure.example'),
          labels: ['SPAM'],
        }),
      ),
      {},
      undefined,
      { triage: t.make },
    );
    onTestFinished(() => r.close());
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'spam' }]);
    expect(r.ofType('triage.routed')).toEqual([]);
    expect(r.fake.writes).toEqual([]);
    // Spam that is not a scam is not kept for the Inbox either.
    expect(await listInbox(r.store)).toEqual([]);

    const s = await mailRig(only(partner('m1', ['SPAM'])), {}, undefined, { triage: t.make });
    onTestFinished(() => s.close());
    expect(s.ofType('triage.routed').map((e) => e.data.route)).toEqual(['quarantine_scam']);
    expect(s.ofType('triage.quarantined')).toHaveLength(1);
    expect(await listQuarantine(s.store)).toHaveLength(1);
    expect(s.fake.writes).toEqual([]);
  });

  it('a thread the operator answers is read for its owner only and not triaged', async ({ onTestFinished }) => {
    const t = triageWith();
    const r = await mailRig(only(partner()), {}, undefined, {
      triage: t.make,
      before: async (rig) => {
        await setThreadOwner(rig.store, {
          connection: 'channel.gmail',
          thread: 'thread1',
          owner: 'operator',
          by: 'operator',
        });
      },
    });
    onTestFinished(() => r.close());
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'operator' }]);
    expect(r.ofType('triage.routed')).toEqual([]);
    expect(await listQuarantine(r.store)).toEqual([]);
    // The identity still reaches the session.
    expect(r.begun[0]?.identity).toMatchObject({ kind: 'mail', address: 'avery.stone@freemail.example' });
    expect(r.begun[0]?.inbound).toBeUndefined();
  });

  it('a later clean message in a quarantined thread is not drafted; after release the thread is triaged again', async ({
    onTestFinished,
  }) => {
    const t = triageWith();
    const r = await mailRig(only(partner()), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    const [entry] = await listQuarantine(r.store);
    // The same sender follows up with nothing suspicious in it.
    r.fake.messages.push(
      mail({
        id: 'm2',
        from: 'Avery Stone <avery.stone@freemail.example>',
        subject: 'Re: Board advisory',
        body: 'Just checking in.',
        authResults: auth(FREE_MAIL),
      }),
    );
    await r.advance();
    expect(r.ofType('channel.note').map((e) => e.data)).toEqual([
      { note: 'observed', why: 'quarantined' },
      { note: 'observed', why: 'quarantined' },
    ]);
    expect(r.ofType('triage.routed').map((e) => e.data.route)).toEqual(['quarantine_scam', 'request_context_first']);
    expect(r.fake.writes).toEqual([]);

    // Released by the operator: the next message is drafted for as an unverified sender.
    await releaseQuarantined(r.store, entry?.id ?? '', 'operator');
    r.fake.messages.push(
      mail({
        id: 'm3',
        from: 'Avery Stone <avery.stone@freemail.example>',
        subject: 'Re: Board advisory',
        body: 'Any news?',
        authResults: auth(FREE_MAIL),
      }),
    );
    await r.advance();
    expect(r.ofType('triage.routed').at(-1)?.data).toMatchObject({ route: 'request_context_first', held: false });
    expect(r.fake.writes).toEqual(['drafts']);
  });

  it('maps the Date header to the sender offset and the policy working hours to a time-zone check', async ({
    onTestFinished,
  }) => {
    const hours: TriageWorkingHours = {
      timeZone: 'America/Chicago',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      start: '09:00',
      end: '17:00',
    };
    const t = triageWith({ domains: fakeDomains({ 'tallowmere.example': 3000 }), hours });
    const far = stranger();
    far.payload.headers = far.payload.headers?.map((h) =>
      h.name === 'Date' ? { ...h, value: 'Mon, 14 Dec 2026 22:00:00 +0900 (JST)' } : h,
    );
    const r = await mailRig(only(far), {}, undefined, { triage: t.make });
    onTestFinished(() => r.close());
    expect(r.ofType('triage.routed')[0]?.data.signals).toContain('time_zone_conflict');
  });
});
