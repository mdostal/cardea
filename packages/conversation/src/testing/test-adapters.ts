// Test-only adapters that exercise every descriptor field (R0.14, risk 1):
// a toy capability, a secret-bearing adapter, a failing adapter and a
// draining adapter, plus an in-memory scoped secrets spy. Nothing here is
// registered by the application; it imports no test framework.
import { z } from 'zod';
import type { AdapterDescriptor } from '../capabilities/descriptor.js';
import { createScope, type Scope } from '../capabilities/scope.js';
import type { ScopedSecrets } from '../capabilities/secrets.js';
import { Secret } from '../secret.js';

/** The toy capability id the test adapters belong to. It is not a product capability. */
export const TOY_CAPABILITY = 'toy';

const INFO_STEP = Object.freeze({
  id: 'toy-info',
  title: 'Toy adapter',
  help: 'A test-only adapter; there is nothing to set.',
  fields: [],
});

/** A minimal valid toy adapter: empty strict settings, no secrets, one informational step. */
export function toyAdapter(
  id: `toy.${string}`,
  overrides: Partial<AdapterDescriptor<'toy'>> = {},
): AdapterDescriptor<'toy'> {
  return {
    descriptorVersion: 1,
    id,
    capability: 'toy',
    title: `Toy ${id}`,
    summary: 'A toy adapter for tests.',
    firstParty: true,
    settingsVersion: 1,
    settingsSchema: z.object({}).strict(),
    secrets: [],
    wizardSteps: [INFO_STEP],
    doctor: async () => [{ level: 'ok', message: `${id} is ready` }],
    create: async (scope) => ({ adapterId: id, scopeId: scope.id }),
    ...overrides,
  };
}

/** What the secret-bearing adapter's instance exposes. */
export interface SecretBearingInstance {
  scopeId: string;
  greeting: string;
  hasKey: boolean;
}

/** A toy adapter with settings, a required secret, storage, a wizard step and a doctor check. */
export function secretBearingAdapter(id: `toy.${string}` = 'toy.secret'): AdapterDescriptor<'toy'> {
  return toyAdapter(id, {
    needsStorage: true,
    settingsVersion: 2,
    settingsSchema: z.object({ greeting: z.string() }).strict(),
    secrets: [{ name: 'API_KEY', purpose: 'Signs requests to the toy service.', required: true }],
    wizardSteps: [
      {
        id: 'toy-secret',
        title: 'Toy service',
        fields: [
          { name: 'greeting', label: 'Greeting', kind: 'text', required: true },
          { name: 'API_KEY', label: 'API key', kind: 'secret', required: true },
        ],
      },
    ],
    doctor: async (ctx) =>
      (await ctx.hasSecret('API_KEY'))
        ? [{ level: 'ok', message: 'API_KEY is set' }]
        : [{ level: 'fail', message: 'API_KEY is not set', fix: `cardea secrets set ${ctx.scopeId} API_KEY` }],
    create: async (scope, settings): Promise<SecretBearingInstance> => {
      const key = await scope.secrets.get('API_KEY');
      await scope.storage?.set('last-start', 'now');
      return { scopeId: scope.id, greeting: (settings as { greeting: string }).greeting, hasKey: key !== undefined };
    },
  });
}

/** A toy adapter whose `create` always throws with the given message. */
export function failingAdapter(
  id: `toy.${string}` = 'toy.failing',
  reason = 'toy service refused',
): AdapterDescriptor<'toy'> {
  return toyAdapter(id, {
    create: async () => {
      throw new Error(reason);
    },
  });
}

/** One open session on a draining instance. */
export interface DrainingSession {
  send(text: string): void;
  receive(): string[];
  close(): void;
}

/** The draining adapter's instance: it owns its sessions and drains on `dispose()`. */
export interface DrainingInstance {
  readonly scopeId: string;
  readonly settings: unknown;
  readonly openSessions: number;
  readonly disposeCalled: boolean;
  readonly disposed: boolean;
  /** Refused after `dispose()` has been called: a draining instance takes no new work. */
  openSession(): DrainingSession;
  /** Resolves only after the last open session closes (the drain rule). */
  dispose(): Promise<void>;
}

function drainingInstance(scopeId: string, settings: unknown): DrainingInstance {
  let open = 0;
  let disposeCalled = false;
  let disposed = false;
  let drained: (() => void) | undefined;
  const settle = () => {
    if (disposeCalled && open === 0 && !disposed) {
      disposed = true;
      drained?.();
    }
  };
  return {
    scopeId,
    settings,
    get openSessions() {
      return open;
    },
    get disposeCalled() {
      return disposeCalled;
    },
    get disposed() {
      return disposed;
    },
    openSession() {
      if (disposeCalled) throw new Error('instance is draining; no new sessions');
      open += 1;
      const inbox: string[] = [];
      let closed = false;
      return {
        send(text) {
          if (closed) throw new Error('session is closed');
          inbox.push(`echo:${text}`);
        },
        receive() {
          if (closed) throw new Error('session is closed');
          return inbox.splice(0);
        },
        close() {
          if (closed) return;
          closed = true;
          open -= 1;
          settle();
        },
      };
    },
    dispose() {
      disposeCalled = true;
      const done = new Promise<void>((resolve) => {
        drained = resolve;
      });
      settle();
      return done;
    },
  };
}

/** A toy adapter whose instances hold sessions and drain on `dispose()`. */
export function drainingAdapter(id: `toy.${string}` = 'toy.draining'): AdapterDescriptor<'toy'> {
  return toyAdapter(id, {
    settingsSchema: z.object({ label: z.string().optional() }).strict(),
    create: async (scope, settings) => drainingInstance(scope.id, settings),
  });
}

/** One recorded call on a spy secrets handle. */
export interface SecretCall {
  op: 'get' | 'set' | 'delete';
  name: string;
}

/** An in-memory `ScopedSecrets` that records every call, for spying in tests. */
export function spySecrets(values: Readonly<Record<string, string>> = {}): ScopedSecrets & { calls: SecretCall[] } {
  const store = new Map(Object.entries(values).map(([name, value]) => [name, Secret.of(value)]));
  const calls: SecretCall[] = [];
  return {
    calls,
    get: async (name) => {
      calls.push({ op: 'get', name });
      return store.get(name);
    },
    set: async (name, value) => {
      calls.push({ op: 'set', name });
      store.set(name, value);
    },
    delete: async (name) => {
      calls.push({ op: 'delete', name });
      store.delete(name);
    },
  };
}

/** A scope for tests: a non-receptionist id, a spy secrets handle and in-memory storage. */
export function testScope(id: string, adapterId: string, secrets: ScopedSecrets = spySecrets()): Scope {
  const storage = new Map<string, string>();
  return createScope({
    id,
    displayName: `Test scope ${id}`,
    dir: `scopes/${id}/adapters/${adapterId}`,
    secrets,
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, value);
      },
      delete: async (key) => {
        storage.delete(key);
      },
    },
  });
}
