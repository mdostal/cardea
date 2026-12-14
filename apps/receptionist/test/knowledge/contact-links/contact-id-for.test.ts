// C4.47: an operator names an account by the adapter and the platform's id of it; what comes out is the
// id that account's own sessions get, however the id was typed.
import { describe, expect, it } from 'vitest';
import { slackExternalId } from '../../../src/adapters/channel/chat-sdk/index.js';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { channelIdentityOf } from '../../../src/channels/kind.js';
import { deriveContactId } from '../../../src/contracts/contact.js';
import { contactIdFor, UnknownChannelIdentityError } from '../../../src/knowledge/contact-id.js';
import { CHAT_IDENTITY, pairingRig } from '../../channels/pairing/rig.js';

const SALT = 'salt-contact-id-for-0001';

describe('C4.47 contactIdFor', () => {
  const registered = (adapterId: string) => channelIdentityOf(ADAPTERS.find((a) => a.id === adapterId));
  const idOf = (adapterId: string, externalId: string, identityOf = registered) =>
    contactIdFor(SALT, { adapterId, identityOf }, externalId);

  it("operator commands derive the adapter's id", async () => {
    const test = () => CHAT_IDENTITY;
    expect(idOf('channel.test', ' t0example:u0riley ', test)).toBe(idOf('channel.test', 'T0EXAMPLE: U0RILEY', test));
    expect(idOf('channel.test', 'T0EXAMPLE:U0RILEY', test)).toBe(
      deriveContactId(SALT, 'scripted', 'T0EXAMPLE:U0RILEY'),
    );

    // Slack, as it is registered: the id its channel derives for a message.
    const heard = deriveContactId(SALT, 'slack', slackExternalId('T0EXAMPLE', 'U0RILEY'));
    expect(idOf('channel.slack', 'T0EXAMPLE:U0RILEY')).toBe(heard);
    expect(idOf('channel.slack', ' t0example:u0riley')).toBe(heard);

    // Unknown, or a channel whose parties are no accounts.
    for (const adapterId of ['channel.nobody', 'channel.phone-twilio', 'llm.openai']) {
      expect(() => idOf(adapterId, 'T0EXAMPLE:U0RILEY'), adapterId).toThrow(UnknownChannelIdentityError);
    }
    expect(() => idOf('channel.slack', '  ')).toThrow(TypeError);
  });

  it('a message and a command agree on the account', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    await chat.write('Hello.');
    const command = contactIdFor(
      r.salt,
      { adapterId: 'channel.test', identityOf: () => CHAT_IDENTITY },
      't0example:u0riley',
    );
    expect(r.begun).toEqual([{ on: 'chat', contactId: command, assurance: 'carrier_attested' }]);
  });
});
