// What a finished call does about the person who called (PANT-2881, D81, D41): offers them to the
// receptionist's contact book by putting a proposal in the contacts outbox, where it waits for the
// operator. With `contacts_sink.auto_send` on, the proposal is sent at once instead. It runs after the
// call is written and after the caller has hung up, off the audio path: a failure here is reported and
// swallowed, so a contact book that is down, or an outbox that cannot be written, never touches a
// call. With no contact book chosen nothing is held and nothing is offered anywhere (D9).

import { type FinishedCall, proposalFromCall } from '../contacts-outbox/call.js';
import { sendRow } from '../contacts-outbox/send.js';
import { enqueue, getRow } from '../contacts-outbox/store.js';
import { CONTACTS_SINK_CAPABILITY, CONTACTS_SINK_NONE_ID } from '../contracts/contacts-sink.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { resolveSink } from './contacts-sink.js';

export interface CallContactsDeps {
  store: ReceptionistStore;
  slug: Slug;
  registry: { get(id: string): { title: string } | undefined };
  resolver: Parameters<typeof resolveSink>[1];
  now(): string;
  /** Receives failures, never anything that was said. */
  warn(error: unknown, message: string): void;
}

/** Offers the person one finished call learned about. Never throws. */
export async function offerCallContact(deps: CallContactsDeps, call: FinishedCall): Promise<void> {
  try {
    const { store } = deps;
    const db = store.installMemory;
    if (db === undefined) return;
    const document = (await readSettings(store)).document;
    const choice = document.adapters[CONTACTS_SINK_CAPABILITY] ?? null;
    if (choice === null || choice.id === CONTACTS_SINK_NONE_ID) return;
    const at = deps.now();
    const proposal = proposalFromCall({
      call,
      salt: await ensureContactSalt(store),
      receptionist: deps.slug,
      at,
    });
    if (proposal === undefined) return;
    const held = await enqueue(db, { receptionistId: store.receptionistId, proposal, at });
    if (held.status === 'full') {
      deps.warn(new Error('contacts outbox full'), 'a contact proposal was not held: the outbox is full');
      return;
    }
    // Only a proposal made now is sent on its own; one already held (a retry, a dropped one) is left alone.
    if (held.status !== 'queued' || document.contacts_sink?.auto_send !== true) return;
    const row = await getRow(db, store.receptionistId, held.id);
    if (row === undefined) return;
    const { sink, inUse } = await resolveSink({ registry: deps.registry as never }, deps.resolver, deps.slug, choice);
    await sendRow(db, row, sink, inUse.adapter, deps.now, { warn: deps.warn });
  } catch (error) {
    deps.warn(error, 'a contact proposal could not be made after a call');
  }
}
