// How the shared page asks its companies (PANT-4909, D251). For each device it holds one browser session per company,
// opened with the key that company gave and kept in memory only. Trust rules:
// - the address comes from the company's own folder at each call. Should another program answer there, it knows neither
//   the key nor the session, so nothing of it is taken for this company's answer;
// - one device never has two openings on the way for one company: the second would end the first one's session;
// - a session that is refused is opened again once, silently; a device the company itself removed stays out;
// - a device that was removed while its session was being opened gets none, and the company hears of the removal.
import { request as httpRequest } from 'node:http';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import type { Company, Device, DoorStore, Owed } from './store.js';

/** A session is renewed when it ends within this time. */
const RENEW_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a company may take to say hello or to end a session. */
export const ASK_MS = 3000;
/** A company that answered this recently, or has had this long since the start, is starting again rather than down. */
const STARTING_MS = 60_000;
/** An answer to "are you there" counts this long, so that a page and its neighbours do not all ask again. */
const HELLO_MS = 1000;
const LONGEST_ANSWER = 64 * 1024;

export type Refusal = 'company_down' | 'company_removed_device' | 'too_large' | 'request_timeout';
export class CompanyRefused extends Error {
  constructor(readonly code: Refusal) {
    super(code);
  }
}

export interface CompanySession {
  token: string;
  expiresAt: number;
}

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

export type Companies = ReturnType<typeof createCompanies>;

export interface CompaniesOptions {
  clock?: () => number;
  /** Called immediately when a company reports that it removed a device. */
  onDeviceRemoved?(company: Company, device: Pick<Device, 'id'>): void;
}

