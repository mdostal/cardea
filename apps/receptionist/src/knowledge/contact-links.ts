// The links between a receptionist's channel identities and its contacts (channels plan 4.4, D32). A
// link says that the identity `alias` is the contact `contactId`: from then on its sessions read and
// write that contact's memory. It holds two derived ids and never a phone number or an account id.
//
// - One hop, no chains: a link is always made to a contact that is not itself an alias (a link aimed at
//   an alias goes to that alias's contact), and a contact other identities are linked to cannot become
//   an alias. So a lookup is one read and cannot loop.
// - A link never moves or copies what was written before it, and never changes an assurance.
// - The rows live in the receptionist's own file, where they are made, paired and audited. A link is a fact
//   about the install's contact (D58): with `callers.shared_memory` on, a link made at one receptionist
//   resolves the same person at every other one (`resolveAcross`); with it off, it means nothing elsewhere.
import type { Store } from '../store/sqlite.js';

/** The shape `deriveContactId` gives every contact id. */
export const CONTACT_ID_PATTERN = /^ct_[0-9a-f]{24}$/;

export type LinkedBy = 'operator' | 'pairing';

export interface ContactLink {
  /** The channel identity that was linked. */
  readonly aliasId: string;
  /** The contact it is. */
  readonly contactId: string;
  /** The kind of channel the identity is on, such as `slack`. */
  readonly aliasKind: string;
  readonly linkedBy: LinkedBy;
  readonly approvalId?: string;
  readonly createdAt: string;
}

export type LinkRefusal = 'self_link' | 'has_links' | 'already_linked';

export type LinkResult =
  | { readonly ok: true; readonly link: ContactLink; readonly created: boolean }
  | { readonly ok: false; readonly reason: LinkRefusal };

interface Row {
  alias_contact_id: string;
  contact_id: string;
  alias_kind: string;
  linked_by: LinkedBy;
  approval_id: string | null;
  created_at: string;
}

const toLink = (row: Row): ContactLink => ({
  aliasId: row.alias_contact_id,
  contactId: row.contact_id,
  aliasKind: row.alias_kind,
  linkedBy: row.linked_by,
  ...(row.approval_id === null ? {} : { approvalId: row.approval_id }),
  createdAt: row.created_at,
});

/** The link of one identity, when it has one. */
export async function linkOf(db: Store, aliasId: string): Promise<ContactLink | undefined> {
  const row = await db.get<Row>('select * from contact_links where alias_contact_id = ?', [aliasId]);
  return row === undefined ? undefined : toLink(row);
}

/** The contact `contactId` belongs to: the one it is linked to, or itself. */
export async function resolveContact(db: Store, contactId: string): Promise<string> {
  return (await linkOf(db, contactId))?.contactId ?? contactId;
}

/** Whether `contactId` is the contact other identities in this file are linked to. */
export async function hasAliases(db: Store, contactId: string): Promise<boolean> {
  return (await db.get('select 1 as found from contact_links where contact_id = ?', [contactId])) !== undefined;
}

/**
 * The contact `contactId` belongs to across the install (D58): its link in this receptionist's file
 * first; when it has none and is no contact of its own here, the one contact the other receptionists'
 * links agree on. When they name different contacts, it is nobody's: the session runs under its own id.
 * Still one hop: the contact found is not looked up again.
 */
export async function resolveAcross(
  own: Store,
  contactId: string,
  elsewhere: () => Promise<readonly (ContactLink | undefined)[]>,
): Promise<{ contactId: string; conflict?: true }> {
  const held = await linkOf(own, contactId);
  if (held !== undefined) return { contactId: held.contactId };
  if (await hasAliases(own, contactId)) return { contactId };
  const found = new Set((await elsewhere()).flatMap((link) => (link === undefined ? [] : [link.contactId])));
  if (found.size > 1) return { contactId, conflict: true };
  return { contactId: [...found][0] ?? contactId };
}

/**
 * Makes `aliasId` the contact `contactId`. Call it inside a transaction: it checks, then writes.
 * Making a link that is already there changes nothing.
 */
export async function linkContact(
  tx: Store,
  input: { aliasId: string; contactId: string; aliasKind: string; linkedBy: LinkedBy; approvalId?: string; at: string },
): Promise<LinkResult> {
  const { aliasId } = input;
  for (const id of [aliasId, input.contactId]) {
    if (!CONTACT_ID_PATTERN.test(id)) throw new TypeError('a link is made between two contact ids');
  }
  const contactId = await resolveContact(tx, input.contactId);
  if (contactId === aliasId) return { ok: false, reason: 'self_link' };
  const held = await linkOf(tx, aliasId);
  if (held !== undefined) {
    return held.contactId === contactId
      ? { ok: true, link: held, created: false }
      : { ok: false, reason: 'already_linked' };
  }
  if (await hasAliases(tx, aliasId)) return { ok: false, reason: 'has_links' };
  const link: ContactLink = {
    aliasId,
    contactId,
    aliasKind: input.aliasKind,
    linkedBy: input.linkedBy,
    ...(input.approvalId === undefined ? {} : { approvalId: input.approvalId }),
    createdAt: input.at,
  };
  await tx.run(
    'insert into contact_links (alias_contact_id, contact_id, alias_kind, linked_by, approval_id, created_at) values (?, ?, ?, ?, ?, ?)',
    [link.aliasId, link.contactId, link.aliasKind, link.linkedBy, link.approvalId ?? null, link.createdAt],
  );
  return { ok: true, link, created: true };
}

/** Removes the link of `aliasId` and returns it; undefined when there was none. */
export async function unlinkContact(tx: Store, aliasId: string): Promise<ContactLink | undefined> {
  const link = await linkOf(tx, aliasId);
  if (link !== undefined) await tx.run('delete from contact_links where alias_contact_id = ?', [aliasId]);
  return link;
}

/** Every link, oldest first. */
export async function listContactLinks(db: Store): Promise<ContactLink[]> {
  return (await db.all<Row>('select * from contact_links order by created_at, alias_contact_id')).map(toLink);
}

/** The identities linked to any of `contactIds`. */
export async function aliasesOf(db: Store, contactIds: Iterable<string>): Promise<string[]> {
  const rows = await db.all<{ id: string }>(
    'select alias_contact_id as id from contact_links where contact_id in (select value from json_each(?)) order by id',
    [JSON.stringify([...contactIds])],
  );
  return rows.map((row) => row.id);
}

/** Deletes every row that names `contactId`, as an alias or as a contact, with its codes and attempts. */
export async function removeForContact(tx: Store, contactId: string): Promise<number> {
  const links = await tx.run('delete from contact_links where alias_contact_id = ? or contact_id = ?', [
    contactId,
    contactId,
  ]);
  const codes = await tx.run('delete from pairing_codes where alias_contact_id = ?', [contactId]);
  const attempts = await tx.run('delete from pairing_attempts where contact_id = ?', [contactId]);
  return links.changes + codes.changes + attempts.changes;
}
