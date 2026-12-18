import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../store/sqlite.js';
import { getThreadOwner, setThreadOwner } from '../threads/owners.js';

const wording = z.string().trim().min(1).max(4000);
export const packet = z.strictObject({
  channel: z.string().regex(/^channel\.gmail(?::[a-z0-9_]{1,32})?$/),
  people: z
    .array(z.email().max(254).toLowerCase())
    .min(1)
    .max(50)
    .refine((a) => new Set(a).size === a.length, 'duplicate recipient'),
  reason: z.string().trim().min(1).max(500),
  subject: z
    .string()
    .trim()
    .regex(/^[ -~]{1,180}$/),
  wording,
  context: z.string().max(4000),
  follow_up: z.strictObject({ after_hours: z.number().int().min(1).max(8760), wording }).optional(),
});
export type Packet = z.infer<typeof packet>;
export const kinds = [
  'dispatched',
  'connected',
  'voicemail',
  'replied',
  'booked',
  'opted_out',
  'flagged_scam',
  'handover_notes',
] as const;
type Kind = (typeof kinds)[number];
export async function enqueue(store: Store, input: Packet) {
  const id = randomUUID();
  await store.transaction(async (tx) => {
    await tx.run('INSERT INTO dispatches(id,channel,packet,created_at) VALUES(?,?,?,?)', [
      id,
      input.channel,
      JSON.stringify(input),
      new Date().toISOString(),
    ]);
    for (const address of input.people)
      await tx.run("INSERT INTO dispatch_people(id,dispatch_id,address,state) VALUES(?,?,?,'queued')", [
        randomUUID(),
        id,
        address,
      ]);
  });
  return id;
}

export interface Outcome {
  id: string;
  dispatch_id: string;
  channel: string;
  person: string;
  thread: string;
  kind: Kind;
  at: string;
}
const selectOutcome = `SELECT o.id,p.dispatch_id,d.channel,p.id AS person,p.thread,o.kind,o.at
 FROM dispatch_outcomes o JOIN dispatch_people p ON p.id=o.person JOIN dispatches d ON d.id=p.dispatch_id`;
export function outcomes(store: Store, since: string) {
  return store.all<Outcome>(selectOutcome + ' WHERE o.at>=? ORDER BY o.at,o.rowid', [since]);
}

interface Job {
  id: string;
  address: string;
  thread: string | null;
  packet: string;
  state: string;
  sent_at: string | null;
}
export function dispatchDesk(store: Store, channel: string) {
  async function record(person: string, kind: Kind, ref: string) {
    const id = randomUUID();
    const result = await store.run('INSERT OR IGNORE INTO dispatch_outcomes VALUES(?,?,?,?,?)', [
      id,
      person,
      kind,
      ref,
      new Date().toISOString(),
    ]);
    if (result.changes) return store.get<Outcome>(selectOutcome + ' WHERE o.id=?', [id]);
  }
  return {
    async jobs() {
      return store.all<Job>(
        `SELECT p.id,p.address,p.thread,d.packet,p.state,r.sent_at FROM dispatch_people p
 JOIN dispatches d ON d.id=p.dispatch_id LEFT JOIN held_replies r ON r.id=p.held
 WHERE d.channel=? AND d.cancelled=0 AND (p.state='queued' OR (p.state='waiting' AND r.state='sent')) ORDER BY p.rowid`,
        [channel],
      );
    },
    async claim(job: Job) {
      if (job.thread && (await getThreadOwner(store, channel, job.thread))?.owner !== 'cardea') return false;
      return (
        (
          await store.run(
            `UPDATE dispatch_people SET state='claimed' WHERE id=? AND state=? AND dispatch_id IN
 (SELECT id FROM dispatches WHERE channel=? AND cancelled=0)`,
            [job.id, job.state, channel],
          )
        ).changes === 1
      );
    },
    async failed(id: string) {
      await store.run("UPDATE dispatch_people SET state='failed' WHERE id=? AND state='claimed'", [id]);
    },
    async drafted(job: Job, thread: string, held: string, follow: boolean) {
      if (!job.thread) await setThreadOwner(store, { connection: channel, thread, owner: 'cardea', by: 'dispatch' });
      await store.run("UPDATE dispatch_people SET thread=?,held=?,state=? WHERE id=? AND state='claimed'", [
        thread,
        held,
        follow ? 'waiting' : 'drafted',
        job.id,
      ]);
      return record(job.id, 'dispatched', held);
    },
    async received(thread: string, address: string, ref: string, kind: Kind) {
      const job = await store.get<{ id: string }>(
        `SELECT p.id FROM dispatch_people p JOIN dispatches d ON d.id=p.dispatch_id
 WHERE d.channel=? AND p.thread=? AND p.address=? ORDER BY p.rowid DESC LIMIT 1`,
        [channel, thread, address],
      );
      if (!job) return;
      await store.run("UPDATE dispatch_people SET state='answered' WHERE id=?", [job.id]);
      return record(job.id, kind, ref);
    },
  };
}
export type DispatchDesk = ReturnType<typeof dispatchDesk>;
