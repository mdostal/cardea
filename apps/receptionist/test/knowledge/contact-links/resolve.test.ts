// C4.45: a link is one hop between two derived ids, kept in the file of the receptionist where it was made;
// PANT-2796: under D58 it holds at every receptionist of the install while memory is shared.
import { describe, expect, it } from 'vitest';
import { createPairingSide } from '../../../src/core/pairing-side.js';
import { linkContact, linkOf, listContactLinks, resolveContact } from '../../../src/knowledge/contact-links.js';
import { openReceptionistFile } from '../../../src/store/receptionist-store.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { settingsHome } from '../../settings/helpers.js';
import { slug } from '../../store/fixtures.js';

const id = (n: number) => `ct_${String(n).repeat(24)}`;
const [CHAT, PHONE, OTHER_CHAT, OTHER_PHONE, THIRD] = [id(1), id(2), id(3), id(4), id(5)] as const;

describe('C4.45 contact links', () => {
  it('one hop, no chains, per receptionist', async () => {
    const h = await settingsHome();
    await h.add('second');
    const { store, close } = await openReceptionistFile(h.home, slug('studio'));
    try {
      const link = (aliasId: string, contactId: string) =>
        store.transaction((tx) =>
          linkContact(tx, {
            aliasId,
            contactId,
            aliasKind: 'scripted',
            linkedBy: 'operator',
            at: '2026-01-01T00:00:00.000Z',
          }),
        );

      expect(await link(CHAT, PHONE)).toMatchObject({ ok: true, created: true });
      expect(await resolveContact(store, CHAT)).toBe(PHONE);
      expect(await resolveContact(store, PHONE)).toBe(PHONE);
      expect(await resolveContact(store, THIRD)).toBe(THIRD);

      // Aimed at an alias: stored against that alias's contact, so a lookup stays one read.
      expect(await link(OTHER_CHAT, CHAT)).toMatchObject({ ok: true, link: { contactId: PHONE } });
      expect((await linkOf(store, OTHER_CHAT))?.contactId).toBe(PHONE);

      // A contact others are linked to cannot become an alias, and nothing is linked to itself.
      expect(await link(PHONE, OTHER_PHONE)).toEqual({ ok: false, reason: 'has_links' });
      expect(await link(THIRD, THIRD)).toEqual({ ok: false, reason: 'self_link' });
      expect(await link(PHONE, CHAT)).toEqual({ ok: false, reason: 'self_link' });
      // A linked account is not moved to another contact by linking it again; the same link is no change.
      expect(await link(CHAT, OTHER_PHONE)).toEqual({ ok: false, reason: 'already_linked' });
      expect(await link(CHAT, PHONE)).toMatchObject({ ok: true, created: false });
      // Two derived ids and nothing else: a number or an account id is refused before it is written.
      await expect(link('+12025550147', PHONE)).rejects.toThrow(TypeError);
      await expect(link(THIRD, 'T0EXAMPLE:U0RILEY')).rejects.toThrow(TypeError);

      const links = await listContactLinks(store);
      expect(links.map((l) => [l.aliasId, l.contactId])).toEqual([
        [CHAT, PHONE],
        [OTHER_CHAT, PHONE],
      ]);
    } finally {
      await close();
    }

    const warned: string[] = [];
    const side = createPairingSide({
      home: h.home,
      clock: { now: () => Date.now() },
      enabled: async () => false,
      warn: (_slug, _error, message) => {
        warned.push(message);
      },
    });
    // D58: the contact is the install's, so while memory is shared a link made at one receptionist holds at all.
    expect(await side(slug('studio')).resolveContact(CHAT)).toBe(PHONE);
    expect(await side(slug('second')).resolveContact(CHAT)).toBe(PHONE);
    expect(await side(slug('second')).resolveContact(THIRD)).toBe(THIRD);

    // A receptionist's own links win, and an id others are linked to here is not moved by a link elsewhere.
    const second = await openReceptionistFile(h.home, slug('second'));
    try {
      await second.store.transaction((tx) =>
        linkContact(tx, {
          aliasId: OTHER_CHAT,
          contactId: CHAT,
          aliasKind: 'scripted',
          linkedBy: 'operator',
          at: '2026-01-01T00:00:00.000Z',
        }),
      );
    } finally {
      await second.close();
    }
    expect(await side(slug('second')).resolveContact(OTHER_CHAT)).toBe(CHAT);
    expect(await side(slug('second')).resolveContact(CHAT)).toBe(CHAT);
    expect(await side(slug('studio')).resolveContact(OTHER_CHAT)).toBe(PHONE);
    expect(warned).toEqual([]);

    // Two receptionists linking one id to different contacts: elsewhere it stays itself, with a warning.
    await h.add('third');
    expect(await side(slug('third')).resolveContact(OTHER_CHAT)).toBe(OTHER_CHAT);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/link one identity to different contacts/);

    // With memory kept per receptionist, a link holds where it was made only.
    const system = await openSystemStore(h.home);
    try {
      await system.setInstallSetting('callers.shared_memory', 'false', { surface: 'cli' });
    } finally {
      await system.close();
    }
    expect(await side(slug('studio')).resolveContact(CHAT)).toBe(PHONE);
    expect(await side(slug('third')).resolveContact(CHAT)).toBe(CHAT);
  });
});
