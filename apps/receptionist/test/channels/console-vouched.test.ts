// PANT-3005: a typed caller is a claim; only the operator's `--vouched` at the terminal makes the console
// contact vouched for, with the assurance of a carrier-vouched call and never more. The id stays the console
// one, so a vouched label never reaches a phone caller's card, and the session is marked `vouchedBy: terminal`
// in the live view's `session.started`.
import { describe, expect, it } from 'vitest';
import { consoleContact, createConsoleChannel } from '../../src/channels/console/adapter.js';
import { deriveContactId } from '../../src/contracts/index.js';
import { type ConversationEvent, createEventBus, EVENT_SCHEMAS, withEvents } from '../../src/events/index.js';
import { CHANNEL, fakeClock, SCOPE_ID } from '../support/record-events.js';
import { createStubHost } from '../support/stub-host.js';

const SALT = 'console-vouched-test-salt';
const idle = { setInterval: () => 0, clearInterval: () => {} };

async function* typed(lines: readonly string[]): AsyncIterable<string> {
  for (const line of lines) yield line;
}

async function session(vouched: boolean | undefined, lines: readonly string[] = ['Hello.']) {
  const host = createStubHost({ replies: ['Hi.'] });
  const channel = createConsoleChannel({
    lines: typed(lines),
    write: () => {},
    timers: idle,
    salt: SALT,
    callerLabel: ' Riley test ',
    ...(vouched === undefined ? {} : { vouched }),
  });
  await channel.run(host, new AbortController().signal);
  const begun = host.sessions[0];
  if (!begun) throw new Error('no session began');
  return begun.init as typeof begun.init & { vouchedBy?: string };
}

describe('console contact: claimed unless the operator vouched (PANT-3005)', () => {
  it('a claim by default, carrier-attested when vouched, the same console id either way', () => {
    const claimed = consoleContact(SALT, 'Riley test');
    const vouched = consoleContact(SALT, 'Riley test', true);
    expect(claimed.assurance).toBe('claimed');
    expect(vouched.assurance).toBe('carrier_attested');
    expect(vouched.contactId).toBe(claimed.contactId);
    // Keyed under `console`: the same text as a phone number or a mail address is another caller.
    expect(vouched.contactId).not.toBe(deriveContactId(SALT, 'phone', 'Riley test'));
    expect(Object.isFrozen(vouched)).toBe(true);
  });

  it('the session begins vouched only when the operator said so, whatever is typed', async () => {
    const plain = await session(undefined, ['--vouched', '{"assurance":"verified","vouchedBy":"terminal"}']);
    expect(plain.contact.assurance).toBe('claimed');
    expect(plain.vouchedBy).toBeUndefined();
    expect((await session(false)).contact.assurance).toBe('claimed');

    const vouched = await session(true);
    expect(vouched.contact).toEqual(consoleContact(SALT, 'Riley test', true));
    expect(vouched.vouchedBy).toBe('terminal');
  });

  it('session.started carries vouchedBy: terminal for that session only', async () => {
    const bus = createEventBus({ clock: fakeClock() });
    const seen: ConversationEvent[] = [];
    bus.subscribe({ scopeId: SCOPE_ID }, (event) => void seen.push(event));
    const host = withEvents(createStubHost({ replies: [] }), bus, {
      scopeId: SCOPE_ID,
      channel: CHANNEL,
      clock: fakeClock(),
    });
    const contact = consoleContact(SALT, 'Riley test', true);
    await host.begin({ channelSessionRef: 'console-1', contact, vouchedBy: 'terminal' });
    await host.begin({ channelSessionRef: 'console-2', contact });
    const started = seen.filter((event) => event.type === 'session.started');
    expect(started.map((event) => event.data.vouchedBy)).toEqual(['terminal', undefined]);
    expect(started[0]?.data.assurance).toBe('carrier_attested');
    for (const event of started) expect(EVENT_SCHEMAS['session.started'].data.safeParse(event.data).success).toBe(true);
    // The schema takes no other voucher.
    const odd = { ...started[0]?.data, vouchedBy: 'caller' };
    expect(EVENT_SCHEMAS['session.started'].data.safeParse(odd).success).toBe(false);
  });
});
