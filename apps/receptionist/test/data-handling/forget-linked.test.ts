// Channels plan 4.4: a chat account that is linked to a person is that person. Erasing them erases what
// the account wrote before and during the link, the link and the audit rows that name either side.
import { describe, expect, it } from 'vitest';
import { linkContact } from '../../src/knowledge/contact-links.js';
import { CONTACT_LINK_ACTION, writeAudit } from '../../src/log/audit.js';
import { call, OTHER_PHONE, PHONE, rig, rows } from './support.js';

const THIRD_PHONE = '+15555550188';

describe('contacts.forget and linked accounts', () => {
  it('a linked account is erased with the person, and an unlinked one is not', async () => {
    const r = await rig();
    // The helper writes a conversation under a derived id; here that id stands for the chat account's.
    const account = r.contactId(OTHER_PHONE);
    const target = r.contactId(PHONE);
    await call(r, 1, PHONE, { message: true });
    await call(r, 2, OTHER_PHONE, { message: true });
    const theirs = await call(r, 3, THIRD_PHONE, { message: true });
    const other = { aliasId: `ct_${'a'.repeat(24)}`, contactId: r.contactId(THIRD_PHONE) };
    for (const { aliasId, contactId } of [{ aliasId: account, contactId: target }, other]) {
      await r.store.transaction(async (tx) => {
        const at = '2026-01-01T00:00:00.000Z';
        await linkContact(tx, { aliasId, contactId, aliasKind: 'slack', linkedBy: 'operator', at });
        await writeAudit(tx, {
          kind: CONTACT_LINK_ACTION,
          actor: 'operator',
          receptionistId: r.store.receptionistId,
          subjectId: aliasId,
          contactId,
          action: 'linked',
        });
      });
    }

    const erased = await r.cli(['contacts', 'forget', 'studio', '--phone', PHONE, '--json']);
    expect(erased.err).toBe('');
    expect(JSON.parse(erased.out)).toMatchObject({ found: true, erased: { calls: 2, messages: 2 } });

    expect(await r.store.all('select id from calls')).toEqual([{ id: theirs }]);
    expect(await rows(r, 'messages')).toBe(1);
    expect(await r.store.all('select alias_contact_id as a, contact_id as c from contact_links')).toEqual([
      { a: other.aliasId, c: other.contactId },
    ]);
    const audit = JSON.stringify(await r.store.all('select * from audit_log'));
    expect(audit).not.toContain(account);
    expect(audit).not.toContain(target);
    expect(audit).toContain(other.aliasId);
    for (const id of [account, target]) {
      const contact = { contactId: id, assurance: 'carrier_attested' as const };
      for (const n of [1, 2]) expect(await r.memory.get(`call/call-${n}`, { contact })).toBeUndefined();
      expect(await r.store.all('select 1 from adapter_kv where instr(key, ?) > 0', [id])).toEqual([]);
    }
  });
});
