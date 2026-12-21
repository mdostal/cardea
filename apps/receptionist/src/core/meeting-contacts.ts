import { randomUUID } from 'node:crypto';
import type { LlmAdapter } from '@cardea/conversation';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { runningService } from '../home/run-file.js';
import { createMeetingChatStore } from '../meetings/chat/store.js';
import { CHAT_IMPORT_MAX_MESSAGES } from '../meetings/chat/types.js';
import { type Evidence, extractContacts, type Field, type Message } from '../meetings/contact-extraction.js';
import { createMeetingStore } from '../meetings/store.js';
import { RefusedOperationError } from '../operations/registry.js';
import type { ChangeBy } from '../operations/types.js';
import { readSettings } from '../settings/service.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { HomePath, Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import type { AdapterMechanism } from './main.js';
import { dropMeetingPeople, type MeetingOutboxInput, offerMeetingPeople } from './meeting-outbox.js';
import { auditMeeting, withReceptionistFile } from './meetings-access.js';

interface Row {
  id: string;
  state: 'draft' | 'approved' | 'rejected';
  evidence: string;
  edited: number;
  person: string;
}
type Decision = { action: 'approve' | 'reject' } | { action: 'edit'; field: Field; value: string };

async function sources(db: Store, id: string): Promise<Message[]> {
  if (!(await createMeetingStore(db).get(id))) throw new RefusedOperationError('No such meeting.');
  const chat = await createMeetingChatStore(db).list(id, { limit: CHAT_IMPORT_MAX_MESSAGES + 1 });
  const turns = await db.all<Message>(
    "select 'transcript' as source, call_id || ':' || idx as id,speaker as author,text from call_turns join calls on calls.id=call_id where meeting_id=? and role='party' and speaker is not null order by started_at,call_id,idx limit ?",
    [id, CHAT_IMPORT_MAX_MESSAGES + 1],
  );
  if (chat.length + turns.length > CHAT_IMPORT_MAX_MESSAGES)
    throw new RefusedOperationError('Contact extraction takes at most 10000 messages and turns.');
  return [...chat.map(({ author, id, text }) => ({ source: 'chat' as const, author, id, text })), ...turns];
}

const decode = (row: Row) => JSON.parse(row.evidence) as Evidence[];
const personOf = (row: Row) => ({ person: row.person, fields: decode(row) });

/** What the outbox needs to offer, revise or drop people of this meeting (PANT-2884). */
function outboxInput(
  home: HomePath,
  store: ReceptionistStore,
  slug: Slug,
  meetingId: string,
  people: Row[],
  messages: Message[],
): MeetingOutboxInput {
  return {
    store,
    slug,
    meetingId,
    people: people.map(personOf),
    messages,
    operatorUrl: runningService(home)?.operatorUrl,
    now: new Date().toISOString(),
  };
}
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
          const done = await store.transaction(async (tx) => {
            if (JSON.stringify(messages) !== JSON.stringify(await sources(tx, id)))
              throw new RefusedOperationError('Meeting data changed. Extract again.');
            const previous = await tx.all<Row>('select * from meeting_contacts where meeting_id=?', [id]);
            const held = new Map<string, Row>();
            for (const row of previous) for (const key of keys(decode(row))) held.set(key, row);
            let added = 0;
            for (const values of result.contacts) {
              // A second import or a recovered model can fill gaps. Never revise a decision or operator edit.
              const existing = keys(values)
                .map((key) => held.get(key))
                .find((row) => row !== undefined);
              if (existing) {
                if (existing.state === 'draft' && !existing.edited) {
                  const prior = decode(existing);
                  const extra = values.filter((v) => !prior.some((p) => p.field === v.field));
                  if (extra.length)
                    await tx.run('update meeting_contacts set id=?,evidence=? where id=?', [
                      randomUUID(),
                      JSON.stringify([...prior, ...extra]),
                      existing.id,
                    ]);
                }
                continue;
              }
              await tx.run(
                "insert into meeting_contacts(id,meeting_id,state,evidence,person) values(?,?,'draft',?,?)",
                [randomUUID(), id, JSON.stringify(values), randomUUID()],
              );
              added++;
            }
            await auditMeeting(tx, store.receptionistId, 'contacts_extract', id, by);
            return { added, incomplete: result.incomplete };
          });
          // Everyone the review has not rejected waits in the contacts outbox for the operator.
          const people = await store.all<Row>(
            "select * from meeting_contacts where meeting_id=? and state!='rejected' order by rowid",
            [id],
          );
          await offerMeetingPeople(outboxInput(home, store, slug, id, people, messages));
          return done;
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
      return withReceptionistFile(home, slug, async (store) => {
        const done = await store.transaction(async (tx) => {
          const row = await tx.get<Row>('select * from meeting_contacts where meeting_id=? and id=?', [id, contact]);
          if (!row) throw new RefusedOperationError('No such meeting contact. List the contacts again.');
          const state: Row['state'] =
            decision.action === 'edit' ? 'draft' : decision.action === 'approve' ? 'approved' : 'rejected';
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
        });
        // The outbox follows the review: a rejected person no longer waits; an approved or edited one waits
        // with the details the review holds now, and one sent with those same details stays sent.
        const row = await store.get<Row>('select * from meeting_contacts where id=?', [done.id]);
        if (row !== undefined) {
          const messages = decision.action === 'reject' ? [] : await sources(store, id);
          const input = outboxInput(home, store, slug, id, [row], messages);
          if (decision.action === 'reject') await dropMeetingPeople(input);
          else await offerMeetingPeople(input, { revise: true });
        }
        return done;
      });
    },
  };
}
export type MeetingContactServices = ReturnType<typeof meetingContacts>;
