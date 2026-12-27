// Opens one receptionist's contact book (`contacts_sink`, D81) outside a conversation, for the
// `contacts.sink.*` and `contacts.outbox.*` operations: which sink it uses, the contacts outbox that
// holds every proposal for the operator (PANT-2881, D41), and one contact the operator offers by hand,
// which goes into the outbox like any other. With no sink chosen the receptionist uses the built-in
// `contacts_sink.none`, which keeps nothing, and nothing is held for it. A sink that is chosen but
// cannot be built is a refusal that names why; it never falls back to `none`, so the operator is not
// told a contact was handled when it was not.
import { createHash } from 'node:crypto';
import type { AdapterDescriptor } from '@cardea/conversation';
import { createNoneSink } from '../adapters/contacts-sink/none.js';
import { MEMORY_BUILTIN_ID, memoryBuiltin } from '../adapters/memory/builtin/index.js';
import { fileOnePager, heardOutKindFor } from '../contacts-outbox/heard-out.js';
import { sendRow } from '../contacts-outbox/send.js';
import {
  countByState,
  type EnqueueResult,
  enqueue,
  getRow,
  listRows,
  markDropped,
  OUTBOX_ID,
  type OutboxRow,
  type OutboxState,
  sendableIds,
} from '../contacts-outbox/store.js';
import {
  CONTACTS_SINK_CAPABILITY,
  CONTACTS_SINK_NONE_ID,
  type ContactProposal,
  type ContactsSink,
  contactProposalSchema,
  deriveInstallRef,
  idempotencyKey,
  type UntrustedContact,
} from '../contracts/contacts-sink.js';
import type { HeardKind } from '../contracts/index.js';
import { contactIdFor } from '../knowledge/contact-id.js';
import { normaliseValidPhone } from '../knowledge/contact-import/parse.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { HomePath, Slug } from '../store/slug.js';
import { installMemoryForScopeStorage, storeForScopeStorage } from '../store/storage.js';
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
  /** What their one-pager says about them (PANT-3325): their words, read by fixed rules. */
  networking?: UntrustedContact['networking'] | undefined;
  /** The three summary lines of their one-pager (PANT-3540); filed onto their heard-out record when there is one. */
  onePagerLines?: string | undefined;
}

/** What one `propose` did: held in the outbox, or kept nothing because no contact book is chosen. */
export type ProposeOutcome =
  { status: 'queued' | 'updated' | 'unchanged'; id: string } | { status: 'not_kept' } | { status: 'full' };

/** `all`, or the id of one outbox row. */
export type OutboxTarget = string;

export interface OutboxOutcome {
  id: string;
  result: 'sent' | 'already_sent' | 'failed' | 'refused' | 'dropped' | 'already_dropped' | 'missing';
  /** For `sent`: what the contact book did with it. */
  status?: 'created' | 'updated' | 'unchanged';
  /** A short code or a sentence Cardea wrote; never text from the contact book or the other party. */
  note?: string;
}

export interface ContactsSinkAccess {
  inUse(): SinkInUse;
  /** `contacts_sink.auto_send` of this receptionist: off unless an operator turned it on. */
  autoSend(): boolean;
  /**
   * Holds one contact in the outbox for the operator (it reaches the contact book only when sent).
   * The same person offered again is the same row: the details are replaced and it waits again.
   * With no contact book chosen nothing is held. A one-pager from a seller or would-be partner on file is
   * filed onto their record instead, chosen book or not (PANT-3540); `filedWith` says which kind.
   */
  propose(
    contact: ManualContact,
  ): Promise<{ proposal: ContactProposal; key: string; result: ProposeOutcome; filedWith?: HeardKind }>;
  /** Whether this address belongs to a seller or would-be partner on file (PANT-3540). */
  heardOut(email: string): Promise<HeardKind | undefined>;
  outbox: {
    list(opts: { state?: OutboxState | undefined; limit?: number | undefined }): Promise<{
      rows: OutboxRow[];
      counts: Record<OutboxState, number>;
    }>;
    /** How many rows `send(target)` would offer now, for the person who approves it. */
    sendable(target: OutboxTarget): Promise<number>;
    /** Offers rows to the contact book. A failing contact book marks the row `failed`; it never throws for one. */
    send(target: OutboxTarget): Promise<OutboxOutcome[]>;
    drop(target: OutboxTarget): Promise<OutboxOutcome[]>;
  };
  close(): Promise<void>;
}

type ResolvedSink = { ok: true; adapterId: string; instance: unknown } | { ok: false; reason: string };

/** The sink one receptionist's settings choose, built; `chosen` is false for the built-in one that keeps nothing. */
export async function resolveSink(
  mechanism: Pick<AdapterMechanism, 'registry'>,
  resolver: { get(scope: Slug, capability: string): Promise<ResolvedSink> },
  slug: Slug,
  choice: { id: string } | null,
): Promise<{ sink: ContactsSink; inUse: SinkInUse }> {
  if (choice === null || choice.id === CONTACTS_SINK_NONE_ID) {
    return {
      sink: createNoneSink(),
      inUse: {
        adapter: CONTACTS_SINK_NONE_ID,
        title: mechanism.registry.get(CONTACTS_SINK_NONE_ID)?.title ?? CONTACTS_SINK_NONE_ID,
        chosen: false,
      },
    };
  }
  const resolved = await resolver.get(slug, CONTACTS_SINK_CAPABILITY);
  if (!resolved.ok || resolved.adapterId !== choice.id) {
    throw new ContactsSinkError(
      `The contact book ${choice.id} is not available: ${resolved.ok ? 'it changed while this ran' : resolved.reason}. Nothing was sent.`,
    );
  }
  return {
    sink: resolved.instance as ContactsSink,
    inUse: { adapter: choice.id, title: mechanism.registry.get(choice.id)?.title ?? choice.id, chosen: true },
  };
}

