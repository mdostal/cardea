// The record of one connected channel (s46-record), as the text runner writes it.
import type { TextRecord } from '../channels/text/runner.js';
import { newOpaqueId } from '../log/audit.js';
import type { Store } from '../store/sqlite.js';
import { recordHeard, recordLeft, recordTie, recordWords } from './record.js';

const EMAIL_IN = /[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"'.!?]+/g;

/** The mail addresses in what somebody wrote or said. */
export const emailsIn = (text: string): string[] => [...new Set(text.match(EMAIL_IN) ?? [])].slice(0, 5);

export function channelRecord(db: Store, salt: string, channelId: string): TextRecord {
  return {
    async heard(line) {
      await recordHeard(db, salt, { ...line, channelId, threadId: line.thread.id });
    },
    async words(line) {
      await recordWords(db, salt, { channelId, threadId: line.thread.id, ref: line.ref }, line);
      for (const email of emailsIn(line.words ?? ''))
        await recordTie(db, salt, line.contactId, { email }, new Date().toISOString());
    },
    async left(line) {
      await recordLeft(db, salt, { ...line, channelId, threadId: line.thread.id, ref: newOpaqueId() });
    },
  };
}
