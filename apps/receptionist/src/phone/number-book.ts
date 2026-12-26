// The install's phone numbers in the registry (PANT-3521): which receptionist each reaches and who answers it.
// One number reaches one receptionist. A receptionist's first number also stays in its own settings (outgoing
// calls and meetings read it there); the row here wins when the two differ, so a moved number never rings twice.
// Numbers here are the operator's own. Nothing here logs one.
import { allowedAssistants } from '../assistants/model.js';
import { AssistantsError, checkAllowedIn, readLineAssistant, readRole, withRegistry } from '../assistants/store.js';
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';

export const NUMBER_LABEL_MAX = 60;

export interface BookedNumber {
  e164: string;
  /** The receptionist it reaches, or reached before it was let go. */
  role: string;
  adapterId: string;
  numberId: string;
  label?: string;
  /** The assistant that answers it by default; absent, the receptionist's line or role decides. */
  assistant?: string;
  /** Others that take turns with it when the role picks by weight. */
  others: string[];
  state: 'in_use' | 'let_go';
  waitingStart: boolean;
  problem?: string;
}

interface Row {
  e164: string;
  slug: string;
  adapter_id: string;
  number_id: string;
  label: string | null;
  assistant: string | null;
  others_json: string;
  state: 'in_use' | 'let_go';
  waiting_start: number;
  problem: string | null;
}

const SELECT = `select n.*, r.slug from phone_numbers n join receptionists r on r.id = n.receptionist_id`;

const booked = (row: Row): BookedNumber => ({
  e164: row.e164,
  role: row.slug,
  adapterId: row.adapter_id,
  numberId: row.number_id,
  ...(row.label === null ? {} : { label: row.label }),
  ...(row.assistant === null ? {} : { assistant: row.assistant }),
  others: JSON.parse(row.others_json) as string[],
  state: row.state,
  waitingStart: row.waiting_start === 1,
  ...(row.problem === null ? {} : { problem: row.problem }),
});

/** Every number, oldest first; the ones let go are in it too. */
export function readBook(home: HomePath): Promise<BookedNumber[]> {
  return withRegistry(home, async (store) =>
    (await store.all<Row>(`${SELECT} order by n.created_at, n.e164`)).map(booked),
  );
}

const find = async (store: Store, e164: string): Promise<BookedNumber | undefined> => {
  const row = await store.get<Row>(`${SELECT} where n.e164 = ?`, [e164]);
  return row === undefined ? undefined : booked(row);
};

export function findNumber(home: HomePath, e164: string): Promise<BookedNumber | undefined> {
  return withRegistry(home, (store) => find(store, e164));
}

export interface NumberToBook {
  e164: string;
  role: string;
  adapterId: string;
  numberId: string;
}

/**
 * Gives a number to one receptionist, in one step. Its label stays; who answers it is forgotten when it comes from
 * another receptionist, whose assistants are not this one's. With `keep`, a number that is already here, in use or
 * let go, is left as it is.
 */
export function bookNumber(home: HomePath, input: NumberToBook, opts: { keep?: boolean } = {}): Promise<void> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const role = await tx.get<{ id: string }>("select id from receptionists where slug = ? and state != 'removing'", [
        input.role,
      ]);
      if (role === undefined) throw new Error(`${input.role} is not a receptionist of this install.`);
      const now = Date.now();
      await tx.run(
        `insert into phone_numbers (e164, receptionist_id, adapter_id, number_id, created_at, updated_at)
         values (?, ?, ?, ?, ?, ?) on conflict (e164) ${
           opts.keep === true
             ? 'do nothing'
             : `do update set
           assistant = case when receptionist_id = excluded.receptionist_id then assistant end,
           others_json = case when receptionist_id = excluded.receptionist_id then others_json else '[]' end,
           receptionist_id = excluded.receptionist_id, adapter_id = excluded.adapter_id,
           number_id = excluded.number_id, state = 'in_use', updated_at = excluded.updated_at`
         }`,
        [input.e164, role.id, input.adapterId, input.numberId, now, now],
      );
    }),
  );
}

