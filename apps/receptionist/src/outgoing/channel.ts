// The record of one connected channel (s46-record), as the text runner writes it.
import type { TextRecord } from '../channels/text/runner.js';
import type { Store } from '../store/sqlite.js';
import { emailsIn } from './emails.js';
import { recordHeard, recordTie, recordWords } from './record.js';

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
  };
}
