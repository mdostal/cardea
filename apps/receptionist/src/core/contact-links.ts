// The functions behind the `contacts.identities` operations (channels plan 4.4): link an account on a
// text channel to a phone number or an email address, undo a link, and list the links. The ids are
// derived exactly as the channels derive them; the address and the account id are used for that and
// then forgotten, so neither is in the file, in an audit row or in what comes back.
import type { Registry } from '@cardea/conversation';
import { channelIdentityOf } from '../channels/kind.js';
import type { HomePath } from '../home/resolve.js';
import { contactIdFor, UnknownChannelIdentityError } from '../knowledge/contact-id.js';
import {
  type ContactLink,
  type LinkRefusal,
  linkContact,
  listContactLinks,
  unlinkContact,
} from '../knowledge/contact-links.js';
import { CONTACT_LINK_ACTION, type ContactLinkAction, writeAudit } from '../log/audit.js';
import type { ChangeBy, ContactLinkRow, ContactLinksServices } from '../operations/types.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';

const REFUSED: Readonly<Record<LinkRefusal, string>> = {
  self_link: 'both sides are the same contact; nothing changed.',
  has_links: 'other accounts are linked to that account, so it cannot be linked to another contact; nothing changed.',
  already_linked:
    'that account is already linked to another contact; undo that link first with contacts identities unlink. Nothing changed.',
};

const toRow = (link: ContactLink): ContactLinkRow => ({
  account: link.aliasId,
  contact: link.contactId,
  kind: link.aliasKind,
  linked_by: link.linkedBy,
  linked_at: link.createdAt,
});

export function createContactLinksServices(deps: { registry: Registry }): ContactLinksServices {
  const opened = async <T>(home: HomePath, slug: Slug, fn: (store: ReceptionistStore) => Promise<T>): Promise<T> => {
    const { store, close } = await openReceptionistFile(home, slug);
    try {
      return await fn(store);
    } finally {
      await close();
    }
  };
  const identityOf = (adapterId: string) => channelIdentityOf(deps.registry.get(adapterId));

  const audited = (tx: Store, receptionistId: string, action: ContactLinkAction, link: ContactLink, by: ChangeBy) =>
    writeAudit(tx, {
      kind: CONTACT_LINK_ACTION,
      actor: by.actor,
      receptionistId,
      subjectId: link.aliasId,
      contactId: link.contactId,
      action,
      surface: by.via,
      via: by.via,
      ...(by.client === undefined ? {} : { client: by.client }),
      ...(by.tokenId === undefined ? {} : { tokenId: by.tokenId }),
    });

  return {
    list: (home, slug) =>
      opened(home, slug, async (store) => ({ ok: true, links: (await listContactLinks(store)).map(toRow) })),

    async link(home, { slug, phone, email, channel, externalId, approvalId }, by) {
      // A person at the terminal, or the approval one gave there; nothing else may make a link (D41).
      if (!(by.via === 'cli' && by.confirmedVia === 'prompt')) {
        return {
          ok: false,
          reason: 'linking two identities needs a person to confirm it in an interactive terminal; nothing changed.',
        };
      }
      return opened(home, slug, async (store) => {
        const salt = await ensureContactSalt(store);
        let aliasId: string;
        let contactId: string;
        try {
          aliasId = contactIdFor(salt, { adapterId: channel, identityOf }, externalId);
          contactId =
            phone !== undefined ? contactIdFor(salt, 'phone', phone) : contactIdFor(salt, 'email', email ?? '');
        } catch (error) {
          return {
            ok: false,
            reason:
              error instanceof UnknownChannelIdentityError
                ? 'that is not a text channel whose accounts can be linked by hand; run cardea adapters list. Nothing changed.'
                : 'that phone number, email address or account id is empty; nothing changed.',
          };
        }
        const aliasKind = identityOf(channel)?.kind ?? 'unknown';
        return store.transaction(async (tx) => {
          const result = await linkContact(tx, {
            aliasId,
            contactId,
            aliasKind,
            linkedBy: 'operator',
            ...(approvalId === undefined ? {} : { approvalId }),
            at: new Date().toISOString(),
          });
          if (!result.ok) return { ok: false, reason: REFUSED[result.reason] };
          if (result.created) await audited(tx, store.receptionistId, 'linked', result.link, by);
          return { ok: true, changed: result.created, link: toRow(result.link) };
        });
      });
    },

    unlink: (home, { slug, account }, by) =>
      opened(home, slug, (store) =>
        store.transaction(async (tx) => {
          const link = await unlinkContact(tx, account);
          if (link === undefined) {
            return { ok: false, reason: 'that account is not linked; run cardea contacts identities list.' };
          }
          await audited(tx, store.receptionistId, 'unlinked', link, by);
          return { ok: true, changed: true, link: toRow(link) };
        }),
      ),
  };
}
