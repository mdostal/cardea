// PANT-2796: under D58 a contact is one identity per install, so a channel account linked to a caller at one
// receptionist is that caller at every receptionist of the install while memory is shared, and only there
// when it is not.
import { afterEach, describe, expect, it } from 'vitest';
import { openSystemStore } from '../../src/store/system-store.js';
import { slug as toSlug } from '../store/fixtures.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { FAKE_CALLER } from '../support/fake-relay.js';
import { sayAll } from '../support/live-phone.js';
import {
  type ChannelsInstall,
  channelsInstall,
  memoryText,
  OTHER_SLUG,
  personFor,
  SLACK,
  SLUG,
  slackAccount,
  thinking,
  until,
} from './channels-rig.js';

const ON_THE_PHONE = 'The garden plan has to be ready by Friday.';

let c: ChannelsInstall | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
});

describe('one contact across receptionists (PANT-2796)', () => {
  it('a link made at one receptionist is the same contact at the other while memory is shared', async () => {
    c = await channelsInstall();
    const i = c;
    const model = thinking((said, req) =>
      said.includes('What did I say')
        ? {
            say: memoryText(req).includes('garden plan') ? 'You told me about the garden plan.' : 'I do not know.',
            action: null,
          }
        : { say: 'Noted. What else?', action: null },
    );
    i.h.script(model);
    const chosen = await i.h.services.setAdapter(
      i.h.home,
      { slug: toSlug(OTHER_SLUG), capability: 'llm', adapter: 'llm.openai', settings: { model: 'gpt-5.4-mini' } },
      { actor: 'operator', via: 'cli', confirmedVia: 'prompt' },
    );
    expect(chosen).toMatchObject({ ok: true });
    for (const name of [SLUG, OTHER_SLUG]) {
      await i.connect(SLACK, name);
      await i.serveGuests(SLACK, name);
    }
    const riley = slackAccount('U0RILEY');
    const endAll = async (name: string) => {
      for (const row of await i.live(name)) {
        expect((await i.confirmed('calls.live.end', { slug: name, session_id: row.session_id })).status).toBe(200);
      }
      await until(async () => (await i.live(name)).length === 0);
    };

    // A call to the first receptionist.
    const call = await i.carrier.call({ stirVerstat: 'TN-Validation-Passed-A' });
    const relay = await call.connect();
    await waitFor(() => relay.isOpen());
    await sayAll(relay, [ON_THE_PHONE]);
    const caller = i.contactOf(await i.liveOn('channel.phone-twilio'));
    expect(caller).toBeDefined();
    await call.hangUp();
    await until(async () => (await i.live()).length === 0);

    // Unlinked, the Slack account is somebody else at the second receptionist.
    expect(await i.write(riley, 'What did I say?', OTHER_SLUG)).toBe('I do not know.');
    expect(i.contactOf(await i.liveOn(SLACK, OTHER_SLUG))).not.toBe(caller);
    await endAll(OTHER_SLUG);

    // The operator links the Slack account to the caller at the first receptionist only.
    const asked = await i.api('contacts.identities.link', {
      slug: SLUG,
      phone: FAKE_CALLER,
      channel: SLACK,
      external_id: riley.externalId,
    });
    expect(asked.status).toBe(202);
    await i.must(['approve', asked.body.data.pending_approval.id], personFor(SLACK));
    expect(await i.links()).toMatchObject([{ contactId: caller, aliasKind: 'slack' }]);
    expect(await i.links(OTHER_SLUG)).toEqual([]);

    // At the second receptionist the account is the caller, and the reply has the call's memory.
    expect(await i.write(riley, 'What did I say?', OTHER_SLUG)).toBe('You told me about the garden plan.');
    expect(i.contactOf(await i.liveOn(SLACK, OTHER_SLUG))).toBe(caller);
    await endAll(OTHER_SLUG);

    // With memory kept per receptionist, the link holds where it was made and nowhere else.
    const sys = await openSystemStore(i.h.home);
    try {
      await sys.setInstallSetting('callers.shared_memory', 'false', { surface: 'cli' });
    } finally {
      await sys.close();
    }
    expect(await i.write(riley, 'What did I say?', OTHER_SLUG)).toBe('I do not know.');
    expect(i.contactOf(await i.liveOn(SLACK, OTHER_SLUG))).not.toBe(caller);
    await endAll(OTHER_SLUG);
    expect(await i.write(riley, 'What did I say?')).toBe('You told me about the garden plan.');
    expect(i.contactOf(await i.liveOn(SLACK))).toBe(caller);
  });
});
