// PANT-2985 (S13.7b, G12): the verified DMARC identity of an inbound Gmail message reaches the
// receptionist's host, so a known client gets their tier. Through the receptionist as `cardea start`
// builds it (imported policy, stored contact level, real host, engine and guards, live events) under the
// real Gmail adapter and inbound triage; only Gmail, the domain lookup, the models and the clock are
// fakes. Every address, firm and link is invented.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { firstNumberLimits, type LlmAdapter, type LlmRequest, type TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createGmail } from '../../src/adapters/channel/gmail/descriptor.js';
import type { Message } from '../../src/adapters/channel/gmail/mail.js';
import { TEXT_LIMIT_DEFAULTS } from '../../src/channels/text/limits.js';
import { storedSettings } from '../../src/cli/services.js';
import { createLiveSide } from '../../src/core/live-side.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { createEventBus } from '../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { storedContactLevels } from '../../src/policy/index.js';
import { mailboxReplies } from '../../src/replies/mailbox.js';
import { stayOut } from '../../src/replies/outreach.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { threadOwners } from '../../src/threads/owners.js';
import { createTriage, mailTriage } from '../../src/triage/index.js';
import { channelsHome } from '../channels/harness.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { fakeGmail, incoming, intervals, settings } from '../support/fake-gmail.js';
import { openGate } from '../support/permits.js';
import { fakeClassifier, fakeDomains, RECEIVED } from '../triage/fixtures.js';
import { CLIENT_ADDRESS, CLIENTS_LINK, exampleYaml, INSIDERS_LINK, OUTSIDERS_LINK, TIER_LEVELS } from './support.js';

const CHANNEL = 'channel.gmail';
const CLIENT_DOMAIN = 'northbridge-partners.example';

/** The client's message as Gmail shows it; `dmarc` is the receiving server's result for their domain. */
function fromClient(dmarc: 'pass' | 'fail'): Message {
  const m = incoming('Hi, could we find thirty minutes next week for the next phase? Dana', 'm1');
  m.internalDate = String(Date.parse(RECEIVED));
  m.payload.headers = [
    {
      name: 'Authentication-Results',
      value: `mx.google.com; dkim=${dmarc} header.i=@${CLIENT_DOMAIN}; spf=${dmarc} smtp.mailfrom=${CLIENT_DOMAIN}; dmarc=${dmarc} (p=REJECT) header.from=${CLIENT_DOMAIN}`,
    },
    { name: 'From', value: `Dana Whitfield <${CLIENT_ADDRESS}>` },
    { name: 'Subject', value: 'Next phase' },
    { name: 'Message-ID', value: '<m1@example.com>' },
    { name: 'Date', value: 'Mon, 14 Dec 2026 10:00:00 -0600' },
  ];
  return m;
}

/** The text of a draft written to the fake Gmail: its base64 body after the headers. */
const draftText = (raw: string) => Buffer.from(raw.split('\r\n\r\n')[1] ?? '', 'base64').toString('utf8');

