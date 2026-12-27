// Setup interviews in the receptionist's own file (S16-09): one row per interview name, rewritten after
// every turn, so a call that drops loses nothing that was understood.
import type { Store } from '../store/sqlite.js';
import { type Checklist, emptyChecklist } from './checklist.js';
import { hasPlace, type TypedNote, takeTyped } from './typed.js';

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

/** The most typed notes kept in one interview. */
const TYPED_MAX = 200;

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
const checklistIn = (row: Row): Checklist => {
  const { typed: _typed, prepared: _prepared, ...held } = JSON.parse(row.checklist) as Stored;
  return { ...emptyChecklist(), ...held };
};
/**
 * The notes typed by hand are kept in the same column, beside the checklist and never part of it; `prepared` while
 * it holds only what was known before anybody talked.
 */
type Stored = Partial<Checklist> & { typed?: TypedNote[]; prepared?: true };
const onlyPrepared = (row: Row): boolean => (JSON.parse(row.checklist) as Stored).prepared === true;
const typedIn = (row: Row): TypedNote[] => (JSON.parse(row.checklist) as Stored).typed ?? [];
const written = (checklist: Checklist, typed: readonly TypedNote[], prepared = false): string =>
  JSON.stringify({ ...checklist, ...(typed.length === 0 ? {} : { typed }), ...(prepared ? { prepared } : {}) });

const interviewOf = (row: Row): Interview => ({
  name: row.name,
  state: row.state,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  sessions: onlyPrepared(row) ? 0 : row.sessions,
  checklist: checklistIn(row),
});

export interface IntakeStore {
  list(): Promise<Interview[]>;
  get(name: string): Promise<Interview | undefined>;
  /** Makes the interview ready with what is known already, unless it is there; it counts no call. */
  prepare(name: string, checklist: Checklist): Promise<void>;
  /** Types over one note, also while the talk goes on. False when there is no such interview or note. */
  type(name: string, note: Omit<TypedNote, 'n'>): Promise<boolean>;
  /** Everything typed into it, oldest first. */
  typed(name: string): Promise<TypedNote[]>;
  /** Starts the interview, or opens the one of that name again; `resumed` when somebody talked in it before. */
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
    async prepare(name, checklist) {
      if (!INTAKE_NAME.test(name)) throw new Error(INTAKE_NAME_RULE);
      await store.run(
        `insert into intake_interviews (name, state, created_at, updated_at, sessions, contact_ids, checklist)
         values (?, 'open', ?, ?, 1, '[]', ?) on conflict (name) do nothing`,
        [name, now(), now(), written(checklist, [], true)],
      );
    },
    type: (name, note) =>
      store.transaction(async (tx) => {
        const found = await tx.get<Row>('select * from intake_interviews where name = ?', [name]);
        if (found === undefined) return false;
        const checklist = checklistIn(found);
        if (!hasPlace(checklist, note)) return false;
        const typed = typedIn(found);
        typed.push({ ...note, n: (typed.at(-1)?.n ?? 0) + 1 });
        takeTyped(checklist, typed);
        await tx.run('update intake_interviews set updated_at = ?, checklist = ? where name = ?', [
          now(),
          // The talk under way may not have seen the older ones yet, so all of them stay.
          written(checklist, typed.slice(-TYPED_MAX), onlyPrepared(found)),
          name,
        ]);
        return true;
      }),
    async typed(name) {
      const found = await row(name);
      return found === undefined ? [] : typedIn(found);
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
      const checklist = checklistIn(found);
      const first = onlyPrepared(found);
      await store.run('update intake_interviews set sessions = ?, contact_ids = ?, checklist = ? where name = ?', [
        first ? 1 : found.sessions + 1,
        JSON.stringify([...contacts]),
        written(checklist, typedIn(found)),
        name,
      ]);
      return { checklist, resumed: !first && Object.keys(checklist.company).length > 0 };
    },
    async save(name, checklist, finished) {
      // Never put back what was deleted while the call went on.
      await store.transaction(async (tx) => {
        const found = await tx.get<Row>('select * from intake_interviews where name = ?', [name]);
        if (found === undefined) return;
        const typed = typedIn(found);
        const held = structuredClone(checklist);
        takeTyped(held, typed);
        await tx.run('update intake_interviews set state = ?, updated_at = ?, checklist = ? where name = ?', [
          finished ? 'finished' : 'open',
          now(),
          written(held, typed),
          name,
        ]);
      });
    },
    async remove(name) {
      return (await store.run('delete from intake_interviews where name = ?', [name])).changes > 0;
    },
  };
}
