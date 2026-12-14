// Channels plan 4.4 on the running service: somebody who asked for a code in a chat calls, and keys it on
// the stored phone path, through the carrier's signed requests and its voice link. Then they call again,
// and the calls of a phone that was linked keep its own contact.
import { afterEach, describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES } from '../../src/channels/text/lines.js';
import { createPairingSide } from '../../src/core/pairing-side.js';
import { contactIdFor } from '../../src/knowledge/contact-id.js';
import { linkContact, listContactLinks } from '../../src/knowledge/contact-links.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { openReceptionistFile, readReceptionistFile } from '../../src/store/receptionist-store.js';
import { slug } from '../store/fixtures.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { SLUG } from '../support/fake-providers.js';
import { FAKE_CALLER } from '../support/fake-relay.js';
import { type LivePhone, livePhone, sayAll, until } from '../support/live-phone.js';

const ACCOUNT = `ct_${'a'.repeat(24)}`;
const OTHER_CONTACT = `ct_${'b'.repeat(24)}`;

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const contactOf = async (p: LivePhone): Promise<unknown> => {
  const id = (await p.live())[0]?.session_id ?? '';
  return (await p.events(id)).events[0]?.data.contactId;
};

describe('pairing on the stored phone path', () => {
  it('a keyed code and a keyed 1 link the account, with the code in no event', async () => {
    phone = await livePhone();
    const { h, carrier } = phone;
    const turnedOn = await h.run(['settings', 'set', SLUG, 'identity.self_pairing', 'true'], { confirm: true });
    expect(turnedOn.err).toBe('');
    // The chat side of the same service: the code is in the receptionist's file, where the call finds it.
    const chat = createPairingSide({
      home: h.home,
      clock: { now: () => Date.now() },
      enabled: async () => true,
      warn: (_slug, error) => {
        throw error;
      },
    })(slug(SLUG)).text;
    const line = await chat.link({ aliasId: ACCOUNT, kind: 'slack', attested: true }, async () => {});
    const code = /\b\d{6}\b/.exec(line ?? '')?.[0] ?? '';
    expect(line).toBe(PAIRING_TEXT_LINES.code(code));

    // The carrier does not confirm this caller's number: refused, and the code is still good.
    const unconfirmed = await carrier.call();
    const first = await unconfirmed.connect();
    await waitFor(() => first.isOpen());
    for (const digit of `*${code}`) first.press(digit);
    await waitFor(() => first.spoken().includes(PAIRING_CALL_LINES.claimed));
    await unconfirmed.hangUp();
    await until(async () => (await phone?.live())?.length === 0);

    const call = await carrier.call({ stirVerstat: 'TN-Validation-Passed-A' });
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    for (const digit of `*${code}`) relay.press(digit);
    await waitFor(() => relay.spoken().includes(PAIRING_CALL_LINES.question));
    const links = () => readReceptionistFile(h.home, slug(SLUG), listContactLinks);
    expect(await links()).toEqual([]);
    // Long enough for the question to have been heard.
    await new Promise((resolve) => setTimeout(resolve, 3_100));
    relay.press('1');
    await waitFor(() => relay.spoken().includes(PAIRING_CALL_LINES.linked));

    const caller = await contactOf(phone);
    expect(await links()).toMatchObject([{ aliasId: ACCOUNT, contactId: caller, linkedBy: 'pairing' }]);
    const id = (await phone.live())[0]?.session_id ?? '';
    const { events, text } = await phone.events(id);
    expect(events.filter((e) => e.type === 'turn.heard')).toHaveLength(8);
    expect(text).toContain('•');
    for (const digit of new Set(code)) expect(text).not.toContain(`"text":"${digit}"`);
    expect(h.asked).toEqual([]);
    await call.hangUp();
  });

  it('a call from a number that is linked runs as the contact it is linked to', async () => {
    phone = await livePhone();
    const { store, close } = await openReceptionistFile(phone.h.home, slug(SLUG));
    const aliasId = contactIdFor(await ensureContactSalt(store), 'phone', FAKE_CALLER);
    await store.transaction((tx) =>
      linkContact(tx, {
        aliasId,
        contactId: OTHER_CONTACT,
        aliasKind: 'phone',
        linkedBy: 'operator',
        at: '2026-01-01T00:00:00.000Z',
      }),
    );
    await close();
    phone.h.script([{ say: 'Thank you.', action: null }]);
    const call = await phone.carrier.call();
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    await sayAll(relay, ['Hello.']);
    expect(await contactOf(phone)).toBe(OTHER_CONTACT);
    await call.hangUp();
  });
});
