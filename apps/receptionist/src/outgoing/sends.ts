// The install's list of sends in flight (s46-gate, D180): who is being written to right now, by any receptionist. It
// lives in the registry, so two receptionists see each other, and holds no words.
import type { Store } from '../store/sqlite.js';
import type { Purpose } from './record.js';

/** How long a claim holds before the service is called, and how long a call may take before its end is unknown. */
export const CLAIM_MS = 60_000;
export const HANDED_MS = 5 * 60_000;
/** Sent ones are kept this long; the record of each receptionist holds them for good. */
const KEPT_MS = 30 * 24 * 60 * 60_000;

export interface OutgoingSend {
  readonly sendId: string;
  readonly receptionistId: string;
  readonly channelId: string;
  readonly purpose: Purpose;
  /** The reference of the row in the receptionist's own record: the held reply, or the send itself. */
  readonly messageRef: string;
  readonly state: 'claimed' | 'handed' | 'sent' | 'unknown';
  readonly at: string;
}

const COLUMNS = `s.send_id as sendId, s.receptionist_id as receptionistId, s.channel_id as channelId, s.purpose,
  s.message_ref as messageRef, s.state, s.at`;
const iso = (ms: number) => new Date(ms).toISOString();

export interface OutgoingSends {
  /**
   * Takes these people for one send. `busy`: somebody is being written to; `done`: this very send left already.
   * `alone` false skips the first of the two (the operator's own line, which never waits).
   */
  claim(
    send: Omit<OutgoingSend, 'state' | 'at'> & { people: readonly string[]; maybe: readonly string[]; alone: boolean },
    now: number,
  ): Promise<'mine' | 'busy' | 'done'>;
  /** Notes that the service is called now; false when the claim ran out. */
  hand(sendId: string, now: number): Promise<boolean>;
  settle(sendId: string, state: 'sent' | 'unknown', now: number): Promise<void>;
  /** Nothing left: the people are free and the send may be tried again. */
  release(sendId: string): Promise<void>;
  /** Puts one on the list that was handed over before there was a list, with an end nobody knows. */
  adopt(send: Omit<OutgoingSend, 'state'> & { people: readonly string[] }): Promise<void>;
  /** What left, or may have, to any of these people. */
  leftTo(people: readonly string[]): Promise<OutgoingSend[]>;
  get(sendId: string): Promise<OutgoingSend | undefined>;
  /** The send of one message of a receptionist's own record, if the service was called for it. */
  ofMessage(receptionistId: string, messageRef: string): Promise<OutgoingSend | undefined>;
  /** The ids it went to. */
  peopleOf(sendId: string): Promise<string[]>;
  /** The sends of a receptionist that nobody can say the end of. */
  unknown(receptionistId: string, now: number): Promise<OutgoingSend[]>;
  /** At a start: what was only claimed is free, what was handed over has an unknown end. Old sent ones go. */
  recover(now: number): Promise<void>;
  /** Forgets these addresses; a send to others too stays for them. */
  forget(people: readonly string[]): Promise<void>;
}

