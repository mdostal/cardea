// Several companies behind one address (s51): what that address itself answers, beside what it passes on to a company.
// `docs/contract.md` of the epic lists the calls. They carry the one sign-in of this device, which stands for every
// company there (D252), so they are the only calls of the page that are not below a company's path.
//
// `fetch` is for the calls to the company of the page. It reads one thing out of an answer: whether the address said
// that the company itself cannot be asked. A company that is away never signs anybody out of the others.
import { OperationError } from './client';
import type { Session } from './session';

export const DOOR_COMPANIES_ROUTE = '/door/v1/companies';
export const DOOR_DEVICES_ROUTE = '/door/v1/devices';
export const DOOR_RENAME_ROUTE = '/door/v1/devices/rename';
export const DOOR_REMOVE_ROUTE = '/door/v1/devices/remove';

export interface Company {
  tag: string;
  name: string;
  state: 'up' | 'starting' | 'down';
}

export interface DoorDevice {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string;
  this_one: boolean;
  /** Companies that were not running when this device was removed, and are told as soon as they are back. */
  owed: string[];
}

/** Why the company of the page cannot be asked. */
export type Away = 'down' | 'unknown' | 'removed';
const AWAY: Readonly<Record<string, Away>> = {
  company_down: 'down',
  company_unknown: 'unknown',
  company_removed_device: 'removed',
};
const SIGNED_OUT = 'door_signed_out';

export interface Door {
  companies(): Promise<Company[]>;
  devices(): Promise<DoorDevice[]>;
  rename(id: string, label: string): Promise<void>;
  /** Removes a device from every company; returns the names of those that will hear of it later. */
  remove(id: string): Promise<string[]>;
  /** For the calls to the company of the page. */
  fetch: typeof fetch;
  /** Called each time an answer says that the company cannot be asked. */
  onAway(listener: (why: Away) => void): () => void;
}

export interface DoorOptions {
  session: Session;
  fetch?: typeof fetch;
  onNetworkError?: () => void;
}

const FAILED = 'That did not work. Try again.';

export function createDoor({ session, fetch: given, onNetworkError }: DoorOptions): Door {
  const doFetch = given ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const listeners = new Set<(why: Away) => void>();

  async function ask<T>(route: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await doFetch(route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${session.token() ?? ''}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
      });
    } catch {
      onNetworkError?.();
      throw new OperationError('network', 'Cardea could not be reached. Try again.', 0);
    }
    if (response.status === 401) session.clear();
    const answer = (await response.json().catch(() => undefined)) as
      | (T & { error?: { code?: string; message?: string } })
      | undefined;
    if (!response.ok || answer === undefined)
      throw new OperationError(
        answer?.error?.code ?? 'bad_response',
        answer?.error?.message || FAILED,
        response.status,
      );
    return answer;
  }

  const throughDoor: typeof fetch = async (input, init) => {
    const response = await doFetch(input, init);
    if (![401, 403, 404, 503].includes(response.status)) return response;
    const body = (await response
      .clone()
      .json()
      .catch(() => undefined)) as { error?: { code?: unknown } | string } | undefined;
    const code = typeof body?.error === 'object' ? String(body.error.code) : '';
    // The sign-in here is the address's. What a company says of its own is not this device being signed out of all.
    const why = response.status === 401 && code !== SIGNED_OUT ? 'down' : AWAY[code];
    if (why === undefined) return response;
    for (const listener of [...listeners]) listener(why);
    if (response.status !== 401) return response;
    const error = { code: 'company_down', message: 'This company does not answer right now.' };
    return new Response(JSON.stringify({ error }), { status: 503, headers: { 'content-type': 'application/json' } });
  };

  return {
    companies: async () => (await ask<{ companies: Company[] }>(DOOR_COMPANIES_ROUTE)).companies,
    devices: async () => (await ask<{ devices: DoorDevice[] }>(DOOR_DEVICES_ROUTE)).devices,
    rename: async (id, label) => void (await ask(DOOR_RENAME_ROUTE, { id, label })),
    remove: async (id) => (await ask<{ owed?: string[] }>(DOOR_REMOVE_ROUTE, { id })).owed ?? [],
    fetch: throughDoor,
    onAway(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
