// Setup interviews in the receptionist's own file (S16-09): one row per interview name, rewritten after
// every turn, so a call that drops loses nothing that was understood.
import type { Store } from '../store/sqlite.js';
import { type Checklist, emptyChecklist } from './checklist.js';

/** What an interview is called: it is typed on a command line and names nobody. */
export const INTAKE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const INTAKE_NAME_RULE =
  'An interview name is 1 to 40 lowercase letters, digits and dashes, such as first-interview.';

export interface Interview {
  name: string;
  state: 'open' | 'finished';
  createdAt: string;
  updatedAt: string;
  sessions: number;
  checklist: Checklist;
}

interface Row {
  name: string;
  state: 'open' | 'finished';
  created_at: string;
  updated_at: string;
  sessions: number;
  contact_ids: string;
  checklist: string;
}

/** One written by an earlier version lacks what was added since. */
const checklistIn = (row: Row): Checklist => ({
  ...emptyChecklist(),
  ...(JSON.parse(row.checklist) as Partial<Checklist>),
});

const interviewOf = (row: Row): Interview => ({
  name: row.name,
  state: row.state,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  sessions: row.sessions,
  checklist: checklistIn(row),
});

export interface IntakeStore {
  list(): Promise<Interview[]>;
  get(name: string): Promise<Interview | undefined>;
  /** Starts the interview, or opens the one of that name again; `resumed` when it was there. */
  begin(name: string, contactId: string): Promise<{ checklist: Checklist; resumed: boolean }>;
  save(name: string, checklist: Checklist, finished: boolean): Promise<void>;
  remove(name: string): Promise<boolean>;
}

export function createIntakeStore(store: Store, now: () => string = () => new Date().toISOString()): IntakeStore {
  const row = (name: string) => store.get<Row>('select * from intake_interviews where name = ?', [name]);
  return {
    async list() {
      return (await store.all<Row>('select * from intake_interviews order by updated_at desc, name')).map(interviewOf);
    },
    async get(name) {
      const found = await row(name);
      return found === undefined ? undefined : interviewOf(found);
    },
    async begin(name, contactId) {
      if (!INTAKE_NAME.test(name)) throw new Error(INTAKE_NAME_RULE);
      const found = await row(name);
      if (found === undefined) {
        const checklist = emptyChecklist();
        await store.run(
          `insert into intake_interviews (name, state, created_at, updated_at, sessions, contact_ids, checklist)
           values (?, 'open', ?, ?, 1, ?, ?)`,
          [name, now(), now(), JSON.stringify([contactId]), JSON.stringify(checklist)],
        );
        return { checklist, resumed: false };
      }
      const contacts = new Set([...(JSON.parse(found.contact_ids) as string[]), contactId]);
      await store.run('update intake_interviews set sessions = sessions + 1, contact_ids = ? where name = ?', [
        JSON.stringify([...contacts]),
        name,
      ]);
      const checklist = checklistIn(found);
      return { checklist, resumed: Object.keys(checklist.company).length > 0 };
    },
    async save(name, checklist, finished) {
      // Never put back what was deleted while the call went on.
      await store.run('update intake_interviews set state = ?, updated_at = ?, checklist = ? where name = ?', [
        finished ? 'finished' : 'open',
        now(),
        JSON.stringify(checklist),
        name,
      ]);
    },
    async remove(name) {
      return (await store.run('delete from intake_interviews where name = ?', [name])).changes > 0;
    },
  };
}
