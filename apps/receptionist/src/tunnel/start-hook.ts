// Starts the configured public address at `cardea start`. A quick tunnel's address is new on every start
// and on every restart; each new address is stored as `public_base_url` and handed to the re-bind
// callbacks (the phone channel registers one to move its numbers' webhooks). Written to the StartHook
// shape of s1-public-endpoint-binding (`core/start-hooks.ts`), which adds it to the static list.

import type { LocalAddress, TunnelHandle, TunnelProvider } from './port.js';
import type { InstallSettingsPort } from './setting.js';

export type RebindCallback = (publicUrl: string) => Promise<void> | void;

export interface RebindRegistry {
  register(callback: RebindCallback): void;
  /** Runs every callback in order; one failing does not stop the others. Returns the failures. */
  notify(publicUrl: string): Promise<Error[]>;
}

export function createRebindRegistry(): RebindRegistry {
  const callbacks: RebindCallback[] = [];
  return {
    register(callback) {
      callbacks.push(callback);
    },
    async notify(publicUrl) {
      const failures: Error[] = [];
      for (const callback of callbacks) {
        try {
          await callback(publicUrl);
        } catch (error) {
          failures.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
      return failures;
    },
  };
}

/** The StartHook shape of s1-public-endpoint-binding. */
export interface TunnelStartHook {
  name: string;
  start(ctx?: unknown): Promise<void>;
  stop(): Promise<void>;
}

export interface TunnelStartHookDeps {
  install: InstallSettingsPort;
  local(): LocalAddress;
  /** The cloudflared provider, with the pinned binary ensured. */
  cloudflared(): Promise<TunnelProvider>;
  rebind: RebindRegistry;
  onRebindFailure?(failures: Error[]): void;
}

export function tunnelStartHook(deps: TunnelStartHookDeps): TunnelStartHook {
  let handle: TunnelHandle | undefined;
  const adopt = async (publicUrl: string) => {
    deps.install.set('public_base_url', publicUrl);
    const failures = await deps.rebind.notify(publicUrl);
    if (failures.length > 0) deps.onRebindFailure?.(failures);
  };
  return {
    name: 'tunnel',
    async start() {
      // own_url has no process: its address was stored by the wizard and does not change.
      if (deps.install.read().tunnel?.provider !== 'cloudflared') return;
      handle = await (await deps.cloudflared()).start(deps.local());
      const current = handle;
      current.onUrlChange((publicUrl) => {
        if (handle === current) void adopt(publicUrl);
      });
      if (deps.install.read().public_base_url !== current.publicUrl) await adopt(current.publicUrl);
    },
    async stop() {
      const running = handle;
      handle = undefined;
      await running?.stop();
    },
  };
}
