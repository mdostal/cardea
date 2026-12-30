// What a person sees of a waiting reply before they say yes to it (s46-approve, D180): what of ours is out to this
// person without an answer, what they wrote since, and what could not be read. The mark names exactly that; a yes that
// hands it back counts for that much and no more.
import { StoppedError } from '../contracts/outgoing.js';
import { createDateCheck } from '../outgoing/date-check.js';
import { installOf, withInstallFiles } from '../outgoing/files.js';
import { MAIL_FAILED, readMail } from '../outgoing/mailboxes.js';
import { basisOf, heldPerson, type NewerMessage, newerThan, seenMark } from '../outgoing/newer.js';
import { type OutMessage, saidBetween, together } from '../outgoing/out.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { StoredHeldReply } from './store.js';

export interface Shown {
  /** Ours without an answer, on any channel, newest first. */
  readonly out: readonly OutMessage[];
  /** What this person wrote after the reply was written, on any channel. */
  readonly newer: readonly NewerMessage[];
  /** What was not read, and what does not fit about the dates in the text, a sentence each. */
  readonly unread: readonly string[];
  /** The mark that says all of this was seen; absent while a record or a mailbox cannot be read. */
  readonly seen?: string;
}

export const NOTHING_SHOWN: Shown = { out: [], newer: [], unread: [] };

/** A mailbox searched this recently is not searched again to show a reply; sending always looks again. */
const FRESH_MS = 60_000;
const AWAY = (channelIds: readonly string[]) =>
  `Mail in ${channelIds.join(' and ')} was not searched just now, because this command has no connection to it. It is searched before anything is sent.`;

/** `serving`: this process holds the connections, so a mailbox without one cannot be read by anybody. */
export async function readShown(
  store: ReceptionistStore,
  reply: StoredHeldReply,
  { serving = false, now = Date.now() }: { serving?: boolean; now?: number } = {},
): Promise<Shown> {
  const salt = await ensureContactSalt(store);
  const own = store.receptionistId;
  try {
    return await withInstallFiles(store, async (files) => {
      const basis = await basisOf(store, salt, reply.id);
      if (basis?.held === undefined) return NOTHING_SHOWN;
      const person = await heldPerson(files, salt, basis.held);
      const { maybe } = person;
      const mail = await readMail(
        files,
        salt,
        {
          home: installOf(store).home,
          persons: [person],
          emails: basis.held.address === undefined ? [] : [basis.held.address],
          channelId: reply.channelId,
        },
        { maxAgeMs: FRESH_MS, now, patient: serving },
      );
      const emails = basis.held.address === undefined ? [] : [basis.held.address];
      const dates = await createDateCheck(reply.editedText ?? reply.draftText, {
        home: installOf(store).home,
        subject: basis.held.subject,
      }).look(files, [person], emails, now);
      const noCalendar = dates.some(({ kind }) => kind === 'failed');
      const failed = serving ? [...mail.failed, ...mail.away] : mail.failed;
      const line = {
        channelId: reply.channelId,
        thread: reply.threadId,
        ...(reply.inReplyTo === null ? {} : { answers: { ref: reply.inReplyTo } }),
      };
      const skip = new Set(together(salt, own, line, basis.partsLeft));
      const { outgoing } = installOf(store);
      // The mark names what is shown and nothing later: the sends are listed first, and a row written after the mark
      // has a higher number than it names.
      const sends = [
        ...(await saidBetween(files, outgoing, own, maybe, skip)).open.flatMap((one) => one.sendId ?? []),
        ...(await newerThan(files, own, maybe, basis)).flatMap((one) => one.name ?? []),
        ...mail.gaps.map((gap) => gap.name),
        ...dates.filter(({ kind }) => kind !== 'failed' && kind !== 'away').map(({ name }) => name),
      ];
      const seen = await seenMark(files, salt, basis.held, sends);
      const { open } = await saidBetween(files, outgoing, own, maybe, skip);
      return {
        out: open,
        newer: await newerThan(files, own, maybe, basis),
        unread: [
          ...(failed.length > 0 ? [MAIL_FAILED(failed, mail.why).replace(/^Not sent: /, '')] : []),
          ...(!serving && mail.away.length > 0 ? [AWAY(mail.away)] : []),
          ...mail.gaps.map((gap) => gap.text),
          ...dates.map(({ text }) => text),
        ],
        // While a mailbox cannot be read nothing leaves, so there is nothing to say yes to. With a date in the text the
        // same goes for a calendar.
        ...(failed.length > 0 || noCalendar ? {} : { seen }),
      };
    });
  } catch (error) {
    if (error instanceof StoppedError) return { ...NOTHING_SHOWN, unread: [error.message.replace(/^Not sent: /, '')] };
    throw error;
  }
}
