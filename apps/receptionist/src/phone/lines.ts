// Every phone number of the install (PANT-3521): the receptionist whose phone company account holds it, the one that
// answers it, and the public route it rings. Each number has a route of its own, so a move changes one row here and
// nothing at the phone company: the account keeps the signing keys, and the destination brings its own rules,
// knowledge, memory and assistants. A released number keeps its row with nobody behind it, so it stays closed across
// restarts and is not imported again from the account's settings.
import { allowedAssistants } from '../assistants/model.js';
import { assistantsIn, withRegistry } from '../assistants/store.js';
import type { PhoneEnds } from '../contracts/caller-number.js';
import type { ConversationHost } from '../contracts/index.js';
import type { HomePath } from '../home/resolve.js';
import { OperationError } from '../operations/registry.js';
import { createRouteBindings } from '../public/binding.js';
import { newRouteId } from '../public/route-id.js';
import { receptionistSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { openSystemStore } from '../store/system-store.js';

export const LINE_LABEL_MAX = 60;

export interface PhoneEntry {
  number: string;
  /** The line's own id (PANT-3747): random, and the same when the number moves or is taken again. */
  line_id: string;
  /** The receptionist whose phone company account holds the number. */
  account: Slug;
  /** Who answers it; null once it was let go. */
  target: Slug | null;
  carrier: string;
  channel: string;
  provider_id: string;
  route: string;
  label: string;
  assistant: string | null;
  /** The assistants that may answer it, as JSON; empty until one was chosen for this number. */
  allowed: string;
  /** 1 once the phone company was given this run's address. */
  bound: number;
  /** What kept the phone company from taking the address, in Cardea's words. */
  problem: string | null;
  last_call: number | null;
  /** 1 once the phone company was told to look up each caller's registered name (PANT-3641); it bills each call. */
  name_lookup: number;
  /** When Cardea found that lookup changed at the phone company, not here (ms, PANT-4168); null for a change made here. */
  name_lookup_changed_at: number | null;
  /** When the number was given to Cardea (ms); null for one from before PANT-3654. */
  connected_at: number | null;
  /** The end of the last check of the phone company's list for calls Cardea never saw (ms, PANT-3654). */
  missed_checked_at: number | null;
  /** The https address the phone company uses when Cardea cannot be reached (PANT-3654); null for none. */
  fallback_url: string | null;
}

const SELECT = `select l.*, a.slug account, t.slug target from phone_lines l
  join receptionists a on a.id = l.account_id left join receptionists t on t.id = l.target_id`;

/** The numbers somebody answers, by number. */
export function lines(home: HomePath): Promise<PhoneEntry[]> {
  return withRegistry(home, (store) =>
    store.all<PhoneEntry>(`${SELECT} where l.target_id is not null order by l.number`),
  );
}

export function byRoute(home: HomePath, route: string): Promise<PhoneEntry | undefined> {
  return withRegistry(home, (store) => store.get<PhoneEntry>(`${SELECT} where l.route = ?`, [route]));
}

/** One number, also when it was let go. */
export function byNumber(home: HomePath, number: string): Promise<PhoneEntry | undefined> {
  return withRegistry(home, (store) => store.get<PhoneEntry>(`${SELECT} where l.number = ?`, [number]));
}

/** The host with the dialled line's id beside each call's numbers, looked up without keeping the caller waiting. */
export function withLineId<H extends ConversationHost>(home: HomePath, host: H): H {
  return {
    ...host,
    begin: (init: Parameters<H['begin']>[0]) =>
      host.begin(init.ends === undefined ? init : { ...init, ends: { ...init.ends, line: lineIdOf(home, init.ends) } }),
  };
}

/** The id of the line a call dialled; undefined when it is not one of ours. Never rejects. */
export async function lineIdOf(home: HomePath, ends: Pick<PhoneEnds, 'to'>): Promise<string | undefined> {
  if (ends.to === undefined) return undefined;
  return byNumber(home, ends.to).then(
    (line) => line?.line_id,
    () => undefined,
  );
}

export interface NewLine {
  account: Slug;
  carrier: string;
  channel: string;
  number: string;
  id: string;
  /** The address it already rings, for a number from before this list. */
  route?: string;
}

const insert = (tx: Store, line: NewLine, onConflict: string) =>
  tx.run(
    `insert into phone_lines (number, account_id, target_id, carrier, channel, provider_id, route, connected_at)
     select ?, id, id, ?, ?, ?, ?, ? from receptionists where slug = ? and state = 'ready'
     on conflict (number) do ${onConflict}`,
    [line.number, line.carrier, line.channel, line.id, line.route ?? newRouteId(), Date.now(), line.account],
  );

/** Gives a number just got to the receptionist whose account holds it. A number somebody answers is refused. */
export function addLine(home: HomePath, line: NewLine): Promise<PhoneEntry> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const role = (await assistantsIn(home, tx)).pairings.find((p) => p.role === line.account);
      if (role === undefined || role.audience === 'inside') {
        throw new OperationError('Only a receptionist for people outside can take a phone number.');
      }
      // A number that was let go may be taken again.
      const added = await insert(
        tx,
        line,
        `update set account_id = excluded.account_id, target_id = excluded.target_id, carrier = excluded.carrier,
           channel = excluded.channel, provider_id = excluded.provider_id, bound = 0, problem = null,
           connected_at = excluded.connected_at, missed_checked_at = null
         where target_id is null`,
      );
      const stored = await tx.get<PhoneEntry>(`${SELECT} where l.number = ?`, [line.number]);
      if (added.changes === 0 || stored === undefined) {
        throw new OperationError('A receptionist here answers that number already.');
      }
      return stored;
    }),
  );
}

