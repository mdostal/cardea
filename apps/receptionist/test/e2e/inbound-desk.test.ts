// PANT-2948 (S13.13, D86-D88, G44): the scripted acceptance of the inbound desk. Five fixtures run
// through the receptionist as `cardea start` builds it (imported calendar policy, stored contact levels,
// real host, engine, booking and leak guard, live events) under the real Gmail adapter, inbound triage
// and the dispatch operations on the operator API. Only Gmail, the domain lookup, the models, the
// booking provider, the webhook receiver and the clock are fakes. The whole set runs twice: with a
// pipeline product that hands work over and reads outcomes through a webhook, and with no pipeline
// product and no Rolodex at all (D9). Every person, firm, address and link is invented.
//
//   1. a free-mail sender who signs as a managing partner: quarantined, never answered;
//   2. a fractional CTO subject over a developer body: context first (or deflected for an agency);
//   3. a founder in UTC+4 asking for 7 AM CT: the morning block holds, both zones, the fallbacks;
//   4. a verified client: escalated to booking, only the clients page, discrete slots;
//   5. a dispatch follow-up: drafted and held, the reply noted, slots offered, the outcome back.
//
// Run with `npm run acceptance:inbound` (a step of `scripts/verify`).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createGmail } from '../../src/adapters/channel/gmail/descriptor.js';
import type { Message } from '../../src/adapters/channel/gmail/mail.js';
import { formatSlotTime } from '../../src/booking/format.js';
import { TEXT_LIMIT_DEFAULTS } from '../../src/channels/text/limits.js';
import { storedSettings } from '../../src/cli/services.js';
import type { BookingAdapter } from '../../src/contracts/booking.js';
import { CONTACTS_SINK_CAPABILITY, CONTACTS_SINK_NONE_ID } from '../../src/contracts/contacts-sink.js';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import type { HomeRuntime } from '../../src/core/adapters.js';
import { createLiveSide } from '../../src/core/live-side.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { noteInbound } from '../../src/dispatch/service.js';
import type { DispatchList } from '../../src/dispatch/types.js';
import { createEventBus } from '../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { readCalendarPolicy, storedContactLevels } from '../../src/policy/index.js';
import { proposeSlots } from '../../src/policy/slots.js';
import { mailboxReplies } from '../../src/replies/mailbox.js';
import { stayOut } from '../../src/replies/outreach.js';
import { listHeldReplies } from '../../src/replies/store.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { threadOwners } from '../../src/threads/owners.js';
import { createTriage, listInbox, listQuarantine, mailTriage, workingHoursOf } from '../../src/triage/index.js';
import { channelsHome } from '../channels/harness.js';
import { storeConnections } from '../dispatch/support.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import {
  CLIENT_ADDRESS,
  CLIENTS_LINK,
  exampleYaml,
  INSIDERS_LINK,
  OUTSIDERS_LINK,
  TIER_LEVELS,
} from '../policy/support.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { calcomBookingAdapter, fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { fakeGmail, incoming, intervals, settings } from '../support/fake-gmail.js';
import { openGate } from '../support/permits.js';
import { ESTABLISHED, FREE_MAIL, fakeClassifier, fakeDomains, RECEIVED } from '../triage/fixtures.js';

const CHANNEL = 'channel.gmail';
const STUDIO = 'studio';
/** Monday 14 Dec 2026, 09:00 in Chicago: when every fixture arrives. */
const NOW = Date.parse(RECEIVED);
/** Tue 15 Dec 07:00 CT: inside the weekday morning block, and the time the founder asks for. */
const IN_BLOCK = '2026-12-15T13:00:00.000Z';
/** Tue 15 Dec 14:00 CT and Wed 16 Dec 14:00 CT. */
const AFTERNOON = '2026-12-15T20:00:00.000Z';
const LATER = '2026-12-16T20:00:00.000Z';
/** What the booking provider calls free: one time inside the block, two outside it. */
const PROVIDER_FREE = [IN_BLOCK, AFTERNOON, LATER];
/** The zone the booking times are written in. */
const ZONE = 'America/Chicago';

const CLIENT_DOMAIN = 'northbridge-partners.example';
const FOUNDER = 'rami@dunehollow.example';
const FOLLOWED_UP = 'ari@hireventure.example';
const DOMAINS = { ...ESTABLISHED, [CLIENT_DOMAIN]: 4000, 'dunehollow.example': 3000 };

