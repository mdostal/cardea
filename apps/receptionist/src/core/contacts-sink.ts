// Opens one receptionist's contact book (`contacts_sink`, D81) outside a conversation, for the
// `contacts.sink.*` operations: which sink it uses, and one contact the operator offers by hand. With
// no sink chosen the receptionist uses the built-in `contacts_sink.none`, which keeps nothing. A sink
// that is chosen but cannot be built is a refusal that names why; it never falls back to `none`, so
// the operator is not told a contact was handled when it was not.
import { createHash } from 'node:crypto';
import type { AdapterDescriptor } from '@cardea/conversation';
import { createNoneSink } from '../adapters/contacts-sink/none.js';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import {
  CONTACTS_SINK_CAPABILITY,
  CONTACTS_SINK_NONE_ID,
  type ContactProposal,
  type ContactsSink,
  contactProposalSchema,
  deriveInstallRef,
  idempotencyKey,
  type ProposeResult,
} from '../contracts/contacts-sink.js';
import { contactIdFor } from '../knowledge/contact-id.js';
import { normaliseValidPhone } from '../knowledge/contact-import/parse.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { HomePath, Slug } from '../store/slug.js';
import { storeForScopeStorage } from '../store/storage.js';
import type { AdapterMechanism } from './main.js';

/** The contact book of one receptionist could not be reached; the message names why and what to do. */
export class ContactsSinkError extends Error {
  override readonly name = 'ContactsSinkError';
}

/** The sink a receptionist uses, as `contacts.sink.show` reports it. */
export interface SinkInUse {
  adapter: string;
  title: string;
  /** False when none was chosen and the built-in `contacts_sink.none` stands in. */
  chosen: boolean;
}

/** A contact the operator typed in. Every text field is still stored as untrusted: it is often pasted from a mail or a call. */
export interface ManualContact {
  name: string;
  email?: string | undefined;
  phone?: string | undefined;
  linkedin?: string | undefined;
  org?: string | undefined;
  title?: string | undefined;
  where?: string | undefined;
  summary?: string | undefined;
}

export interface ContactsSinkAccess {
  inUse(): SinkInUse;
  /** Offers one contact to the sink now. Idempotent: the same person offered again is the same record. */
  propose(contact: ManualContact): Promise<{ proposal: ContactProposal; key: string; result: ProposeResult }>;
  close(): Promise<void>;
}

export async function openContactsSink(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
): Promise<ContactsSinkAccess> {
  const runtime = mechanism.open(home);
  try {
    if ((await runtime.access.receptionist(slug)) === undefined) {
      throw new ContactsSinkError(`There is no receptionist ${slug}. Run cardea receptionist list to see them.`);
    }
    const descriptor =
      (mechanism.registry.get(MEMORY_BUILTIN_ID) as AdapterDescriptor<'memory'> | undefined) ?? memoryBuiltin;
    const { storage } = await runtime.access.scopeFor(slug, descriptor);
    const store = storage === undefined ? undefined : storeForScopeStorage(storage);
    if (store === undefined) throw new ContactsSinkError(`The database of ${slug} could not be opened.`);
    const choice = (await readSettings(store)).document.adapters[CONTACTS_SINK_CAPABILITY] ?? null;
    let sink: ContactsSink;
    let inUse: SinkInUse;
    if (choice === null || choice.id === CONTACTS_SINK_NONE_ID) {
      sink = createNoneSink();
      inUse = {
        adapter: CONTACTS_SINK_NONE_ID,
        title: mechanism.registry.get(CONTACTS_SINK_NONE_ID)?.title ?? CONTACTS_SINK_NONE_ID,
        chosen: false,
      };
    } else {
      const resolved = await runtime.resolver.get(slug, CONTACTS_SINK_CAPABILITY);
      if (!resolved.ok || resolved.adapterId !== choice.id) {
        throw new ContactsSinkError(
          `The contact book ${choice.id} is not available: ${resolved.ok ? 'it changed while this ran' : resolved.reason}. Nothing was sent.`,
        );
      }
      sink = resolved.instance as ContactsSink;
      inUse = { adapter: choice.id, title: mechanism.registry.get(choice.id)?.title ?? choice.id, chosen: true };
    }
    const salt = await ensureContactSalt(store);
    return {
      inUse: () => ({ ...inUse }),
      async propose(contact) {
        const phone = contact.phone === undefined ? null : normaliseValidPhone(contact.phone);
        if (contact.phone !== undefined && phone === null) throw new ContactsSinkError('Invalid phone number.');
        const email = contact.email?.trim().toLowerCase();
        const contactId =
          email !== undefined
            ? contactIdFor(salt, 'email', email)
            : phone !== null
              ? contactIdFor(salt, 'phone', phone)
              : undefined;
        if (contactId === undefined) throw new ContactsSinkError('Name the person by --email or --phone.');
        const proposal = contactProposalSchema.parse({
          source: {
            system: 'cardea',
            install: deriveInstallRef(salt),
            receptionist: slug,
            kind: 'manual',
            // One record per person for a typed contact: offering the same person again updates it.
            ref: `manual-${createHash('sha256').update(contactId).digest('hex').slice(0, 16)}`,
            at: new Date().toISOString(),
          },
          cardeaContactId: contactId,
          untrusted: {
            name: contact.name,
            emails: email === undefined ? [] : [email],
            phones: phone === null ? [] : [phone],
            handles: contact.linkedin === undefined ? [] : [{ kind: 'linkedin', value: contact.linkedin }],
            ...(contact.org === undefined ? {} : { org: contact.org }),
            ...(contact.title === undefined ? {} : { title: contact.title }),
            ...(contact.where === undefined ? {} : { met: { where: contact.where } }),
            ...(contact.summary === undefined ? {} : { summary: contact.summary }),
          },
          trusted: {},
        });
        return {
          proposal,
          key: idempotencyKey(proposal.source, proposal.cardeaContactId),
          result: await sink.propose(proposal),
        };
      },
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
