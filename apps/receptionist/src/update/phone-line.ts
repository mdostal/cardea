// What an update says about the phone line (PANT-3755). A restart takes the line down: the service that
// answers calls stops, and with a free temporary address (a quick tunnel) the address calls come in at is new
// after the start, so the phone company is pointed at it again and it must appear in DNS. Seen on 28 Dec 2026:
// the line stayed down for ten minutes after an update and nobody was told.
//
// `before` is asked right before the stop and says the line goes down, and for how long it usually is.
// `after` is asked once the new version answers its health check: it waits, bounded, until the address
// answers Cardea's own ping and every number has taken it, then says whether the line is back. Neither
// writes an address or a number anywhere.
import type { HomePath } from '../home/resolve.js';
import { lines } from '../phone/lines.js';
import { openSystemStore } from '../store/system-store.js';
import { checkReachable } from '../tunnel/check.js';

const TUNNEL_PROVIDER_KEY = 'tunnel.provider';
const PUBLIC_BASE_URL_KEY = 'public_base_url';

/** How long `after` waits for the line by default: past the two minutes a never-answering address gets. */
export const LINE_WAIT_MS = 180_000;
const POLL_MS = 5_000;

export interface PhoneLineDeps {
  /** The stored install settings. */
  settings(home: HomePath): Promise<Readonly<Record<string, string>>>;
  /** The numbers somebody answers: whether each took the address, and what kept it from it. */
  numbers(home: HomePath): Promise<readonly { bound: number; problem: string | null }[]>;
  answers(address: string): Promise<boolean>;
  waitMs: number;
  pollMs: number;
  now(): number;
  sleep(ms: number): Promise<void>;
}

async function storedSettings(home: HomePath): Promise<Record<string, string>> {
  const system = await openSystemStore(home);
  try {
    return { ...(await system.installSettings()) };
  } finally {
    await system.close();
  }
}

const defaults: PhoneLineDeps = {
  settings: storedSettings,
  numbers: lines,
  answers: async (address) => (await checkReachable(address)).outcome === 'reachable',
  waitMs: LINE_WAIT_MS,
  pollMs: POLL_MS,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface PhoneLineWatch {
  /** What the operator reads before the stop; undefined when no number takes calls here. */
  before(): Promise<string | undefined>;
  /** Whether the line is back after the start; undefined when no number takes calls here. */
  after(): Promise<string | undefined>;
}

export function phoneLineWatch(home: HomePath, over: Partial<PhoneLineDeps> = {}): PhoneLineWatch {
  const deps = { ...defaults, ...over };
  let previous: string | undefined;
  let tunnelled = false;

  /** The numbers, or none when they cannot be read: the update itself goes on. */
  const numbers = () => deps.numbers(home).catch(() => []);
  const settings = () => deps.settings(home).catch(() => ({}) as Record<string, string>);

  return {
    async before() {
      const stored = await settings();
      previous = stored[PUBLIC_BASE_URL_KEY] || undefined;
      tunnelled = stored[TUNNEL_PROVIDER_KEY] === 'cloudflared';
      if ((await numbers()).length === 0) return undefined;
      return tunnelled
        ? 'The phone line goes down now: calls are not answered until Cardea is back and its free temporary address, new on every start, answers. That is usually a minute or two; this update says when it is back.'
        : 'The phone line goes down now: calls are not answered until Cardea is back, usually within a minute; this update says when it is back.';
    },
    async after() {
      const until = deps.now() + deps.waitMs;
      let held = await numbers();
      if (held.length === 0) return undefined;
      let address: string | undefined;
      for (;;) {
        const stored = await settings();
        address = stored[PUBLIC_BASE_URL_KEY] || undefined;
        held = await numbers();
        // A quick tunnel's address from before the stop died with it: only a new one counts.
        const fresh = address !== undefined && !(tunnelled && address === previous);
        if (fresh && held.every((one) => one.bound === 1) && (await deps.answers(address as string))) {
          const n = held.length;
          return `The phone line is back: ${n === 1 ? 'the number rings' : `all ${n} numbers ring`} at an address that answers.`;
        }
        if (deps.now() + deps.pollMs > until) break;
        await deps.sleep(deps.pollMs);
      }
      const problem = held.find((one) => one.problem !== null)?.problem?.replace(/[.\s]+$/, '');
      const minutes = Math.round(deps.waitMs / 60_000);
      const why =
        problem ??
        (address === undefined || (tunnelled && address === previous)
          ? 'the new address has not been opened yet'
          : 'the address calls come in at does not answer yet');
      return `The phone line is not back ${minutes > 0 ? `after ${minutes} minutes` : 'yet'}: ${why}. Cardea keeps repairing it by itself; cardea numbers list shows each number.`;
    },
  };
}