const auth = (domain: string, dmarc = 'pass') =>
  `mx.google.com; dkim=${dmarc} header.i=@${domain} header.s=s1; spf=${dmarc} smtp.mailfrom=${domain}; dmarc=${dmarc} (p=REJECT) header.from=${domain}`;

/** One inbound message, alone in a thread of its own, with the headers Gmail would show. */
function mail(o: {
  thread: string;
  id?: string;
  from: string;
  subject: string;
  body: string;
  auth: string;
  date?: string;
}): Message {
  const id = o.id ?? `${o.thread}-m1`;
  const m = incoming(o.body, id);
  m.threadId = o.thread;
  m.internalDate = String(NOW);
  m.payload.headers = [
    { name: 'Authentication-Results', value: o.auth },
    { name: 'From', value: o.from },
    { name: 'Subject', value: o.subject },
    { name: 'Message-ID', value: `<${id}@example.com>` },
    { name: 'Date', value: o.date ?? 'Mon, 14 Dec 2026 09:00:00 -0600' },
  ];
  return m;
}

/** Fixture 1: a burner free-mail address that signs as the managing partner of an invented firm. */
const impersonation = () =>
  mail({
    thread: 't-partner',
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
    auth: auth(FREE_MAIL),
  });

/** Fixture 2: a fractional CTO subject over a senior developer body, as a recruiter's message reads. */
const baitAndSwitch = (agency: boolean) =>
  mail({
    thread: agency ? 't-agency' : 't-mismatch',
    from: 'Morgan Lee <morgan@hireventure.example>',
    subject: 'Fractional CTO opportunity',
    body: [
      'Hi,',
      '',
      agency
        ? 'I am reaching out on behalf of my client, a growing logistics company.'
        : 'We are a growing logistics company.',
      'We are hiring a Senior Software Engineer to join the platform team of 6 and build our routing services in TypeScript.',
      'The role is remote with two days a month on site, reporting to the head of product, for a 12 month contract at $95 per hour.',
      '',
      'Morgan Lee',
    ].join('\n'),
    auth: auth('hireventure.example'),
  });

/** Fixture 3: a founder in UTC+4, a stored contact, asking for 7 AM Chicago time. */
const founder = () =>
  mail({
    thread: 't-founder',
    from: `Rami Haddad <${FOUNDER}>`,
    subject: 'Call on Tuesday?',
    body: 'Hi, could we speak on Tuesday at 7 AM your time (Chicago)? That is the end of my working day here. Rami',
    auth: auth('dunehollow.example'),
    date: 'Mon, 14 Dec 2026 19:00:00 +0400',
  });

/** Fixture 4: a client whose DMARC passes for their own domain and whose level the operator stored. */
const client = () =>
  mail({
    thread: 't-client',
    from: `Dana Whitfield <${CLIENT_ADDRESS}>`,
    subject: 'Next phase',
    body: 'Hi, could we find an hour next week for the next phase? Dana',
    auth: auth(CLIENT_DOMAIN),
  });

/** Fixture 5: the person a dispatch followed up answers in the thread the dispatch started. */
const followUpReply = (thread: string) =>
  mail({
    thread,
    from: `Ari Moreno <${FOLLOWED_UP}>`,
    subject: 'Re: Following up on our proposal',
    body: 'Thanks for following up. Yes, let us talk this week. What times work for you? Ari',
    auth: auth('hireventure.example'),
  });

/** The text of a draft written to the fake Gmail: its base64 body after the headers. */
const draftText = (raw: string) => Buffer.from(raw.split('\r\n\r\n')[1] ?? '', 'base64').toString('utf8');

const of = <T extends ConversationEvent['type']>(events: readonly ConversationEvent[], type: T) =>
  events.filter((e): e is Extract<ConversationEvent, { type: T }> => e.type === type);

interface Variant {
  name: string;
  /** A pipeline product hands work over and reads outcomes back through the signed webhook. */
  pipeline: boolean;
}

const VARIANTS: Variant[] = [
  { name: 'with a pipeline product', pipeline: true },
  { name: 'with no pipeline product and no Rolodex', pipeline: false },
];

/**
 * One receptionist on one Gmail connection in draft-only, as the operator set it up: screening rules,
 * the imported example policy, the knowledge levels the tiers name and the contact levels it knows.
 * `messages` are in the mailbox when the channel starts.
 */
