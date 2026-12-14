// C4.48: the links are listed by contact id, and an unlink lets the account's next session run under its
// own id. What was written during the link stays with the contact it was written for.
import { describe, expect, it } from 'vitest';
import { LAST_CALL_KEY } from '../../../src/calls/memory-writer.js';
import { CHAT } from '../../channels/harness.js';
import { ACCOUNT, PHONE, pairingRig } from '../../channels/pairing/rig.js';

const [LIST, UNLINK] = ['contacts.identities.list', 'contacts.identities.unlink'] as const;

describe('C4.48 contacts.identities.list and .unlink', () => {
  it('list and unlink', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    await r.pair(chat);
    const email = 'riley@example.com';
    const second = 'T0EXAMPLE:U0SECOND';
    const argv = ['contacts', 'identities', 'link', 'studio', '--email', email, '--channel', CHAT];
    expect((await r.h.run([...argv, '--external-id', second], r.h.person)).err).toBe('');

    // A conversation while they are linked leaves its note with the phone contact.
    await chat.write('Please say that the parcel arrived.');
    await chat.idle();
    const noteOf = (contactId: string) =>
      r.memory().get(LAST_CALL_KEY, { contact: { contactId, assurance: 'carrier_attested' } });
    const during = await noteOf(r.phoneId());
    expect(during).toMatchObject({ callId: expect.any(String) });
    expect(await noteOf(r.chatId())).toBeUndefined();

    const list = async () => {
      const cli = JSON.parse((await r.h.run(['contacts', 'identities', 'list', 'studio', '--json'])).out);
      const api = (await r.h.api(LIST, { slug: 'studio' })).json().data;
      const viaMcp = await r.h.mcp.callTool(LIST, { slug: 'studio' });
      const mcp = JSON.parse((viaMcp.content[0]?.text ?? '').replace(/^[^{]*/, '')).data;
      expect(api).toEqual(cli);
      expect(mcp).toEqual(cli);
      const text = JSON.stringify([cli, api, mcp]);
      for (const outside of [ACCOUNT, second, PHONE, email]) expect(text).not.toContain(outside);
      return cli.links as Record<string, string>[];
    };
    const links = await list();
    expect(links).toHaveLength(2);
    expect(links).toContainEqual({
      account: r.chatId(),
      contact: r.phoneId(),
      kind: 'scripted',
      linked_by: 'pairing',
      linked_at: expect.stringMatching(/^2026-/),
    });
    expect(links).toContainEqual(expect.objectContaining({ account: r.chatId(second), linked_by: 'operator' }));

    // Unlink: over the API with the description it asks for, over MCP the same, on the CLI with --yes.
    const input = { slug: 'studio', account: r.chatId() };
    const unconfirmed = await r.h.api(UNLINK, input);
    expect(unconfirmed.statusCode).toBeGreaterThanOrEqual(400);
    expect(await r.links()).toHaveLength(2);
    const confirm = String(unconfirmed.json().error.message).replace(/^Confirmation required: /, '');
    expect((await r.h.api(UNLINK, { ...input, confirm })).statusCode).toBe(200);
    expect((await list()).map((l) => l.account)).toEqual([r.chatId(second)]);

    await chat.write('Hello again.');
    expect(r.begun.at(-1)).toEqual({ on: 'chat', contactId: r.chatId(), assurance: 'carrier_attested' });
    expect(await noteOf(r.phoneId())).toEqual(during);

    const account = r.chatId(second);
    expect((await r.h.run(['contacts', 'identities', 'unlink', 'studio', account, '--yes'])).err).toBe('');
    expect(await list()).toEqual([]);
    const again = await r.h.mcp.callTool(UNLINK, {
      slug: 'studio',
      account,
      confirm: confirm.replace(r.chatId(), account),
    });
    expect(again.isError).toBe(true);
    expect(again.content[0]?.text).toContain('not linked');
  });
});
