// What is kept of a held reply and for how long (s46-gate, PANT-4339): the person's own ids only while something may
// still be sent to them, and no words after "stop recording".
import { DM } from '../adapters/channel/dm-bridge.js';
import { LINKEDIN } from '../adapters/channel/linkedin-paste.js';
import { RECORDING_STATE_CHANGED } from '../log/audit.js';
import { threadKey } from '../outgoing/record.js';
import type { Store } from '../store/sqlite.js';

/** Somebody said "stop recording" in this conversation, or the operator pressed it, and it was not started again. */
async function recordingStopped(tx: Store, sessionId: string): Promise<boolean> {
  const last = await tx.get<{ now: string | null }>(
    'select to_value as now from audit_log where kind = ? and session_id = ? order by at desc, rowid desc limit 1',
    [RECORDING_STATE_CHANGED, sessionId],
  );
  return last?.now === 'stopped';
}

/** The same at the moment a finished reply left or was dropped: what was sent before the stop was on the record. */
const ENDED_OFF_RECORD = `(select a.to_value from audit_log a where a.kind = '${RECORDING_STATE_CHANGED}'
    and a.session_id = held_replies.session_id
    and a.at <= coalesce(held_replies.sent_at, held_replies.dropped_at, held_replies.updated_at)
  order by a.at desc, a.rowid desc limit 1) = 'stopped'`;

/** Whether the words of a sent reply may be written down: what the policy said of it, and nothing after a stop. */
export async function mayKeepWords(
  tx: Store,
  { id, sessionId }: { readonly id: string; readonly sessionId: string },
): Promise<boolean> {
  if (sessionId.startsWith('dispatch:')) return true;
  if (await recordingStopped(tx, sessionId)) return false;
  const said = await tx.get<{ keep: number | null }>('select keep_words as keep from held_replies where id = ?', [id]);
  if (said !== undefined && said.keep !== null) return Number(said.keep) === 1;
  // Held before this was asked, or by a channel that does not say: as its conversation is kept.
  const heard = await tx.get(
    "select 1 from message_record where session_id = ? and direction = 'heard' and words is not null limit 1",
    [sessionId],
  );
  return heard !== undefined;
}

/** Channels whose thread ids name nobody: mail threads, and pasted messages, which are kept under a digest already. */
const NAMES_NOBODY = `channel_id in ('${DM}', '${LINKEDIN}') or channel_id = 'channel.gmail' or channel_id like 'channel.gmail:%'
  or channel_id = 'channel.imap' or channel_id like 'channel.imap:%'`;

/**
 * What is left of a reply once it is sent or dropped (s46-gate). The platform's own id of a private chat can be the
 * person's account, so it stays only while something may still be sent to it; after "stop recording" the words go too.
 * A reply whose end is unknown keeps both until the operator says what became of it.
 */
export async function tidyReply(tx: Store, salt: string, id: string): Promise<void> {
  const reply = await tx.get<{ channel: string; thread: string; answers: string | null; raw: number; off: number }>(
    `select channel_id as channel, thread_id as thread, in_reply_to as answers,
            not (${NAMES_NOBODY}) as raw, coalesce(${ENDED_OFF_RECORD}, 0) as off
       from held_replies where id = ? and state in ('sent', 'dropped') and send_unknown = 0`,
    [id],
  );
  if (reply === undefined) return;
  await tx.run('update held_replies set kept_mail = null, mail_to = null, yes_seen = null where id = ?', [id]);
  if (Number(reply.raw) === 1) {
    const { answers } = reply;
    await tx.run('update held_replies set thread_id = ?, in_reply_to = ? where id = ?', [
      threadKey(salt, reply.channel, reply.thread),
      answers === null || answers.startsWith('dispatch:') ? answers : threadKey(salt, reply.channel, answers),
      id,
    ]);
  }
  if (Number(reply.off) === 1)
    await tx.run("update held_replies set draft_text = '', edited_text = null, sent_text = null where id = ?", [id]);
}

/** The same for every reply that ended before this was done at once, mail and direct messages too. */
export async function tidyFinished(store: Store, salt: string): Promise<void> {
  const rows = await store.all<{ id: string }>(
    `select id from held_replies where state in ('sent', 'dropped') and send_unknown = 0
        and ((thread_id <> '' and thread_id not glob 'th_*' and not (${NAMES_NOBODY}))
          or (draft_text || coalesce(edited_text, '') || coalesce(sent_text, '') <> '' and ${ENDED_OFF_RECORD}))`,
  );
  for (const { id } of rows) await store.transaction((tx) => tidyReply(tx, salt, id));
}

/** A reply drafted before its thread was quarantined is never sent. */
export async function dropForQuarantine(
  tx: Store,
  salt: string,
  channelId: string,
  threadId: string,
  at: string,
): Promise<void> {
  const waiting = await tx.all<{ id: string }>(
    "select id from held_replies where channel_id = ? and thread_id = ? and state = 'held'",
    [channelId, threadId],
  );
  for (const { id } of waiting) {
    await tx.run(
      "update held_replies set state = 'dropped', dropped_at = ?, drop_reason = 'quarantined', updated_at = ? where id = ?",
      [at, at, id],
    );
    await tidyReply(tx, salt, id);
  }
}