export async function markBound(home: HomePath, route: string, bound: boolean, problem?: string): Promise<void> {
  await withRegistry(home, (store) =>
    store.run('update phone_lines set bound = ?, problem = ? where route = ?', [Number(bound), problem ?? null, route]),
  );
}

/** At a start nothing is bound yet: each number is once the phone company has this run's address. */
export async function clearBound(home: HomePath): Promise<void> {
  await withRegistry(home, (store) => store.run('update phone_lines set bound = 0, problem = null'));
}

/** Notes whether the phone company looks up callers' registered names for `number`, once it agreed. */
export async function markNameLookup(home: HomePath, number: string, on: boolean): Promise<void> {
  await withRegistry(home, (store) =>
    store.run('update phone_lines set name_lookup = ?, name_lookup_changed_at = null where number = ?', [
      Number(on),
      number,
    ]),
  );
}

/** Takes over a lookup that was changed at the phone company (PANT-4168); false when it was so here already. */
export async function adoptNameLookup(home: HomePath, number: string, on: boolean, at: number): Promise<boolean> {
  const { changes } = await withRegistry(home, (store) =>
    store.run(
      'update phone_lines set name_lookup = ?, name_lookup_changed_at = ? where number = ? and name_lookup <> ?',
      [Number(on), at, number, Number(on)],
    ),
  );
  return changes > 0;
}

/** Notes the end of a check of the phone company's list for calls Cardea never saw (PANT-3654). */
export async function markMissedChecked(home: HomePath, number: string, at: number): Promise<void> {
  await withRegistry(home, (store) =>
    store.run('update phone_lines set missed_checked_at = ? where number = ?', [at, number]),
  );
}

/** Notes the address the phone company uses for `number` when Cardea cannot be reached, or none (PANT-3654). */
export async function markFallback(home: HomePath, number: string, url: string | null): Promise<void> {
  await withRegistry(home, (store) =>
    store.run('update phone_lines set fallback_url = ? where number = ?', [url, number]),
  );
}

export async function recordCall(home: HomePath, route: string): Promise<void> {
  await withRegistry(home, (store) =>
    store.run('update phone_lines set last_call = ? where route = ?', [Date.now(), route]),
  );
}

export interface Assignment {
  target: string;
  assistant: string;
  allowed: string[];
  label: string;
}