export async function openContactsSink(
  mechanism: Pick<AdapterMechanism, 'open' | 'registry'>,
  home: HomePath,
  slug: Slug,
  clock: { now(): string } = { now: () => new Date().toISOString() },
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
    if (store === undefined || storage === undefined)
      throw new ContactsSinkError(`The database of ${slug} could not be opened.`);
    const db = installMemoryForScopeStorage(storage);
    if (db === undefined) {
      throw new ContactsSinkError(`The contacts outbox of ${slug} could not be opened: the install memory is missing.`);
    }
    const receptionistId = (store as { receptionistId?: string }).receptionistId ?? slug;
    const document = (await readSettings(store)).document;
    const choice = document.adapters[CONTACTS_SINK_CAPABILITY] ?? null;
    const { sink, inUse } = await resolveSink(mechanism, runtime.resolver as never, slug, choice);
    const salt = await ensureContactSalt(store);
    const autoSend = document.contacts_sink?.auto_send === true;

    const rowOf = async (id: string): Promise<OutboxRow | undefined> =>
      OUTBOX_ID.test(id) ? getRow(db, receptionistId, id) : undefined;
    const missing = (id: string): OutboxOutcome => ({
      id,
      result: 'missing',
      note: `There is no proposal ${id} for ${slug}.`,
    });

    return {
      inUse: () => ({ ...inUse }),
      autoSend: () => autoSend,
      heardOut: (email) => heardOutKindFor(db, receptionistId, email),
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
        if (email !== undefined && contact.onePagerLines !== undefined) {
          const filed = await fileOnePager(db, {
            receptionistId,
            email,
            lines: contact.onePagerLines,
            networking: contact.networking,
            at: clock.now(),
          });
          if (filed !== undefined) {
            return {
              proposal: filed.proposal,
              key: idempotencyKey(filed.proposal.source, filed.proposal.cardeaContactId),
              result: { status: 'updated', id: filed.id },
              filedWith: filed.kind,
            };
          }
        }
        const proposal = contactProposalSchema.parse({
          source: {
            system: 'cardea',
            install: deriveInstallRef(salt),
            receptionist: slug,
            kind: 'manual',
            // One row per person for a typed contact: offering the same person again replaces the held details.
            ref: `manual-${createHash('sha256').update(contactId).digest('hex').slice(0, 16)}`,
            at: clock.now(),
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
            ...(contact.networking === undefined || Object.keys(contact.networking).length === 0
              ? {}
              : { networking: contact.networking }),
          },
          trusted: {},
        });
        const key = idempotencyKey(proposal.source, proposal.cardeaContactId);
        // With no contact book chosen nothing is held: there is nowhere for it to go (D81, D9).
        if (!inUse.chosen) return { proposal, key, result: { status: 'not_kept' } };
        const held: EnqueueResult = await enqueue(db, {
          receptionistId,
          proposal,
          at: clock.now(),
          revise: true,
        });
        return { proposal, key, result: held };
      },
      outbox: {
        async list({ state, limit }) {
          return {
            rows: await listRows(db, receptionistId, { state, limit }),
            counts: await countByState(db, receptionistId),
          };
        },
        async sendable(target) {
          if (target === 'all') return (await sendableIds(db, receptionistId)).length;
          const row = await rowOf(target).catch(() => undefined);
          return row !== undefined && (row.state === 'waiting' || row.state === 'failed') ? 1 : 0;
        },
        async send(target) {
          if (!inUse.chosen) {
            throw new ContactsSinkError(
              `No contact book is connected to ${slug}, so there is nowhere to send to. Choose one with cardea settings wizard ${slug} contacts_sink, or drop the proposals. Nothing was sent.`,
            );
          }
          const ids = target === 'all' ? await sendableIds(db, receptionistId) : [target];
          const out: OutboxOutcome[] = [];
          for (const id of ids) {
            let row: OutboxRow | undefined;
            try {
              row = await rowOf(id);
            } catch {
              out.push({ id, result: 'refused', note: 'This proposal is damaged and was not sent.' });
              continue;
            }
            if (row === undefined) {
              out.push(missing(id));
              continue;
            }
            const done = await sendRow(db, row, sink, inUse.adapter, clock.now);
            out.push(
              done.result === 'sent'
                ? { id, result: 'sent', status: done.status }
                : done.result === 'failed'
                  ? { id, result: 'failed', note: done.error }
                  : done.result === 'refused'
                    ? { id, result: 'refused', note: `This proposal was not sent: ${done.reason}.` }
                    : { id, result: 'already_sent' },
            );
          }
          return out;
        },
        async drop(target) {
          const ids =
            target === 'all'
              ? (await listRows(db, receptionistId, { limit: 500 }))
                  .filter((row) => row.state === 'waiting' || row.state === 'failed')
                  .map((row) => row.id)
              : [target];
          const out: OutboxOutcome[] = [];
          for (const id of ids) {
            if (await markDropped(db, receptionistId, id, clock.now())) {
              out.push({ id, result: 'dropped' });
              continue;
            }
            const row = await rowOf(id).catch(() => undefined);
            out.push(
              row === undefined
                ? missing(id)
                : row.state === 'dropped'
                  ? { id, result: 'already_dropped' }
                  : { id, result: 'refused', note: 'This proposal was already sent; it cannot be dropped.' },
            );
          }
          return out;
        },
      },
      close: () => runtime.close(),
    };
  } catch (error) {
    await runtime.close();
    throw error;
  }
}
