// The operator address service behind `operator_address.get`, `operator_address.set`, the wizard step
// "Your phone" and `cardea doctor` (D92). Setting an address runs its adapter, checks the address by
// fetching a one-time nonce from this operator listener through it, and only then stores it; a refused
// or failed address stores nothing, and a serve the adapter added for it is taken down again.

import { resolveListenConfig } from '../core/listen-config.js';
import type { HomePath } from '../home/resolve.js';
import { runningService } from '../home/run-file.js';
import type { AuditSurface } from '../log/audit.js';
import { ensureBinary } from '../tunnel/binary.js';
import type { Fetcher } from '../tunnel/check.js';
import { type AddressCheck, checkAddress } from './check.js';
import { ownUrlProvider, type Resolver } from './own-url.js';
import { TAILSCALE_PINS } from './pins.js';
import {
  hostOf,
  OPERATOR_ADDRESS_PROVIDER_IDS,
  OPERATOR_PROVIDER_KEY,
  OPERATOR_URL_KEY,
  OperatorAddressError,
  type OperatorAddressProvider,
  type OperatorAddressProviderId,
  type OperatorListener,
  PLANNED_OPERATOR_ADDRESS_PROVIDERS,
  type PlannedOperatorAddressProvider,
} from './port.js';
import { privateProbe, withCheckListener } from './probe.js';
import {
  createTailscaleClient,
  findTailscale,
  notInstalled,
  type TailscaleCommand,
  tailscaleProvider,
} from './tailscale.js';

const SERVE_TARGET_KEY = 'operator_address.serve_target';

export interface StoredOperatorAddress {
  provider: OperatorAddressProviderId;
  /** The https origin; absent with `none`. */
  url?: string;
}

export interface OperatorAddressView extends StoredOperatorAddress {
  /** The host name the host guard accepts for it. */
  host?: string;
  /** Host names `CARDEA_UI_HOSTS` / `CARDEA_ALLOWED_HOSTS` add on top, as an override. */
  overrideHosts: string[];
  planned: readonly PlannedOperatorAddressProvider[];
}

export interface SetOperatorAddress {
  provider: OperatorAddressProviderId;
  url?: string;
}

export interface SetOutcome extends StoredOperatorAddress {
  lines: string[];
}

export interface OperatorAddressFinding {
  level: 'ok' | 'warn' | 'fail';
  message: string;
  fix?: string;
}

/** Reads and writes the two install settings. The composition root supplies the instance's system store. */
export interface OperatorAddressStore {
  read(home: HomePath): Promise<Record<string, string>>;
  write(home: HomePath, entries: ReadonlyArray<readonly [string, string]>, by: { via: AuditSurface }): Promise<void>;
}

/** The stored operator address; `none` when nothing usable is stored. */
export function storedFrom(settings: Record<string, string>): StoredOperatorAddress {
  const provider = OPERATOR_ADDRESS_PROVIDER_IDS.find((id) => id === settings[OPERATOR_PROVIDER_KEY]) ?? 'none';
  const url = settings[OPERATOR_URL_KEY];
  return provider === 'none' || url === undefined || url === '' ? { provider: 'none' } : { provider, url };
}

export interface OperatorAddressDeps {
  env: Record<string, string | undefined>;
  store: OperatorAddressStore;
  fetcher?: Fetcher;
  resolve?: Resolver;
  /** The tailscale client; found on PATH and in the usual places when absent. */
  tailscale?: TailscaleCommand;
  /** Shows the Tailscale sign-in address; without it a signed-out client is refused. */
  onSignInUrl?: (url: string) => void;
  /** The operator listener; read from the running service or the listen settings when absent. */
  listener?: (home: HomePath) => OperatorListener;
  checkTimeoutMs?: number;
  /** The platform; a seam for tests. On Windows an installed Tailscale is used and none is downloaded. */
  platform?: string;
}

/** The operator listener as this machine reaches it: the running service's, else the listen settings'. */
export function operatorListenerOf(home: HomePath, env: Record<string, string | undefined>): OperatorListener {
  const running = runningService(home);
  if (running !== undefined) {
    const url = new URL(running.operatorUrl);
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) };
  }
  return resolveListenConfig(env as NodeJS.ProcessEnv).operator;
}

function overrideHosts(env: Record<string, string | undefined>): string[] {
  const names = [env.CARDEA_ALLOWED_HOSTS, env.CARDEA_UI_HOSTS]
    .flatMap((value) => (value ?? '').split(','))
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
  return [...new Set(names)];
}

/** The Tailscale client of this machine, or a verified copy Cardea fetches (not on Windows). */
export async function tailscaleHere(
  home: HomePath,
  env: Record<string, string | undefined>,
  platform: string = process.platform,
): Promise<TailscaleCommand> {
  const found = findTailscale(env, undefined, platform);
  if (found === undefined && platform === 'win32') throw notInstalled();
  const binary =
    found ?? (await ensureBinary({ home, platform: process.platform, arch: process.arch, pins: TAILSCALE_PINS })).path;
  return { binary, ...(env.HOME === undefined ? {} : { home: env.HOME }) };
}

