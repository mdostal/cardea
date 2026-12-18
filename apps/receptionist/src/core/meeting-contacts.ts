import { randomUUID } from 'node:crypto';
import type { LlmAdapter } from '@cardea/conversation';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { createMeetingChatStore } from '../meetings/chat/store.js';
import { type Evidence, extractContacts, type Field, type Message } from '../meetings/contact-extraction.js';
import { createMeetingStore } from '../meetings/store.js';
import { RefusedOperationError } from '../operations/registry.js';
import type { ChangeBy } from '../operations/types.js';
import { readSettings } from '../settings/service.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import type { AdapterMechanism } from './main.js';
import { auditMeeting, withReceptionistFile } from './meetings-access.js';

interface Row {
  id: string;
  state: 'draft' | 'approved' | 'rejected';
  evidence: string;
  edited: number;
}
type Decision = { action: 'approve' | 'reject' } | { action: 'edit'; field: Field; value: string };

async function sources(db: Store, id: string): Promise<Message[]> {
  if (!(await createMeetingStore(db).get(id))) throw new RefusedOperationError('No such meeting.');
  const chat = await createMeetingChatStore(db).list(id, { limit: 5001 });
  const turns = await db.all<Message>(
    "select 'transcript' as source, call_id || ':' || idx as id,speaker as author,text from call_turns join calls on calls.id=call_id where meeting_id=? and role='party' and speaker is not null order by started_at,call_id,idx limit 5001",
    [id],
  );
  if (chat.length + turns.length > 5000)
    throw new RefusedOperationError('Contact extraction takes at most 5000 messages and turns.');
  return [...chat.map(({ author, id, text }) => ({ source: 'chat' as const, author, id, text })), ...turns];
}

const decode = (row: Row) => JSON.parse(row.evidence) as Evidence[];
function keys(values: Evidence[]) {
  return values
    .filter((v) => ['name', 'email', 'linkedin'].includes(v.field))
    .map((v) => `${v.field}:${v.value.toLowerCase()}`);
}

export function meetingContacts(mechanism: AdapterMechanism) {
  return {
    async extract(home: HomePath, slug: Slug, id: string, by: ChangeBy) {
      return withReceptionistFile(home, slug, async (store) => {
        const messages = await sources(store, id);
        const own = (await readSettings(store)).document.adapters.channel?.settings.numberE164;
        const country = typeof own === 'string' ? parsePhoneNumberFromString(own)?.country : undefined;
        const runtime = mechanism.open(home);
        try {
          const model = await runtime.resolver.get(slug, 'llm');
          const result = await extractContacts(
            messages,
            country,
            model.ok ? (model.instance as LlmAdapter) : undefined,
          );
          return await store.transaction(async (tx) => {
            if (JSON.stringify(messages) !== JSON.stringify(await sources(tx, id)))
              throw new RefusedOperationError('Meeting data changed. Extract again.');
            const previous = await tx.all<Row>('select * from meeting_contacts where meeting_id=?', [id]);
            const held = new Set(previous.flatMap((row) => keys(decode(row))));
            let added = 0;
            for (const values of result.contacts) {
              if (keys(values).some((key) => held.has(key))) continue;
              await tx.run("insert into meeting_contacts(id,meeting_id,state,evidence) values(?,?,'draft',?)", [
                randomUUID(),
                id,
                JSON.stringify(values),
              ]);
              added++;
            }
            await auditMeeting(tx, store.receptionistId, 'contacts_extract', id, by);
            return { added, incomplete: result.incomplete };
          });
        } finally {
          await runtime.close();
        }
      });
    },
    async list(home: HomePath, slug: Slug, id: string, offset: number) {
      return withReceptionistFile(home, slug, async (store) => {
        if (!(await createMeetingStore(store).get(id))) throw new RefusedOperationError('No such meeting.');
        const rows = await store.all<Row>(
          'select * from meeting_contacts where meeting_id=? order by rowid limit 51 offset ?',
          [id, offset],
        );
        return rows.map((row) => ({ id: row.id, state: row.state, fields: decode(row) }));
      });
    },
    async decide(home: HomePath, slug: Slug, id: string, contact: string, decision: Decision, by: ChangeBy) {
      return withReceptionistFile(home, slug, (store) =>
        store.transaction(async (tx) => {
          const row = await tx.get<Row>('select * from meeting_contacts where meeting_id=? and id=?', [id, contact]);
          if (!row) throw new RefusedOperationError('No such meeting contact. List the contacts again.');
          const state: Row['state'] = decision.action === 'edit' ? 'draft' : decision.action === 'approve' ? 'approved' : 'rejected';
          // Rotate the id on edit so that an old confirmation cannot approve changed data.
          let current = contact;
          if (decision.action === 'edit') {
            const values = decode(row).filter((v) => v.field !== decision.field);
            values.push({ field: decision.field, value: decision.value, source: 'operator', message: '' });
            current = randomUUID();
            await tx.run('update meeting_contacts set state=?,id=?,evidence=?,edited=1 where id=?', [
              state,
              current,
              JSON.stringify(values),
              contact,
            ]);
          } else {
            await tx.run('update meeting_contacts set state=? where id=?', [state, contact]);
          }
          await auditMeeting(tx, store.receptionistId, `contacts_${decision.action}`, id, by);
          return { id: current, state } as const;
        }),
      );
    },
  };
}
export type MeetingContactServices = ReturnType<typeof meetingContacts>;
