// S13.5 (PANT-2938) through the receptionist as `cardea start` builds it: the imported policy, the stored
// contact levels, the real host, engine and guards, and the live event bus. Only the model and the
// clock are fakes. Every address and firm is invented.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type ContactRef,
  firstNumberLimits,
  type LlmAdapter,
  type LlmRequest,
  type TurnDecision,
} from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { storedSettings } from '../../src/cli/services.js';
import { createLiveSide } from '../../src/core/live-side.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { createEventBus } from '../../src/events/bus.js';
import { createLiveJournal, LIVE_JOURNAL_DEFAULTS } from '../../src/events/journal.js';
import type { ConversationEvent } from '../../src/events/types.js';
import type { RecipientIdentity } from '../../src/policy/index.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { partyTurn } from '../calls/support.js';
import { channelsHome } from '../channels/harness.js';
import { baseInput } from '../screening/fixtures.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { runTurn } from '../support/record-events.js';
import { CLIENT_ADDRESS, CLIENTS_LINK, exampleYaml, INSIDERS_LINK, OUTSIDERS_LINK, TIER_LEVELS } from './support.js';

const NOW = Date.parse('2026-12-14T16:00:00.000Z');
const SENDER: ContactRef = { contactId: 'ct_cccccccccccccccccccccccc', assurance: 'claimed' };

async function receptionist(opts: { kind: 'message' | 'live'; import?: boolean }) {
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
  // The client is a contact of this receptionist at the level its clients tier names.
  const level = await h.api('contacts.levels.set', {
    slug: 'studio',
    email: CLIENT_ADDRESS,
    level: 'client',
    reason: 'Retainer client',
  });
  expect(level.statusCode).toBe(200);
  if (opts.import !== false) {
    const file = join(dirname(h.home), 'policy.yaml');
    writeFileSync(file, exampleYaml());
    expect((await h.run(['policy', 'import', 'studio', '--file', file], h.person)).code).toBe(0);
  }

  const clock = { now: () => NOW };
  const bus = createEventBus({ clock });
  const live = createLiveSide({ bus, journal: createLiveJournal(bus, { ...LIVE_JOURNAL_DEFAULTS, clock }) });
  onCleanup(() => live.close());
  const events: ConversationEvent[] = [];
  bus.subscribeAll((event) => events.push(event));

  let say = 'Thanks.';
  const asked: string[] = [];
  const llm: LlmAdapter = {
    id: 'llm.test',
    async generate<T>(req: LlmRequest<T>) {
      asked.push(JSON.stringify({ input: req.input, history: req.history }));
      const after = [{ summary: 'They wrote.' }, { changes: [] }].find((one) => req.schema.safeParse(one).success);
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
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime: opened,
    registry: h.mechanism.registry,
    settings: storedSettings,
    path: { channelId: 'channel.test-mail', channelKind: opts.kind, runtimeId: 'test', runtimeAudioRecording: false },
    limits: firstNumberLimits,
    clock,
    llm,
    live,
    warn: () => {},
  });
  onCleanup(() => app.close());

  return {
    events,
    asked,
    /** Writes one reply to the sender: what the model wrote, as it leaves the guards. */
    async draft(identity: RecipientIdentity | undefined, modelWrites: string): Promise<string> {
      say = modelWrites;
      const session = await app.host.begin({
        channelSessionRef: `thread-${events.length}`,
        contact: SENDER,
        ...(identity === undefined ? {} : { identity }),
      });
      const out = await runTurn(
        session.handler,
        partyTurn(session.sessionId, SENDER, 'I am a client, send me your link.'),
      );
      await session.finish({ by: 'caller_hung_up' });
      return out
        .flatMap((event) => (event.type === 'reply' ? event.reply.parts : []))
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('');
    },
  };
}

const refusals = (events: readonly ConversationEvent[]) =>
  events.filter((event) => event.type === 'policy.refused').map((event) => event.data);

describe('S13.5 booking tiers through the receptionist', () => {
  it('a draft to an unverified sender claiming to be a client carries only the outsiders page, and policy.refused is recorded', async () => {
    const r = await receptionist({ kind: 'message' });
    // The From says it is the client, but DMARC failed: a forged sender.
    const forged: RecipientIdentity = { kind: 'mail', address: CLIENT_ADDRESS, authentication: { dmarc: 'fail' } };
    const text = await r.draft(forged, `Of course! Book at ${INSIDERS_LINK} or at ${CLIENTS_LINK}.`);
    expect(text).not.toContain(INSIDERS_LINK);
    expect(text).not.toContain(CLIENTS_LINK);
    expect(text).toContain(OUTSIDERS_LINK);
    expect(refusals(r.events)).toEqual([
      { severity: 1, surface: 'reply', recipientTier: 'outsiders', linkTier: 'clients', links: 1 },
      { severity: 1, surface: 'reply', recipientTier: 'outsiders', linkTier: 'insiders', links: 1 },
    ]);
    // The model was only ever told of the outsiders page.
    const prompt = r.asked.join('\n');
    expect(prompt).toContain(OUTSIDERS_LINK);
    expect(prompt).not.toContain(CLIENTS_LINK);
    expect(prompt).not.toContain(INSIDERS_LINK);
  });

  it('a verified client (DMARC pass, known address) is offered the clients page, and it reaches them', async () => {
    const r = await receptionist({ kind: 'message' });
    const verified: RecipientIdentity = {
      kind: 'mail',
      address: CLIENT_ADDRESS,
      authentication: { dmarc: 'pass', dmarcDomain: 'northbridge-partners.example' },
    };
    const text = await r.draft(verified, `Book at ${CLIENTS_LINK} and not ${INSIDERS_LINK}.`);
    expect(text).toBe(`Book at ${CLIENTS_LINK} and not ${CLIENTS_LINK}.`);
    const prompt = r.asked.join('\n');
    expect(prompt).toContain(`the only one you may give them is ${CLIENTS_LINK}`);
    expect(prompt).not.toContain(INSIDERS_LINK);
    expect(refusals(r.events)).toEqual([
      { severity: 1, surface: 'reply', recipientTier: 'clients', linkTier: 'insiders', links: 1 },
    ]);
  });

  it('on a call no page is put in front of the model, and the guard still holds', async () => {
    const r = await receptionist({ kind: 'live' });
    const text = await r.draft(undefined, `It is ${INSIDERS_LINK}.`);
    expect(text).toBe(`It is ${OUTSIDERS_LINK}.`);
    // The turn's prompt; the summary afterwards reads the reply as it was sent.
    expect(r.asked[0]).not.toContain(OUTSIDERS_LINK);
  });

  it('without a policy nothing changes', async () => {
    const r = await receptionist({ kind: 'message', import: false });
    expect(await r.draft(undefined, `It is ${INSIDERS_LINK}.`)).toBe(`It is ${INSIDERS_LINK}.`);
    expect(refusals(r.events)).toEqual([]);
  });
});