export function outgoingSends(db: Store): OutgoingSends {
  const to =
    'exists (select 1 from outgoing_send_people p where p.send_id = s.send_id and p.contact_id in (select value from json_each(?)))';
  return {
    claim: ({ people, maybe, alone, ...send }, now) =>
      db.transaction(async (tx) => {
        const same = await tx.get<{ state: string; until: string }>(
          'select state, until from outgoing_sends where send_id = ?',
          [send.sendId],
        );
        if (same !== undefined && !(same.state === 'claimed' && same.until <= iso(now)))
          return same.state === 'claimed' ? 'busy' : 'done';
        await tx.run("delete from outgoing_sends where state = 'claimed' and until <= ?", [iso(now)]);
        const busy =
          alone &&
          (await tx.get(
            `select 1 from outgoing_sends s where s.state in ('claimed', 'handed') and s.until > ? and ${to} limit 1`,
            [iso(now), JSON.stringify(maybe)],
          ));
        if (busy) return 'busy';
        await tx.run(
          `insert into outgoing_sends (send_id, receptionist_id, channel_id, purpose, message_ref, state, at, until)
             values (?, ?, ?, ?, ?, 'claimed', ?, ?)`,
          [
            send.sendId,
            send.receptionistId,
            send.channelId,
            send.purpose,
            send.messageRef,
            iso(now),
            iso(now + CLAIM_MS),
          ],
        );
        for (const id of new Set(people))
          await tx.run('insert into outgoing_send_people (send_id, contact_id) values (?, ?)', [send.sendId, id]);
        return 'mine';
      }),
    async hand(sendId, now) {
      const { changes } = await db.run(
        "update outgoing_sends set state = 'handed', at = ?, until = ? where send_id = ? and state = 'claimed' and until > ?",
        [iso(now), iso(now + HANDED_MS), sendId, iso(now)],
      );
      return changes > 0;
    },
    async settle(sendId, state, now) {
      await db.run('update outgoing_sends set state = ?, until = ? where send_id = ?', [state, iso(now), sendId]);
    },
    async release(sendId) {
      await db.run('delete from outgoing_sends where send_id = ?', [sendId]);
    },
    adopt: ({ people, ...send }) =>
      db.transaction(async (tx) => {
        await tx.run(
          `insert into outgoing_sends (send_id, receptionist_id, channel_id, purpose, message_ref, state, at, until)
             values (?, ?, ?, ?, ?, 'unknown', ?, ?)`,
          [send.sendId, send.receptionistId, send.channelId, send.purpose, send.messageRef, send.at, send.at],
        );
        for (const id of new Set(people))
          await tx.run('insert into outgoing_send_people (send_id, contact_id) values (?, ?)', [send.sendId, id]);
      }),
    leftTo: (people) =>
      db.all<OutgoingSend>(
        `select ${COLUMNS} from outgoing_sends s where s.state <> 'claimed' and ${to} order by s.at`,
        [JSON.stringify(people)],
      ),
    get: (sendId) => db.get<OutgoingSend>(`select ${COLUMNS} from outgoing_sends s where s.send_id = ?`, [sendId]),
    ofMessage: (receptionistId, messageRef) =>
      db.get<OutgoingSend>(
        `select ${COLUMNS} from outgoing_sends s where s.receptionist_id = ? and s.message_ref = ? and s.state <> 'claimed'
           order by s.at desc limit 1`,
        [receptionistId, messageRef],
      ),
    peopleOf: async (sendId) =>
      (
        await db.all<{ id: string }>(
          'select contact_id as id from outgoing_send_people where send_id = ? order by contact_id',
          [sendId],
        )
      ).map((row) => row.id),
    unknown: (receptionistId, now) =>
      db.all<OutgoingSend>(
        `select ${COLUMNS} from outgoing_sends s where s.receptionist_id = ?
           and (s.state = 'unknown' or (s.state = 'handed' and s.until <= ?)) order by s.at desc`,
        [receptionistId, iso(now)],
      ),
    recover: (now) =>
      db.transaction(async (tx) => {
        await tx.run("delete from outgoing_sends where state = 'claimed'");
        await tx.run("update outgoing_sends set state = 'unknown' where state = 'handed'");
        await tx.run("delete from outgoing_sends where state = 'sent' and at < ?", [iso(now - KEPT_MS)]);
      }),
    forget: (people) =>
      db.transaction(async (tx) => {
        const theirs = JSON.stringify(people);
        const sends = await tx.all<{ id: string }>(
          'select distinct send_id as id from outgoing_send_people where contact_id in (select value from json_each(?))',
          [theirs],
        );
        await tx.run('delete from outgoing_send_people where contact_id in (select value from json_each(?))', [theirs]);
        // A mail to several still protects the others. The send goes with the last person it names.
        await tx.run(
          `delete from outgoing_sends where send_id in (select value from json_each(?))
             and not exists (select 1 from outgoing_send_people p where p.send_id = outgoing_sends.send_id)`,
          [JSON.stringify(sends.map((send) => send.id))],
        );
      }),
  };
}