/** Moves a number, or says who answers it; without `next` it is let go. `can` is what the caller may reach. */
export function changeLine(
  home: HomePath,
  number: string,
  can: (slug: string) => boolean,
  next?: Assignment,
): Promise<void> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const old = await tx.get<PhoneEntry>(`${SELECT} where l.number = ?`, [number]);
      if (!old?.target || !can(old.account) || !can(old.target) || (next && !can(next.target))) {
        throw new OperationError('That number or receptionist is not available here.');
      }
      if (next?.target !== old.target) {
        // The account's own route is its door for the install desk too, and stays its own when the number leaves.
        await tx.run('update route_bindings set route_id = ? where route_id = ?', [newRouteId(), old.route]);
      }
      if (next === undefined) {
        await tx.run(
          `update phone_lines set target_id = null, bound = 0, problem = null, assistant = null, allowed = '[]',
             label = '', last_call = null where number = ?`,
          [number],
        );
        return;
      }
      const role = (await assistantsIn(home, tx)).pairings.find((p) => p.role === next.target);
      if (role === undefined || role.audience === 'inside') {
        throw new OperationError(
          `${next.target} works for your team only, so it gets no phone number. Choose a receptionist for people outside.`,
        );
      }
      const allowed = [...new Set([next.assistant, ...next.allowed])];
      if (allowed.some((one) => !allowedAssistants(role).includes(one))) {
        throw new OperationError(`Choose only assistants that ${next.target} allows.`);
      }
      const changed = await tx.run(
        `update phone_lines set target_id = (select id from receptionists where slug = ? and state = 'ready'),
           assistant = ?, allowed = ?, label = ?, last_call = case when ? then last_call end
         where number = ? and exists (select 1 from receptionists where slug = ? and state = 'ready')`,
        [
          next.target,
          next.assistant,
          JSON.stringify(allowed),
          next.label,
          Number(next.target === old.target),
          number,
          next.target,
        ],
      );
      if (changed.changes === 0) throw new OperationError(`${next.target} is not ready to take calls.`);
    }),
  );
}

/**
 * Writes the numbers that are only in a receptionist's settings: those of an install from before this list, and one
 * changed there since. A number from before keeps the address it rings.
 */
export async function importLines(home: HomePath): Promise<void> {
  const system = await openSystemStore(home);
  try {
    const bindings = createRouteBindings(system);
    for (const row of await system.listReceptionists()) {
      if (row.state !== 'ready') continue;
      const read = await receptionistSettings(home, row.slug);
      if (!read.ok) continue;
      const { numbers, channel } = read.settings.document.adapters;
      const found: NewLine[] = [];
      if (channel?.id === 'channel.phone-sip') {
        const trunk = channel.settings as { numbers?: string[] };
        for (const number of trunk.numbers ?? []) {
          found.push({ account: row.slug, carrier: 'numbers.sip-trunk', channel: channel.id, number, id: number });
        }
      } else if (numbers && channel?.id.startsWith('channel.phone-')) {
        const { e164, numberId } = (numbers.settings ?? {}) as { e164?: string; numberId?: string };
        if (e164 && numberId) {
          found.push({ account: row.slug, carrier: numbers.id, channel: channel.id, number: e164, id: numberId });
        }
      }
      for (const line of found) {
        if ((await byNumber(home, line.number)) !== undefined) continue;
        const role = await withRegistry(home, (store) => assistantsIn(home, store));
        // An inside role answers the team only; its number stays closed, as before (PANT-3339).
        if (role.pairings.find((p) => p.role === row.slug)?.audience === 'inside') continue;
        if (line.channel !== 'channel.phone-sip') {
          const { routeId } = await bindings.bindRoute({ receptionistId: row.id }, line.channel);
          if ((await system.phoneRoute(routeId)) === undefined) line.route = routeId;
        }
        await withRegistry(home, (store) => insert(store, line, 'nothing'));
      }
    }
  } finally {
    await system.close();
  }
}

/** The number a phone company says was called, in E.164; read before its signature is checked, so only for routing. */
export function calledNumber(body: Buffer | undefined): string | undefined {
  if (body === undefined || body.length === 0) return undefined;
  const text = body.toString('utf8');
  let to: unknown;
  if (text.trimStart().startsWith('{')) {
    try {
      const event = JSON.parse(text) as { to?: unknown; call?: { to?: { phone?: { number?: unknown } } } };
      to = event.call?.to?.phone?.number ?? event.to;
    } catch {
      return undefined;
    }
  } else to = new URLSearchParams(text).get('To');
  const digits = typeof to === 'string' ? to.trim().replace(/^\+/, '') : '';
  return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : undefined;
}

/**
 * The route of the called number, when a call to it came in on the route of another number of the same account: some
 * phone companies (Bandwidth, Sinch) ring one address for all of an account's numbers. The channel made for that
 * route then checks the request with the same account's keys, so a made-up number gets nobody further.
 */
export function routeOfCalled(home: HomePath, route: string, number: string): Promise<string | undefined> {
  return withRegistry(home, async (store) => {
    const row = await store.get<{ route: string }>(
      `select other.route from phone_lines here join phone_lines other
         on other.account_id = here.account_id and other.channel = here.channel
       where here.route = ? and other.number = ?`,
      [route, number],
    );
    return row?.route;
  });
}
