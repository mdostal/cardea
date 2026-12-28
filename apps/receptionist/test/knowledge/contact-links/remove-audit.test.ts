// C4.58: erasing one contact takes every row that names it, and what is kept about links, codes and
// pairings names contacts by their derived ids only.
import { describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES } from '../../../src/channels/text/lines.js';
import { CONTACT_ID_PATTERN, linkContact, removeForContact } from '../../../src/knowledge/contact-links.js';
import { CHAT } from '../../channels/harness.js';
import { ACCOUNT, otherThan, PHONE, pairingRig } from '../../channels/pairing/rig.js';

const id = (n: number) => `ct_${String(n).repeat(24)}`;

describe('C4.58 removal and audit', () => {
  it('removal and audit', async () => {
    const r = await pairingRig();
    const [target, aliasA, aliasB, aliasC, other] = [id(1), id(2), id(3), id(4), id(5)] as const;
    await r.change(async (tx) => {
      for (const [aliasId, contactId] of [
        [aliasA, target],
        [aliasB, target],
        [aliasC, other],
      ] as const) {
        const at = '2026-01-01T00:00:00.000Z';
        await linkContact(tx, { aliasId, contactId, aliasKind: 'scripted', linkedBy: 'operator', at });
        await tx.run(
          'insert into pairing_codes (code_hash, alias_contact_id, alias_kind, expires_at) values (?, ?, ?, ?)',
          [`hash-${aliasId}`, aliasId, 'scripted', 1],
        );
      }
      for (const contactId of [target, other]) {
        await tx.run('insert into pairing_attempts (contact_id, at) values (?, ?)', [contactId, 1]);
      }
    });
    const naming = async (contactId: string) =>
      r.read(async (db) =>
        [
          ...(await db.all('select * from contact_links')),
          ...(await db.all('select * from pairing_codes')),
          ...(await db.all('select * from pairing_attempts')),
        ].filter((row) => JSON.stringify(row).includes(contactId)),
      );

    // The target of two links: both links and its attempts; the codes are the accounts' own.
    expect(await r.change((tx) => removeForContact(tx, target))).toBe(3);
    expect(await naming(target)).toEqual([]);
    expect(await naming(aliasA)).toHaveLength(1);
    expect((await r.links()).map((l) => l.aliasId)).toEqual([aliasC]);
    // An alias: its link and its code; what is left of the contact it was linked to stays.
    expect(await r.change((tx) => removeForContact(tx, aliasC))).toBe(2);
    expect(await naming(aliasC)).toEqual([]);
    expect(await naming(other)).toHaveLength(1);
    expect(await naming(aliasB)).toHaveLength(1);

    // Every kind of action, then the rows it left.
    const chat = await r.chat();
    const codes: string[] = [];
    const code = await r.codeFor(chat);
    codes.push(code, otherThan(code));
    const call = await r.call();
    expect(await call.key(`*${otherThan(code)}`)).toBe(PAIRING_CALL_LINES.wrong);
    expect(await call.key(`*${code}`)).toBe(PAIRING_CALL_LINES.question);
    r.time.elapse(4_000);
    expect(await call.key('1')).toBe(PAIRING_CALL_LINES.linked);
    expect(await chat.write('unlink')).toEqual([PAIRING_TEXT_LINES.unlinked]);
    const identities = ['contacts', 'identities'];
    const link = ['link', 'studio', '--phone', PHONE, '--channel', CHAT, '--external-id', ACCOUNT];
    expect((await r.h.run([...identities, ...link], r.h.person)).err).toBe('');
    expect((await r.h.run([...identities, 'unlink', 'studio', r.chatId(), '--yes'])).err).toBe('');

    const rows = await r.audit();
    expect(rows.map((row) => [row.reason, row.actor, row.subject_id, row.contact_id])).toEqual([
      ['code_issued', 'system', r.chatId(), null],
      ['code_refused', 'system', r.phoneId(), null],
      ['linked', 'system', r.chatId(), r.phoneId()],
      ['unlinked', 'system', r.chatId(), r.phoneId()],
      ['linked', 'operator', r.chatId(), r.phoneId()],
      ['unlinked', 'operator', r.chatId(), r.phoneId()],
    ]);
    for (const row of rows) expect(row.subject_id).toMatch(CONTACT_ID_PATTERN);
    const text = JSON.stringify(rows);
    for (const secret of [ACCOUNT, PHONE, PHONE.slice(1), ...codes]) expect(text).not.toContain(secret);
  });
});