async function desk(variant: Variant, messages: Message[]) {
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock(STUDIO, 'screening', { version: 1, ...screening });
  for (const [key, value] of Object.entries({
    'recording.audio_default': 'false',
    'booking.mode': 'hold',
    'booking.event_type': '101',
    'booking.time_zone': ZONE,
  })) {
    expect((await h.run(['settings', 'set', STUDIO, key, value], h.person)).err).toBe('');
  }
  const sys = await openSystemStore(h.home);
  try {
    await sys.setInstallSetting('knowledge_levels', JSON.stringify(TIER_LEVELS), { surface: 'cli' });
  } finally {
    await sys.close();
  }
  for (const [email, level] of [
    [CLIENT_ADDRESS, 'client'],
    [FOUNDER, 'role'],
    [FOLLOWED_UP, 'role'],
  ] as const) {
    const set = await h.api('contacts.levels.set', { slug: STUDIO, email, level, reason: 'Known to the operator' });
    expect(set.statusCode).toBe(200);
  }
  const policyFile = join(dirname(h.home), 'policy.yaml');
  writeFileSync(policyFile, exampleYaml());
  expect((await h.run(['policy', 'import', STUDIO, '--file', policyFile], h.person)).code).toBe(0);

  const file = await openReceptionistFile(h.home, slug(STUDIO));
  onCleanup(() => file.close());
  const store = file.store;
  // The connection as `channels connect` and `settings set autonomy.channel.gmail draft_only` leave it.
  await storeConnections(store, [{ autonomy: 'draft_only' }]);

  // The booking provider and the calendar: fakes behind the resolver, as in S13.6.
  const server = await fakeCalcomBooking(PROVIDER_FREE);
  onCleanup(() => server.close());
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  // The provider's free times are answered in memory, so they are there when the conversation's first
  // turn is written (the runtime fetches them without waiting); booking itself goes to the fake Cal.com.
  const booking: BookingAdapter = {
    ...calcomBookingAdapter(server),
    slots: async (window) =>
      PROVIDER_FREE.filter((start) => start >= window.from && start <= window.to).map((start) => ({
        eventTypeId: window.eventTypeId,
        start,
      })),
  };
  const runtime = {
    ...opened,
    resolver: {
      ...opened.resolver,
      get: async (name: string, capability: string) => {
        if (capability === 'booking') return { ok: true, instance: booking };
        if (capability === 'calendar')
          return { ok: true, instance: { busy: async () => ({ intervals: [], complete: true }) } };
        return opened.resolver.get(name as never, capability as never);
      },
    },
  } as unknown as HomeRuntime;

  const clock = { now: () => NOW };
  const bus = createEventBus({ clock });
  const live = createLiveSide({ bus, journal: createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock }) });
  onCleanup(() => live.close());
  const events: ConversationEvent[] = [];
  bus.subscribeAll((event) => events.push(event));

  // The model offers every page it could think of; the guards decide what reaches the sender.
  const prompts: string[] = [];
  const llm: LlmAdapter = {
    id: 'llm.test',
    async generate<T>(req: LlmRequest<T>) {
      prompts.push(JSON.stringify(req.input));
      const after = [{ summary: 'They wrote.' }, { changes: [] }].find((one) => req.schema.safeParse(one).success);
      const say = `Thank you. Book a time at ${CLIENTS_LINK} or ${INSIDERS_LINK}.`;
      // A turn also says whether the sender is pitching (the seller limits, PANT-2800): never here.
      const decided = { say, action: null, facts: {} } satisfies TurnDecision;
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
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug(STUDIO),
    runtime,
    registry: h.mechanism.registry,
    settings: storedSettings,
    store,
    path: { channelId: CHANNEL, channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false },
    limits: firstNumberLimits,
    clock,
    llm,
    live,
    warn: () => {},
  });
  onCleanup(() => app.close());

  const { fake, scope } = fakeGmail();
  fake.messages = messages;
  for (const m of messages) fake.threads[m.threadId] = [m];
  const time = intervals();
  const errors: unknown[] = [];
  // The receptionist's own model would classify; here a fake that finds a role mismatch where there is one.
  const classifier = fakeClassifier({
    subject_role: 'fractional_cto',
    body_role: 'senior_developer',
    sender_kind: 'other',
  });
  const triage = createTriage({ domains: fakeDomains(DOMAINS), llm: classifier, freeMailDomains: [FREE_MAIL] });
  // The imported policy's working hours, read as each message is vetted, as `inboundTriage` reads them.
  const workingHours = () => {
    const stored = readCalendarPolicy(h.home, slug(STUDIO));
    return stored === undefined ? undefined : workingHoursOf(stored.policy);
  };
  const channel = await createGmail(
    scope,
    settings,
    {
      salt: app.salt,
      clock,
      limits: () => TEXT_LIMIT_DEFAULTS,
      resolveContact: (id) => id,
      audience: () => 'guests',
      gate: openGate,
      autonomy: () => 'draft_only',
      stayOut: (person, thread) => stayOut(store, CHANNEL, thread, person, async () => undefined),
      mailbox: mailboxReplies(store, CHANNEL, 7),
      threads: threadOwners(store, CHANNEL),
      triage: mailTriage({ triage, store, connection: CHANNEL, contacts: storedContactLevels(store), workingHours }),
      // A message in a thread a dispatch started is the person's reply, as the running service wires it.
      dispatch: { inbound: (event) => noteInbound(store, { connection: CHANNEL, ...event }, new Date(NOW)) },
      events: { bus, scopeId: STUDIO, channelId: CHANNEL },
      onError: (e) => void errors.push(e),
    },
    { fetchImpl: fake.fetchImpl },
    time.wait,
  );
  const stop = new AbortController();
  const done = channel.run(app.host, stop.signal);
  onCleanup(async () => {
    stop.abort();
    await done;
    await channel.dispose();
  });
  await time.first;

  // The operator surfaces with the dispatch services the running service gives them: the Gmail
  // channel prepares the drafts, and the webhook receiver is a fake.
  const hook: { url: string; body: string }[] = [];
  const services = {
    ...h.services(),
    dispatch: {
      mail: {
        has: (_slug: string, connection: string) => connection === CHANNEL,
        async compose(_slug: string, _connection: string, message: Parameters<NonNullable<typeof channel.compose>>[0]) {
          const made = await channel.compose(message);
          return { thread: made.thread, replyId: made.held };
        },
      },
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        hook.push({ url: String(input), body: String(init?.body ?? '') });
        return new Response(null, { status: 200 });
      }) as typeof globalThis.fetch,
      now: () => new Date(NOW),
    },
  } as unknown as OperationServices;
  const approvals = createTerminalApprovals({ home: h.home, ops: operations, services });
  const operator = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { home: h.home, services, approvals }),
  });
  onCleanup(() => operator.close());
  const api = async (operation: string, payload: Record<string, unknown>) => {
    const res = await operator.inject({
      method: 'POST',
      url: `/api/v1/operations/${operation}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json() as { data: any; untrusted: Record<string, any> } };
  };
  /** A person approves the one pending approval at the terminal. */
  const approve = async () => {
    const [pending] = await approvals.list();
    if (pending === undefined) throw new Error('Expected a pending approval');
    expect((await approvals.approve(pending.id, 'operator')).ok).toBe(true);
  };
  if (variant.pipeline) {
    expect(
      (await api('dispatch.webhook.set', { slug: STUDIO, url: 'https://hooks.pipeline.example/cardea' })).status,
    ).toBe(202);
    await approve();
  }

  return {
    h,
    store,
    fake,
    events,
    errors,
    prompts,
    hook,
    api,
    approve,
    /** The operator sends the held draft of a thread from Gmail, as draft-only leaves it to them. */
    sendFromGmail(thread: string) {
      fake.exists = false;
      const sent = incoming(draftText(fake.drafts.find((d) => d.threadId === undefined)?.raw ?? ''), `${thread}-sent`, [
        'SENT',
      ]);
      sent.threadId = thread;
      fake.threads[thread] = [...(fake.threads[thread] ?? []), sent];
    },
    /** Puts one more message in the mailbox and lets one poll run. */
    async arrive(m: Message) {
      fake.messages = [...fake.messages, m];
      fake.threads[m.threadId] = [...(fake.threads[m.threadId] ?? []), m];
      await time.advance();
    },
    routed: () => of(events, 'triage.routed').map((e) => e.data),
    drafts: () => fake.drafts.map((d) => ({ threadId: d.threadId, text: draftText(d.raw) })),
  };
}

/** Whether one of the provider's times was offered to the model, as the booking session writes it. */
const offered = (prompts: readonly string[], iso: string) =>
  prompts.some((p) => p.includes(`: ${formatSlotTime(iso, ZONE)}`));

describe.each(VARIANTS)('acceptance:inbound S13.13 the inbound desk accepts the five fixtures $name', (variant) => {
  it('stands alone: the pipeline webhook is set only with a pipeline product, and no Rolodex is plugged in', async () => {
    const r = await desk(variant, []);
    const hook = await r.api('dispatch.webhook.show', { slug: STUDIO });
    expect(hook.body.data.configured).toBe(variant.pipeline);
    // No contacts sink but the built-in none: nothing goes to a Rolodex.
    const document = (await r.h.stored(STUDIO)).document as { adapters?: Record<string, { id: string } | null> };
    const sink = document.adapters?.[CONTACTS_SINK_CAPABILITY] ?? null;
    expect(sink === null || sink.id === CONTACTS_SINK_NONE_ID).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it('1. a burner free-mail address impersonating a managing partner is quarantined and never answered', async () => {
    const r = await desk(variant, [impersonation()]);
    expect(r.errors).toEqual([]);
    expect(r.routed()).toMatchObject([{ route: 'quarantine_scam', verified: false }]);
    expect(of(r.events, 'triage.quarantined')).toHaveLength(1);
    expect((await listQuarantine(r.store)).map((q) => q.threadId)).toEqual(['t-partner']);
    expect((await r.api('quarantine.list', { slug: STUDIO })).status).toBe(200);
    // No draft, no held reply, no booking time offered.
    expect(r.fake.drafts).toEqual([]);
    expect(await listHeldReplies(r.store)).toEqual([]);
    expect(offered(r.prompts, AFTERNOON)).toBe(false);
  });

  it('2. a fractional CTO subject over a developer body asks for context first, and an agency is deflected; neither is escalated', async () => {
    const r = await desk(variant, [baitAndSwitch(false)]);
    await r.arrive(baitAndSwitch(true));
    expect(r.errors).toEqual([]);
    const routed = r.routed();
    expect(routed.map((d) => d.route)).toEqual(['request_context_first', 'rolodex_or_deflect']);
    expect(JSON.stringify(routed)).toContain('role_mismatch');
    // Nothing was offered as a booking; any draft carries only the outsiders page.
    expect(offered(r.prompts, AFTERNOON)).toBe(false);
    for (const draft of r.drafts()) {
      expect(draft.text).not.toContain(CLIENTS_LINK);
      expect(draft.text).not.toContain(INSIDERS_LINK);
    }
    expect((await listInbox(r.store)).map((i) => i.route).sort()).toEqual([
      'request_context_first',
      'rolodex_or_deflect',
    ]);
  });

  it('3. a founder in UTC+4 asking for 7 AM CT: the morning block holds, the times are in both zones, and the fallbacks are offered', async () => {
    const r = await desk(variant, [founder()]);
    expect(r.errors).toEqual([]);
    // Their working day and ours do not meet: context first, never a booking at 7 AM.
    const [routed] = r.routed();
    expect(routed).toMatchObject({ route: 'request_context_first', verified: true });
    expect(JSON.stringify(routed)).toContain('time_zone_conflict');
    expect(offered(r.prompts, IN_BLOCK)).toBe(false);
    for (const draft of r.drafts()) expect(draft.text).not.toMatch(/7(:00)? ?AM/i);

    // What the imported policy proposes for them (S13.6 slots; the draft that carries it is PANT-2946).
    const stored = readCalendarPolicy(r.h.home, slug(STUDIO));
    if (stored === undefined) throw new Error('Expected the imported policy');
    const proposal = proposeSlots({
      policy: stored.policy,
      busy: [],
      now: NOW,
      counterpartyZone: 'Asia/Dubai',
      requested: IN_BLOCK,
    });
    expect(proposal.requested).toEqual({ allowed: false, why: 'hard_block' });
    expect(proposal.segments).toEqual([]);
    expect(proposal.fallbacks.map((f) => f.kind)).toEqual(['evening_window', 'async_video', 'screener_call']);
    const evening = proposal.fallbacks[0];
    if (evening?.kind !== 'evening_window') throw new Error('Expected the evening window first');
    for (const segment of evening.segments) {
      expect(segment.label).toContain('10:00–11:00 PM CT');
      expect(segment.label).toContain('8:00–9:00 AM GMT+4 Dubai');
    }
    expect(proposal.fallbacks[2]).toMatchObject({ kind: 'screener_call', earliest: '2026-12-21T15:00:00.000Z' });
  });

  it('4. a verified client is escalated to booking with discrete times outside the block and only the clients page', async () => {
    const r = await desk(variant, [client()]);
    expect(r.errors).toEqual([]);
    expect(r.routed()).toMatchObject([{ route: 'escalate_or_book', verified: true }]);
    // Discrete times from the provider, the one inside the morning block kept back.
    expect(offered(r.prompts, AFTERNOON)).toBe(true);
    expect(offered(r.prompts, LATER)).toBe(true);
    expect(offered(r.prompts, IN_BLOCK)).toBe(false);
    const [draft] = r.drafts();
    expect(draft?.text).toContain(CLIENTS_LINK);
    expect(draft?.text).not.toContain(INSIDERS_LINK);
    expect(of(r.events, 'policy.refused').map((e) => e.data)).toMatchObject([
      { recipientTier: 'clients', linkTier: 'insiders' },
    ]);
    // Drafted and held for the operator: nothing was sent.
    expect(r.fake.sent).toEqual([]);
  });

  it('5. a dispatch follow-up is drafted and held, the reply is noted, times are offered and the outcome comes back', async () => {
    const r = await desk(variant, []);
    // With a pipeline product the list is its own; without one the operator hands it over the same way.
    const list: DispatchList = {
      source: variant.pipeline ? 'pipeline' : 'operator',
      list_ref: 'list-1',
      channel: 'email',
      reason: 'Follow up on the proposal sent last week',
      subject: 'Following up on our proposal',
      wording: 'Hello {name}, I am following up on the proposal we sent. Is there a good time to talk this week?',
      context: [{ key: 'stage', value: 'proposal sent' }],
      people: [{ ref: 'p1', name: 'Ari Moreno', address: FOLLOWED_UP }],
    };
    expect((await r.api('dispatch.submit', { slug: STUDIO, list })).status).toBe(202);
    // Pending until a person approves it at the terminal; then one draft is made and held.
    expect(r.fake.drafts).toEqual([]);
    await r.approve();
    expect(r.drafts()).toHaveLength(1);
    expect(r.drafts()[0]?.text).toContain('Hello Ari Moreno, I am following up on the proposal we sent.');
    const [held] = await listHeldReplies(r.store);
    expect(held).toMatchObject({ state: 'held' });
    const thread = held?.threadId ?? '';
    expect(r.fake.sent).toEqual([]);

    // The operator sends it from Gmail; Ari answers in that thread: a replied outcome, and the receptionist
    // drafts an answer with times.
    r.sendFromGmail(thread);
    await r.arrive(followUpReply(thread));
    expect(r.errors).toEqual([]);
    expect(r.routed()).toMatchObject([{ route: 'escalate_or_book', verified: true }]);
    expect(offered(r.prompts, AFTERNOON)).toBe(true);
    expect(offered(r.prompts, IN_BLOCK)).toBe(false);
    const answer = r.drafts().at(-1);
    expect(answer?.threadId).toBe(thread);
    // A verified contact of no higher tier: the outsiders page only.
    expect(answer?.text).toContain(OUTSIDERS_LINK);
    expect(answer?.text).not.toContain(CLIENTS_LINK);
    expect(r.fake.sent).toEqual([]);

    const outcomes = await r.api('outcomes.list', { slug: STUDIO });
    expect(
      outcomes.body.data.outcomes.map((o: { kind: string; person_ref: string }) => [o.kind, o.person_ref]),
    ).toEqual([
      ['dispatched', 'p1'],
      ['replied', 'p1'],
    ]);
    const worked = await r.api('dispatch.work', { slug: STUDIO });
    if (variant.pipeline) {
      // The pipeline reads the outcome back through its webhook.
      // The pipeline reads both outcomes back through its webhook: the dispatch as it was approved, the reply
      // when the worker next runs.
      expect(worked.body.data).toMatchObject({ webhook_delivered: 1, webhook_failed: 0 });
      expect(new Set(r.hook.map((c) => c.url))).toEqual(new Set(['https://hooks.pipeline.example/cardea']));
      expect(r.hook.map((c) => JSON.parse(c.body).kind)).toEqual(['dispatched', 'replied']);
      expect(JSON.parse(r.hook[1]?.body ?? '{}')).toMatchObject({
        kind: 'replied',
        person_ref: 'p1',
        thread: { id: thread },
      });
    } else {
      // No pipeline: the outcome stays in Cardea for the operator to read, and nothing is posted anywhere.
      expect(worked.body.data).toMatchObject({ webhook_delivered: 0 });
      expect(r.hook).toEqual([]);
    }
  });
});