/** Whether calls to it arrive now, only after the next start, or not, with why. */
export function markNumber(
  home: HomePath,
  e164: string,
  mark: { waitingStart: boolean; problem?: string },
): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run('update phone_numbers set waiting_start = ?, problem = ?, updated_at = ? where e164 = ?', [
      mark.waitingStart ? 1 : 0,
      mark.problem ?? null,
      Date.now(),
      e164,
    ]);
  });
}

export function letNumberGo(home: HomePath, e164: string): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run(
      `update phone_numbers set state = 'let_go', assistant = null, others_json = '[]', problem = null,
         waiting_start = 0, updated_at = ? where e164 = ?`,
      [Date.now(), e164],
    );
  });
}

export function labelNumber(home: HomePath, e164: string, label: string | null): Promise<void> {
  return withRegistry(home, async (store) => {
    await store.run('update phone_numbers set label = ?, updated_at = ? where e164 = ?', [label, Date.now(), e164]);
  });
}

/** Sets who answers one number: only assistants its receptionist allows. Null goes back to the receptionist's own way. */
export function setNumberAssistants(
  home: HomePath,
  number: { e164: string; role: string },
  who: { assistant: string; others: readonly string[] } | null,
): Promise<void> {
  return withRegistry(home, async (store) => {
    const others = [...new Set(who?.others ?? [])].filter((one) => one !== who?.assistant);
    const names = who === null ? [] : [who.assistant, ...others];
    await checkAllowedIn(
      home,
      store,
      names.map((assistant) => ({ role: number.role, assistant, what: 'the number' })),
    );
    const done = await store.run(
      `update phone_numbers set assistant = ?, others_json = ?, updated_at = ?
       where e164 = ? and state = 'in_use' and receptionist_id = (select id from receptionists where slug = ?)`,
      [who?.assistant ?? null, JSON.stringify(others), Date.now(), number.e164, number.role],
    );
    if (done.changes === 0) {
      throw new AssistantsError('unknown_role', `${number.role} does not answer that number; see cardea numbers list.`);
    }
  });
}

/** Who the called line asks for: one assistant, and those that take turns with it when the role picks by weight. */
export interface LineAssistants {
  assistant: string;
  others: readonly string[];
}

/** The assistants of the number that was called, else the one the receptionist's line names, else undefined. */
export async function lineAssistants(
  home: HomePath,
  role: string,
  line: string | undefined,
): Promise<LineAssistants | undefined> {
  const number = line === undefined ? undefined : await findNumber(home, line);
  if (number?.state === 'in_use' && number.role === role && number.assistant !== undefined) {
    return { assistant: number.assistant, others: number.others };
  }
  const assistant = await readLineAssistant(home, role);
  return assistant === undefined ? undefined : { assistant, others: [] };
}

/** The assistants a receptionist allows, its default first. */
export async function allowedFor(home: HomePath, role: string): Promise<string[]> {
  const found = await readRole(home, role);
  return found === undefined ? [] : allowedAssistants(found.pairing);
}

/**
 * Whose call it is, by the number that was called. `own`: this receptionist's. `gone`: it was let go. `unknown`:
 * not written here, so the channel's own settings decide. Otherwise the receptionist it reaches, with the route its
 * channel answers on; no route means it cannot take a call yet.
 */
export type CalledNumber = 'own' | 'gone' | 'unknown' | { slug: string; routeId?: string };

export function calledNumber(home: HomePath, role: string, channelId: string, e164: string): Promise<CalledNumber> {
  return withRegistry(home, async (store) => {
    const number = await find(store, e164);
    if (number === undefined) return 'unknown';
    if (number.state === 'let_go') return 'gone';
    if (number.role === role) return 'own';
    const route = await store.get<{ route_id: string }>(
      `select b.route_id from route_bindings b join receptionists r on r.id = b.receptionist_id
       where r.slug = ? and r.state = 'ready' and b.adapter_id = ?`,
      [number.role, channelId],
    );
    return { slug: number.role, ...(route === undefined ? {} : { routeId: route.route_id }) };
  });
}