async function receptionistOnGmail(dmarc: 'pass' | 'fail') {
  const h = await channelsHome([]);
  onCleanup(() => h.close());
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  expect((await h.run(['settings', 'set', 'studio', 'recording.audio_default', 'false'], h.person)).err).toBe('');
  const sys = await openSystemStore(h.home);
  try {
    await sys.setInstallSetting('knowledge_levels', JSON.stringify(TIER_LEVELS), { surface: 'cli' });
  } finally {
    await sys.close();
  }
  const level = await h.api('contacts.levels.set', {
    slug: 'studio',
    email: CLIENT_ADDRESS,
    level: 'client',
    reason: 'Retainer client',
  });
  expect(level.statusCode).toBe(200);
  const policyFile = join(dirname(h.home), 'policy.yaml');
  writeFileSync(policyFile, exampleYaml());
  expect((await h.run(['policy', 'import', 'studio', '--file', policyFile], h.person)).code).toBe(0);

  const clock = { now: () => Date.parse(RECEIVED) };
  const bus = createEventBus({ clock });
  const live = createLiveSide({ bus, journal: createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock }) });
  onCleanup(() => live.close());
  const events: ConversationEvent[] = [];
  bus.subscribeAll((event) => events.push(event));

  // The model offers every page it could think of; the guards decide what reaches the sender.
  const llm: LlmAdapter = {
    id: 'llm.test',
    async generate<T>(req: LlmRequest<T>) {
      const after = [{ summary: 'They wrote.' }, { changes: [] }].find((one) => req.schema.safeParse(one).success);
      const say = `Book a time at ${CLIENTS_LINK} or ${INSIDERS_LINK}.`;
      const decision: TurnDecision = { say, action: null, facts: {} };
      const value = req.schema.parse(
        after ??
          // With sellers heard out (PANT-3540) the turn asks what the caller brings instead.
          [
            { ...decision, pitch: false },
            { ...decision, brings: 'work' },
          ].find((one) => req.schema.safeParse(one).success) ?? { ...decision, pitch: false },
      );
      return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'test' };
    },
  };
  const file = await openReceptionistFile(h.home, slug('studio'));
  onCleanup(() => file.close());
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime: opened,
    registry: h.mechanism.registry,
    settings: storedSettings,
    store: file.store,
    path: { channelId: CHANNEL, channelKind: 'message', runtimeId: 'text', runtimeAudioRecording: false },
    limits: firstNumberLimits,
    clock,
    llm,
    live,
    warn: () => {},
  });
  onCleanup(() => app.close());

  const { fake, scope } = fakeGmail();
  fake.messages = [fromClient(dmarc)];
  const time = intervals();
  const errors: unknown[] = [];
  const store = file.store;
  const triage = createTriage({
    domains: fakeDomains({ [CLIENT_DOMAIN]: 4000 }),
    llm: fakeClassifier({ subject_role: 'none', body_role: 'none', sender_kind: 'other' }),
  });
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
      stayOut: (person, thread) => stayOut(store, CHANNEL, thread, person, async () => undefined),
      mailbox: mailboxReplies(store, CHANNEL, 7),
      threads: threadOwners(store, CHANNEL),
      triage: mailTriage({ triage, store, connection: CHANNEL, contacts: storedContactLevels(store) }),
      events: { bus, scopeId: 'studio', channelId: CHANNEL },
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
  return { fake, events, errors };
}

const of = <T extends ConversationEvent['type']>(events: readonly ConversationEvent[], type: T) =>
  events.filter((e): e is Extract<ConversationEvent, { type: T }> => e.type === type);

describe('PANT-2985 the verified mail identity reaches the booking tiers', () => {
  it('a stored client whose DMARC passes is routed escalate_or_book and their draft carries the clients page only', async () => {
    const r = await receptionistOnGmail('pass');
    expect(r.errors).toEqual([]);
    expect(of(r.events, 'triage.routed').map((e) => e.data)).toMatchObject([
      { route: 'escalate_or_book', verified: true },
    ]);
    expect(r.fake.drafts).toHaveLength(1);
    const text = draftText(r.fake.drafts[0]?.raw ?? '');
    expect(text).toContain(CLIENTS_LINK);
    expect(text).not.toContain(INSIDERS_LINK);
    expect(of(r.events, 'policy.refused').map((e) => e.data)).toMatchObject([
      { recipientTier: 'clients', linkTier: 'insiders' },
    ]);
  });

  it('the same address with DMARC failing is not verified: asked for context first, and only the outsiders page reaches it', async () => {
    const r = await receptionistOnGmail('fail');
    expect(r.errors).toEqual([]);
    const routed = of(r.events, 'triage.routed').map((e) => e.data);
    expect(routed).toMatchObject([{ verified: false }]);
    expect(routed[0]?.route).not.toBe('escalate_or_book');
    const text = draftText(r.fake.drafts[0]?.raw ?? '');
    expect(text).not.toContain(CLIENTS_LINK);
    expect(text).not.toContain(INSIDERS_LINK);
    expect(text).toContain(OUTSIDERS_LINK);
  });
});
