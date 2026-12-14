// C4.46: over the API and MCP the link operation only asks a person. Until they approve it at the
// terminal a session of that account runs under its own id; afterwards the next one runs under the
// phone contact's, with the assurance its own channel gives it.
import { describe, expect, it } from 'vitest';
import { CHAT } from '../../channels/harness.js';
import { ACCOUNT, PHONE, pairingRig } from '../../channels/pairing/rig.js';

const OP = 'contacts.identities.link';

describe('C4.46 contacts.identities.link', () => {
  it('link waits for a person and never raises assurance', async () => {
    const r = await pairingRig({ on: false });
    const chat = await r.chat({ assurance: 'claimed' });
    const input = { slug: 'studio', phone: PHONE, channel: CHAT, external_id: ACCOUNT.toLowerCase() };

    const pending = await r.h.api(OP, input);
    expect(pending.statusCode).toBe(202);
    const { id } = (pending.json() as { data: { pending_approval: { id: string } } }).data.pending_approval;
    const viaMcp = await r.h.mcp.callTool(OP, input);
    expect(viaMcp.isError).toBeFalsy();
    expect(viaMcp.content[0]?.text).toContain(id);
    // Nor does a script make it.
    const argv = ['contacts', 'identities', 'link', 'studio', '--phone', PHONE, '--channel', CHAT];
    expect((await r.h.run([...argv, '--external-id', ACCOUNT, '--yes'])).code).toBe(1);

    expect(await r.links()).toEqual([]);
    expect(await r.audit()).toEqual([]);
    await chat.write('Hello.');
    expect(r.begun).toEqual([{ on: 'chat', contactId: r.chatId(), assurance: 'claimed' }]);
    await chat.idle();

    const approved = await r.h.run(['approve', id], r.h.person);
    expect(approved.err).toBe('');
    expect(await r.links()).toMatchObject([
      { aliasId: r.chatId(), contactId: r.phoneId(), linkedBy: 'operator', approvalId: id },
    ]);
    await chat.write('Hello again.');
    expect(r.begun.at(-1)).toEqual({ on: 'chat', contactId: r.phoneId(), assurance: 'claimed' });
  });

  it('refuses what it cannot link, and changes nothing', async () => {
    const r = await pairingRig({ on: false });
    const link = (...more: string[]) => r.h.run(['contacts', 'identities', 'link', 'studio', ...more], r.h.person);
    const account = ['--channel', CHAT, '--external-id', ACCOUNT];

    for (const [argv, reason] of [
      [['--channel', 'channel.phone-twilio', '--external-id', ACCOUNT, '--phone', PHONE], 'not a text channel'],
      [account, 'phone number or an email address'],
      [[...account, '--phone', PHONE, '--email', 'riley@example.com'], 'not both'],
    ] as const) {
      const refused = await link(...argv);
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(reason);
    }
    expect(await r.links()).toEqual([]);

    expect((await link(...account, '--phone', PHONE)).err).toBe('');
    const moved = await link(...account, '--phone', '+12025550163');
    expect(moved.code).toBe(1);
    expect(moved.err).toContain('already linked to another contact');
    expect(await r.links()).toMatchObject([{ contactId: r.phoneId() }]);
  });
});
