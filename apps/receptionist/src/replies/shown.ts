// What a person sees of a waiting reply before they say yes to it (s46-approve, D180): what of ours is out to this
// person without an answer, what they wrote since, and what could not be read. The mark names exactly that; a yes that
// hands it back counts for that much and no more.
import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import { StoppedError } from '../contracts/outgoing.js';
import { installOf, withInstallFiles } from '../outgoing/files.js';
import { basisOf, type NewerMessage, newerThan, seenMark } from '../outgoing/newer.js';
import { type OutMessage, saidBetween, together } from '../outgoing/out.js';
import { type InstallFile, personOf } from '../outgoing/person.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { StoredHeldReply } from './store.js';

export interface Shown {
  /** Ours without an answer, on any channel, newest first. */
  readonly out: readonly OutMessage[];
  /** What this person wrote after the reply was written, on any channel. */
  readonly newer: readonly NewerMessage[];
  /** What was not read, a sentence each. */
  readonly unread: readonly string[];
  /** The mark that says all of this was seen; absent while a record cannot be read. */
  readonly seen?: string;
}

export const NOTHING_SHOWN: Shown = { out: [], newer: [], unread: [] };

const isMail = (channelId: string) => /^channel\.(gmail|imap)(:|$)/.test(channelId);
const OTHER_MAIL =
  'Other mail with this person was not read: only what Cardea itself heard and sent is known, not what you wrote by hand in another thread.';
const BY_HAND = 'LinkedIn and pasted messages cannot be read: only what was pasted here is known.';

/** What no record says, by the channels this person is on. */
async function gaps(files: readonly InstallFile[], people: string, channelId: string): Promise<string[]> {
  const on = new Set([channelId]);
  for (const { db } of files)
    for (const row of await db.all<{ channel: string }>(
      'select distinct channel_id as channel from message_record where contact_id in (select value from json_each(?))',
      [people],
    ))
      on.add(row.channel);
  return [...([...on].some(isMail) ? [OTHER_MAIL] : []), ...(on.has(LINKEDIN) || on.has(DM) ? [BY_HAND] : [])];
}

export async function readShown(store: ReceptionistStore, reply: StoredHeldReply): Promise<Shown> {
  const salt = await ensureContactSalt(store);
  const own = store.receptionistId;
  try {
    return await withInstallFiles(store, async (files) => {
      const basis = await basisOf(store, salt, reply.id);
      if (basis?.held === undefined) return NOTHING_SHOWN;
      const { maybe } = await personOf(files, salt, [reply.contactId]);
      const line = {
        channelId: reply.channelId,
        thread: reply.threadId,
        ...(reply.inReplyTo === null ? {} : { answers: { ref: reply.inReplyTo } }),
      };
      const skip = new Set(together(salt, own, line, basis.partsLeft));
      const { outgoing } = installOf(store);
      // The mark names what is shown and nothing later: the sends are listed first, and a row written after the mark
      // has a higher number than it names.
      const sends = (await saidBetween(files, outgoing, own, maybe, skip)).open.flatMap((one) => one.sendId ?? []);
      const seen = await seenMark(files, salt, basis.held, sends);
      const { open } = await saidBetween(files, outgoing, own, maybe, skip);
      return {
        out: open,
        newer: await newerThan(files, own, maybe, basis),
        unread: await gaps(files, JSON.stringify([...maybe]), reply.channelId),
        seen,
      };
    });
  } catch (error) {
    if (error instanceof StoppedError) return { ...NOTHING_SHOWN, unread: [error.message.replace(/^Not sent: /, '')] };
    throw error;
  }
}