export function createOperatorAddressService(deps: OperatorAddressDeps) {
  const store = deps.store;
  const listenerOf = deps.listener ?? ((home: HomePath) => operatorListenerOf(home, deps.env));
  const tailscaleCommand = async (home: HomePath): Promise<TailscaleCommand> =>
    deps.tailscale ?? tailscaleHere(home, deps.env, deps.platform);
  const providerFor = async (
    home: HomePath,
    input: SetOperatorAddress,
  ): Promise<OperatorAddressProvider | undefined> => {
    if (input.provider === 'none') return undefined;
    if (input.provider === 'own_url') {
      if (input.url === undefined || input.url.trim() === '') {
        throw new OperatorAddressError(
          'invalid_url',
          'own_url needs the https address, like https://cardea.home.example.',
        );
      }
      return ownUrlProvider(input.url, deps.resolve);
    }
    return tailscaleProvider({
      command: await tailscaleCommand(home),
      ...(deps.onSignInUrl === undefined ? {} : { onSignInUrl: deps.onSignInUrl }),
    });
  };
  const check = (home: HomePath, url: string): Promise<AddressCheck> =>
    checkAddress(home, url, deps.fetcher ?? privateProbe, {
      ...(deps.checkTimeoutMs === undefined ? {} : { timeoutMs: deps.checkTimeoutMs }),
    });

  return {
    async get(home: HomePath): Promise<OperatorAddressView> {
      const stored = storedFrom(await store.read(home));
      return {
        ...stored,
        ...(stored.url === undefined ? {} : { host: hostOf(stored.url) }),
        overrideHosts: overrideHosts(deps.env),
        planned: PLANNED_OPERATOR_ADDRESS_PROVIDERS,
      };
    },

    /**
     * Makes the address ready, checks the nonce through it, then stores it. Throws an
     * OperatorAddressError naming why when the address is refused or the check fails; nothing is
     * stored then.
     */
    async set(home: HomePath, input: SetOperatorAddress, by: { via: AuditSurface }): Promise<SetOutcome> {
      const settings = await store.read(home);
      const before = storedFrom(settings);
      const oldTarget = settings[SERVE_TARGET_KEY];
      const removeOldServe = async (): Promise<string[]> => {
        if (before.provider !== 'tailscale' || !oldTarget || !before.url) return [];
        try {
          const client = createTailscaleClient(await tailscaleCommand(home));
          const config = await client.serveConfig();
          const port = Number(new URL(before.url).port || 443);
          const current = config.web[`${hostOf(before.url)}:${port}`];
          if (current?.replace(/\/+$/, '') !== oldTarget)
            return ['Tailscale Serve changed outside Cardea. Check tailscale serve status.'];
          await client.unserve(port);
          return ['Tailscale Serve for Cardea was removed.'];
        } catch {
          return ['Cardea could not remove its Tailscale Serve rule. Check tailscale serve status.'];
        }
      };
      const provider = await providerFor(home, input);
      if (provider === undefined) {
        await store.write(
          home,
          [
            [OPERATOR_PROVIDER_KEY, 'none'],
            [OPERATOR_URL_KEY, ''],
            [SERVE_TARGET_KEY, ''],
          ],
          by,
        );
        const lines = ['operator address: none; the operator listener answers on this machine only.'];
        lines.push(...(await removeOldServe()));
        return { provider: 'none', lines };
      }
      const prepared = await provider.prepare(listenerOf(home));
      try {
        const run = () => check(home, prepared.url);
        const result =
          deps.fetcher || runningService(home) ? await run() : await withCheckListener(home, listenerOf(home), run);
        if (!result.ok) {
          throw new OperatorAddressError(
            'check_failed',
            `The address ${prepared.url} did not answer this operator listener's check (${result.reason}). Nothing was stored.`,
          );
        }
        await store.write(
          home,
          [
            [OPERATOR_PROVIDER_KEY, provider.id],
            [OPERATOR_URL_KEY, prepared.url],
            [
              SERVE_TARGET_KEY,
              prepared.addedTarget ??
                (provider.id === 'tailscale' && before.url === prepared.url ? (oldTarget ?? '') : ''),
            ],
          ],
          by,
        );
      } catch (error) {
        await prepared.undo?.();
        throw error;
      }
      const lines = [
        `operator address: ${prepared.url} (${provider.id}); the check passed through it and it is stored.`,
        'The operator listener now accepts that name; the running service picks it up within seconds.',
      ];
      if (provider.id !== 'tailscale') lines.push(...(await removeOldServe()));
      return { provider: provider.id, url: prepared.url, lines };
    },

    /** `cardea doctor`: the stored address, and whether the nonce check still passes through it. */
    async doctor(home: HomePath): Promise<OperatorAddressFinding[]> {
      const stored = storedFrom(await store.read(home));
      if (stored.url === undefined) {
        return [
          {
            level: 'ok',
            message: 'operator address: none; the operator UI is reached from this machine only.',
          },
        ];
      }
      if (runningService(home) === undefined) {
        return [
          {
            level: 'warn',
            message: `operator address: ${stored.url} (${stored.provider}); not checked, the service is not running.`,
            fix: 'Start Cardea (cardea start) and run cardea doctor again.',
          },
        ];
      }
      const result = await check(home, stored.url);
      return [
        result.ok
          ? {
              level: 'ok',
              message: `operator address: ${stored.url} (${stored.provider}); the nonce check passes through it.`,
            }
          : {
              level: 'fail',
              message: `operator address: ${stored.url} (${stored.provider}); the nonce check fails (${result.reason}).`,
              fix:
                stored.provider === 'tailscale'
                  ? 'Check that Tailscale is running and signed in, then run cardea operator-address set --provider tailscale.'
                  : 'Check the proxy in front of the operator listener, then run cardea operator-address set again.',
            },
      ];
    },
  };
}

export type OperatorAddressService = ReturnType<typeof createOperatorAddressService>;
