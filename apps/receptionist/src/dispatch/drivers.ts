// The drivers a dispatch uses (PANT-2939): one per channel, each preparing a message and never sending
// it. Email goes through a `MailComposer`, which only the running service has (it holds the mail
// connection); LinkedIn holds the draft in the receptionist's own file for the operator to send by
// hand, as `linkedin.paste` does. A call driver (PANT-2950) is one more entry of the same shape.
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import { createGate } from '../outgoing/gate.js';
import type { OutgoingGate } from '../outgoing/message.js';
import { holdReply } from '../replies/store.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import type { DispatchDriver, DispatchDrivers, DriverResult } from './service.js';

/** What a mail channel does for a dispatch: a draft in the mailbox, never a sent mail. */
export interface MailComposer {
  /** True when this process holds `connection` of receptionist `slug`. */
  has(slug: Slug, connection: string): boolean;
  /**
   * Prepares one mail as a draft the operator sees in the mailbox and in the waiting replies, and
   * returns its thread and the held reply. Throws, with nothing sent, when it cannot.
   */
  compose(
    slug: Slug,
    connection: string,
    message: {
      to: string;
      name: string | undefined;
      subject: string;
      text: string;
      sessionId: string;
      contactId: string;
      /** The thread of the first message, for a follow-up in it. */
      thread: string | undefined;
    },
  ): Promise<{ thread: string; replyId: string }>;
}

export function mailDriver(slug: Slug, composer: MailComposer | undefined): DispatchDriver {
  return {
    channel: 'email',
    ready: (connection) => composer?.has(slug, connection) === true,
    async prepare(work): Promise<DriverResult> {
      if (composer === undefined) return { ok: false, reason: 'unavailable' };
      const made = await composer.compose(work.slug, work.connection, {
        to: work.person.address,
        name: work.person.name,
        subject: work.kind === 'follow_up' ? `Re: ${work.subject}` : work.subject,
        text: work.text,
        sessionId: work.sessionId,
        contactId: work.person.contactId,
        thread: work.thread,
      });
      return { ok: true, thread: made.thread, replyId: made.replyId };
    },
  };
}

/** LinkedIn: the draft waits as a held reply; the operator copies it, sends it and runs `linkedin mark-sent`. */
export function linkedinDriver(store: Store, gate?: OutgoingGate): DispatchDriver {
  return {
    channel: 'linkedin',
    ready: () => true,
    async prepare(work): Promise<DriverResult> {
      // The thread of a LinkedIn person is their contact id, as `linkedin.paste` keeps it.
      const { itemId, sessionId, text, expireDays } = work;
      const { contactId } = work.person;
      // Sent by hand, so nothing stops it here: the draft says what of ours is still without an answer (s46-gate).
      const seen = await gate?.draft(
        { channelId: LINKEDIN, thread: contactId, text, to: { contactIds: [contactId] } },
        async () => {},
      );
      const held = await holdReply(store, {
        sessionId,
        channelId: LINKEDIN,
        threadId: contactId,
        inReplyTo: `dispatch:${itemId}`,
        contactId,
        draftText: text,
        expireDays,
        stopReason: seen?.note,
      });
      if (!held.ok) return { ok: false, reason: 'refused', detail: 'held_reply_refused' };
      return { ok: true, thread: work.person.contactId, replyId: held.reply.id };
    },
  };
}

/** The drivers of a process: LinkedIn always, and email when the process holds mail connections. */
export function dispatchDrivers(slug: Slug, store: Store, composer: MailComposer | undefined): DispatchDrivers {
  const gate = (store as Partial<ReceptionistStore>).install && createGate(store as ReceptionistStore);
  return { email: mailDriver(slug, composer), linkedin: linkedinDriver(store, gate) };
}