export function createCompanies(store: DoorStore, opts: (() => number) | CompaniesOptions = {}) {
  const customClock = typeof opts === 'function' ? opts : opts.clock;
  const onDeviceRemoved = typeof opts === 'function' ? undefined : opts.onDeviceRemoved;
  const wallClock = customClock ?? Date.now;
  // Monotonic in production so NTP adjustments never pin cooldowns or state; tests can still advance a custom clock.
  const relClock = customClock ?? (() => performance.now());
  const started = relClock();
  const sessions = new Map<string, CompanySession>();
  const opening = new Map<string, Promise<CompanySession>>();
  const pinned = new Map<string, number>();
  const lastUp = new Map<string, number>();
  const hellos = new Map<string, { at: number; up: Promise<boolean> }>();
  const keyOf = (company: Company, device: Pick<Device, 'id'>) => `${company.tag} ${device.id}`;

  /** Where the company's service listens now, such as `http://127.0.0.1:8752`. */
  function origin(company: Company): string {
    const url = runningService(company.folder as HomePath)?.operatorUrl ?? company.address;
    if (url === undefined) throw new CompanyRefused('company_down');
    return new URL(url).origin;
  }

  /** One of the three calls made with the key; `company_down` when nothing answers in time. */
  function ask(company: Company, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
    const at = origin(company);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const down = () => reject(new CompanyRefused('company_down'));
      const call = httpRequest(`${at}/api/v1/door/${path}`, {
        method,
        agent: false,
        signal: AbortSignal.timeout(ASK_MS),
        headers: {
          authorization: `Door ${company.key}`,
          ...(payload === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      });
      call.once('error', down);
      call.once('response', (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('error', down);
        response.on('data', (chunk: string) => {
          text += chunk;
          if (text.length > LONGEST_ANSWER) response.destroy(new Error('too long'));
        });
        response.on('end', () => {
          try {
            resolve({ status: response.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
          } catch {
            down();
          }
        });
      });
      call.end(payload);
    });
  }

  async function sayHello(company: Company): Promise<boolean> {
    try {
      const { status, body } = await ask(company, 'GET', 'hello');
      if (status !== 200) return false;
      lastUp.set(company.tag, relClock());
      if (typeof body.name === 'string' && body.name !== '') store.renameCompany(company.tag, body.name);
      return true;
    } catch {
      return false;
    }
  }

  /** Whether the company's own service answers. */
  function up(company: Company): Promise<boolean> {
    const now = relClock();
    const before = hellos.get(company.tag);
    if (before !== undefined) {
      const age = now - before.at;
      if (age >= 0 && age < HELLO_MS) return before.up;
    }
    const asked = { at: now, up: sayHello(company) };
    hellos.set(company.tag, asked);
    return asked.up;
  }

  async function open(company: Company, device: Device): Promise<CompanySession> {
    const { status, body } = await ask(company, 'POST', 'session', { device: device.id, label: device.label });
    if (status === 403 && (body.error as { code?: unknown } | undefined)?.code === 'device_removed') {
      sessions.delete(keyOf(company, device));
      onDeviceRemoved?.(company, device);
      throw new CompanyRefused('company_removed_device');
    }
    if (status !== 200 || typeof body.token !== 'string' || typeof body.expires_at !== 'string')
      throw new CompanyRefused('company_down');
    if (!store.devices().some(({ id }) => id === device.id)) {
      store.owe({ device: device.id, label: device.label, tag: company.tag });
      throw new CompanyRefused('company_removed_device');
    }
    lastUp.set(company.tag, relClock());
    const session = { token: body.token, expiresAt: Date.parse(body.expires_at) };
    sessions.set(keyOf(company, device), session);
    return session;
  }

  function renew(company: Company, device: Device): Promise<CompanySession> {
    const key = keyOf(company, device);
    const underWay = opening.get(key);
    if (underWay !== undefined) return underWay;
    sessions.delete(key);
    const opened = open(company, device).finally(() => opening.delete(key));
    opening.set(key, opened);
    return opened;
  }

  /** Tells `tag` that `device` is gone. True once it is settled. */
  async function tell(one: Owed): Promise<boolean> {
    const company = store.company(one.tag);
    if (company === undefined) {
      store.settled(one);
      return true;
    }
    try {
      if ((await ask(company, 'POST', 'session/end', { device: one.device })).status !== 200) return false;
    } catch {
      return false;
    }
    store.settled(one);
    return true;
  }

  return {
    origin,
    up,

    /** The session of `device` in `company`, opened when there is none. */
    async session(company: Company, device: Device): Promise<CompanySession> {
      const kept = sessions.get(keyOf(company, device));
      return kept !== undefined && kept.expiresAt > wallClock() ? kept : renew(company, device);
    },

    /** A session in place of `refused`, which the company did not take; one opened meanwhile counts. */
    async again(company: Company, device: Device, refused: CompanySession): Promise<CompanySession> {
      const kept = sessions.get(keyOf(company, device));
      return kept !== undefined && kept !== refused ? kept : renew(company, device);
    },

    /** Pins a `(company, device)` session while an unretryable handshake or large body is in flight. */
    pin(company: Company, device: Pick<Device, 'id'>): () => void {
      const key = keyOf(company, device);
      pinned.set(key, (pinned.get(key) ?? 0) + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const left = (pinned.get(key) ?? 1) - 1;
        if (left <= 0) pinned.delete(key);
        else pinned.set(key, left);
      };
    },

    /** Renews every session of `device` that ends within a week, in every company it used, so none runs out unused. */
    renewSoon(device: Device): void {
      const now = wallClock();
      for (const company of store.companies()) {
        const key = keyOf(company, device);
        if ((pinned.get(key) ?? 0) > 0) continue;
        const kept = sessions.get(key);
        if (kept !== undefined && kept.expiresAt - now < RENEW_MS) void renew(company, device).catch(() => undefined);
      }
    },

    async list(): Promise<{ tag: string; name: string; state: 'up' | 'starting' | 'down' }[]> {
      return Promise.all(
        store.companies().map(async (company) => {
          const isUp = await up(company);
          const age = relClock() - (lastUp.get(company.tag) ?? started);
          const recent = age >= 0 && age < STARTING_MS;
          const { name } = store.company(company.tag) ?? company;
          return {
            tag: company.tag,
            name,
            state: isUp ? ('up' as const) : recent ? ('starting' as const) : ('down' as const),
          };
        }),
      );
    },

    /** Forgets the sessions of a device that is gone. */
    forget(device: Pick<Device, 'id'>): void {
      for (const key of [...sessions.keys()]) if (key.endsWith(` ${device.id}`)) sessions.delete(key);
    },

    /** Forgets the cached session of one `(company, device)` pair. */
    forgetFor(tag: string, deviceId: string): void {
      sessions.delete(`${tag} ${deviceId}`);
    },

    /** Drops cached sessions for devices or companies that are no longer live. */
    prune(liveDevices: ReadonlySet<string>, liveTags: ReadonlySet<string>): void {
      for (const key of [...sessions.keys()]) {
        const [tag = '', id = ''] = key.split(' ', 2);
        if (!liveTags.has(tag) || !liveDevices.has(id)) sessions.delete(key);
      }
    },

    /** Tells every company what it still has to hear. The names of those that do not answer. */
    async settle(device?: string): Promise<string[]> {
      const open = store.owed().filter((one) => device === undefined || one.device === device);
      const left = await Promise.all(open.map(async (one) => ((await tell(one)) ? undefined : one.tag)));
      return [...new Set(left.flatMap((tag) => (tag === undefined ? [] : [store.company(tag)?.name ?? tag])))];
    },
  };
}
