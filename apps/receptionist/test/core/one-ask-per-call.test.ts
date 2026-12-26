// PANT-3537 (PANT-3530 with PANT-3540): whatever `sellers.handling` says, one call files one contact and holds at
// most one email. Through the receptionist as `cardea start` builds it; only the model is a fake, nothing is sent.
import { firstNumberLimits, type LlmAdapter, type LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { consoleContact } from '../../src/channels/console/adapter.js';
import { storedSettings } from '../../src/cli/services.js';
import { listRows } from '../../src/contacts-outbox/store.js';
import { deriveContactId } from '../../src/contracts/contact.js';
import { openReceptionistRuntime } from '../../src/core/receptionist-runtime.js';
import { SELLER_ONE_PAGER_SOURCE } from '../../src/dispatch/one-pager.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { partyTurn } from '../calls/support.js';
import { storeConnections } from '../dispatch/support.js';
import { baseInput } from '../screening/fixtures.js';
import { settingsHome } from '../settings/helpers.js';
import { onCleanup, slug } from '../store/fixtures.js';
import { runTurn } from '../support/record-events.js';

const person = { confirm: async () => true };
const LINES = [
  'Hi, this is Sam Example from Example Leads. We sell lead lists.',
  'My address is sam@leads.example. A list is 90 dollars.',
];

/** Hears a seller: it asks once, then closes. Says so in the field of the path the receptionist is on. */
function sellerModel(): LlmAdapter {
  let turns = 0;
  return {
    id: 'llm.fake',
    async generate<T>(req: LlmRequest<T>) {
      const shape = Object.keys((req.schema as unknown as { shape: object }).shape);
      let value: unknown;
      if (shape.includes('say')) {
        turns += 1;
        const message = { callerName: 'Sam Example', note: 'Email: sam@leads.example' };
        const hearing = shape.includes('brings');
        value = {
          facts: {},
          say: turns === 1 ? 'You sell lead lists. What is your email address?' : 'Thank you, I have noted that.',
          action:
            turns === 1 ? null : hearing ? { type: 'end', reason: 'completed' } : { type: 'take_message', message },
          ...(hearing ? { brings: 'sell' } : shape.includes('pitch') ? { pitch: true } : {}),
        };
      } else if (shape.includes('offer')) {
        const said = { name: 'Sam Example', company: 'Example Leads', email: 'sam@leads.example' };
        value = { ...said, offer: 'Lead lists.', cost: '', how: '' };
      } else value = shape.includes('summary') ? { summary: 'A seller called.' } : { changes: [] };
      const usage = { inputTokens: 1, outputTokens: 1 };
      return { value: value as T, usage, finishReason: 'stop' as const, model: 'fake' };
    },
  };
}

/** One phone call from a seller; what is on file once everything after the call has settled. */
async function sellerCalls(settings: Record<string, string>, from?: string) {
  const h = await settingsHome();
  const { operatorSegments: _segments, ...screening } = baseInput();
  await h.storeRuleBlock('studio', 'screening', { version: 1, ...screening });
  for (const [key, value] of Object.entries({ 'recording.audio_default': 'false', ...settings })) {
    expect((await h.run(['settings', 'set', 'studio', key, value], person)).err).toBe('');
  }
  const file = await openReceptionistFile(h.home, slug('studio'));
  onCleanup(() => file.close());
  await storeConnections(file.store, [{ autonomy: 'approve_before_send' }]);
  const opened = h.mechanism.open(h.home);
  onCleanup(() => opened.close());
  const warned: string[] = [];
  const app = await openReceptionistRuntime({
    home: h.home,
    slug: slug('studio'),
    runtime: opened,
    registry: h.mechanism.registry,
    settings: storedSettings,
    path: {
      channelId: 'channel.phone-telnyx',
      runtimeId: 'voice_runtime.carrier_speech',
      runtimeAudioRecording: false,
    },
    limits: firstNumberLimits,
    llm: sellerModel(),
    warn: (_error, message) => warned.push(message),
  });
  const contact = {
    ...consoleContact(app.salt, 'caller'),
    ...(from === undefined ? {} : { contactId: deriveContactId(app.salt, 'phone', from) }),
  };
  const session = await app.host.begin({ channelSessionRef: 'seller', contact });
  for (const line of LINES) await runTurn(session.handler, partyTurn(session.sessionId, contact, line));
  await session.finish({ by: 'engine' });
  // Closing waits for what runs after a call.
  await app.close();
  const memory = file.store.installMemory;
  const contacts = memory ? await listRows(memory, file.store.receptionistId) : [];
  const emails = await file.store.all<{ source: string; list_ref: string }>('select source, list_ref from dispatches');
  return { contacts, emails, warned };
}

describe('one call, one contact, at most one email', () => {
  it('heard out: exactly one draft contact and one held email', async () => {
    const { contacts, emails, warned } = await sellerCalls({});
    expect(warned).toEqual([]);
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({
      state: 'waiting',
      proposal: { trusted: { outcome: 'seller' }, untrusted: { emails: ['sam@leads.example'] } },
    });
    expect(emails).toEqual([{ source: SELLER_ONE_PAGER_SOURCE, list_ref: expect.stringMatching(/^call:/) }]);
  });

  it('heard out with the ask switched off: the contact, no email and no word of a page', async () => {
    const { contacts, emails } = await sellerCalls({ 'house_rules.ask_one_pager': 'false' });
    expect(contacts).toHaveLength(1);
    expect(contacts[0]?.proposal.untrusted.summary).not.toMatch(/one-page/);
    expect(emails).toEqual([]);
  });

  it('declined: still one contact and one email, from the same source', async () => {
    const { contacts, emails } = await sellerCalls({ 'sellers.handling': 'decline' });
    expect(contacts).toHaveLength(1);
    expect(contacts[0]?.proposal.untrusted.emails).toEqual(['sam@leads.example']);
    expect(emails).toEqual([{ source: SELLER_ONE_PAGER_SOURCE, list_ref: expect.stringMatching(/^call:/) }]);
  });

  it('on the never list: a message only, not heard out and not asked for a page', async () => {
    const never = { 'house_rules.never_through.add': '+15550100199' };
    const { contacts, emails } = await sellerCalls(never, '+15550100199');
    expect(contacts.map((row) => row.proposal.trusted.outcome)).not.toContain('seller');
    expect(emails).toEqual([]);
  });

  it('sent through: nobody is asked for a page', async () => {
    const { emails } = await sellerCalls({ 'sellers.handling': 'send_through' });
    expect(emails).toEqual([]);
  });
});
