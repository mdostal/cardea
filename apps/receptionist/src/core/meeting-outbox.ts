// What a meeting's contact review does about the contacts outbox (PANT-2884, D81, D41). Every person
// an extraction finds is offered to the receptionist's contact book as one proposal that waits in the
// outbox for the operator; a meeting never sends on its own, whatever `contacts_sink.auto_send` says,
// because everything it knows about a person came from chat or speech. Rejecting a person drops what
// waits for them; editing one revises it. With no contact book chosen nothing is held (D9).
//
// The outbox is in `install/memory.db`, the review in the receptionist's own file: these run after the
// review's own transaction, and a second extraction offers again whatever a failure left out.
import { type MeetingPerson, proposalsFromMeeting } from '../contacts-outbox/meeting.js';
import { enqueue, findByKey, markDropped } from '../contacts-outbox/store.js';
import { CONTACTS_SINK_CAPABILITY, CONTACTS_SINK_NONE_ID, idempotencyKey } from '../contracts/contacts-sink.js';
import type { Message } from '../meetings/contact-extraction.js';
import { createMeetingStore } from '../meetings/store.js';
import { RefusedOperationError } from '../operations/registry.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';

export interface MeetingOutboxInput {
  store: ReceptionistStore;
  slug: Slug;
  meetingId: string;
  people: readonly MeetingPerson[];
  /** The chat and the labelled turns of the meeting, for who introduced whom. */
  messages: readonly Message[];
  operatorUrl?: string | undefined;
  now: string;
}

async function proposals(input: MeetingOutboxInput) {
  const { store } = input;
  const db = store.installMemory;
  if (db === undefined || input.people.length === 0) return undefined;
  const choice = (await readSettings(store)).document.adapters[CONTACTS_SINK_CAPABILITY] ?? null;
  if (choice === null || choice.id === CONTACTS_SINK_NONE_ID) return undefined;
  const meeting = await createMeetingStore(store).get(input.meetingId);
  if (meeting === undefined) return undefined;
  const made = proposalsFromMeeting({
    meeting: { id: meeting.id, title: meeting.title ?? null, platform: meeting.platform, startsAt: meeting.startsAt },
    people: input.people,
    messages: input.messages,
    salt: await ensureContactSalt(store),
    receptionist: input.slug,
    operatorUrl: input.operatorUrl,
  });
  return { db, made };
}

/**
 * Holds one proposal per person. A person already held keeps a decision the operator made about them
 * (sent or dropped); one still waiting takes the details the review holds now. With `revise`, the
 * operator approving or editing the person in the review, changed details replace what is held and a
 * dropped person waits again, as a manual offer does; one sent with the same details stays sent.
 */
export async function offerMeetingPeople(input: MeetingOutboxInput, opts: { revise?: boolean } = {}): Promise<number> {
  const found = await proposals(input);
  if (found === undefined) return 0;
  const { db, made } = found;
  const receptionistId = input.store.receptionistId;
  let held = 0;
  for (const proposal of made) {
    let result = await enqueue(db, { receptionistId, proposal, at: input.now, revise: opts.revise === true });
    if (result.status === 'unchanged' && (result.state === 'waiting' || result.state === 'failed')) {
      result = await enqueue(db, { receptionistId, proposal, at: input.now, revise: true });
    }
    if (result.status === 'full') {
      throw new RefusedOperationError(
        `The contacts outbox of ${input.slug} is full, so ${made.length - held} people from this meeting were not held. Send or drop proposals with cardea contacts outbox, then extract again.`,
      );
    }
    held++;
  }
  return held;
}

/** Drops what waits in the outbox for these people; one already sent stays sent. */
export async function dropMeetingPeople(input: MeetingOutboxInput): Promise<number> {
  const found = await proposals(input);
  if (found === undefined) return 0;
  const { db, made } = found;
  let dropped = 0;
  for (const proposal of made) {
    const row = await findByKey(
      db,
      input.store.receptionistId,
      idempotencyKey(proposal.source, proposal.cardeaContactId),
    );
    if (row !== undefined && (await markDropped(db, input.store.receptionistId, row.id, input.now))) dropped++;
  }
  return dropped;
}
