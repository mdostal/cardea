// The resolver turns "scope S needs capability C" into that scope's singleton
// adapter instance (R0.14, B4.5, B4.17, B4.34). It is built only by the
// composition root; adapters never see it.
import type { AdapterSelector } from '../selector.js';
import type { AdapterDescriptor } from './descriptor.js';
import type { Registry } from './registry.js';
import type { Scope } from './scope.js';

/** What one scope has configured for one capability, as the host's settings say. */
export interface ResolverChoice {
  /** The configured adapter: used whenever no selector picks another allowed one. */
  adapterId: string;
  /** The configured adapter's settings; checked against its `settingsSchema` before `create`. */
  settings: unknown;
  /** Changes whenever any of this choice changes; a new revision rebuilds the instances. */
  revision: string | number;
  /**
   * The adapters configured side by side with the active one, by id, with
   * their settings. A selector may pick only `adapterId` or one of these.
   */
  sideBySide?: Readonly<Record<string, unknown>>;
}

/** The result of `get`: never a throw. */
export type ResolveResult = { ok: true; adapterId: string; instance: unknown } | { ok: false; reason: string };

export interface ResolverOptions {
  registry: Registry;
  /** The scope's configuration for a capability, or `null` when it has none. */
  choose(scopeId: string, capability: string): ResolverChoice | null | Promise<ResolverChoice | null>;
  /**
   * Builds the handle for one adapter in one scope. Called only for an adapter
   * that is about to be created, so a non-selected adapter never gets its secrets.
   */
  scopeFor(scopeId: string, adapter: AdapterDescriptor<string>): Scope | Promise<Scope>;
  /** The per-session selection hook (D34). Without it the configured adapter is used. */
  selector?: AdapterSelector<string>;
  /** Called once for every selection, that is every `get` that names a session. */
  onSelect?(scopeId: string, capability: string, sessionId: string, adapterId: string): void;
  /** For short-lived operations serialized by the host, await retirement before replacement. */
  drainBeforeReplace?(capability: string): boolean;
  /** Called when a replaced instance's `dispose()` fails; the failure is otherwise dropped. */
  onDisposeError?(adapterId: string, error: unknown): void;
}

export interface Resolver {
  /**
   * The instance of `capability` for `scopeId`, created once per scope,
   * adapter and revision and then reused. Pass `sessionId` to run the
   * selector for that session. Every failure is `{ ok: false, reason }`.
   */
  get(scopeId: string, capability: string, opts?: { sessionId?: string }): Promise<ResolveResult>;
  /**
   * Drops and disposes every instance of one scope, resolving when they have drained; other scopes
   * are not touched. A later `get` for the scope builds a fresh instance, so the host decides
   * (in `scopeFor` or `choose`) whether the scope may still be served.
   */
  release(scopeId: string): Promise<void>;
  /** Stops handing out instances and disposes every one, resolving when all have drained. */
  dispose(): Promise<void>;
}

type Created = { ok: true; instance: unknown } | { ok: false; reason: string };

interface Entry {
  revision: string | number;
  instances: Map<string, Promise<Created>>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function has(record: Readonly<Record<string, unknown>> | undefined, key: string): boolean {
  return record !== undefined && Object.hasOwn(record, key);
}

/**
 * Builds a resolver over a registry.
 *
 * - **Create once, reuse.** One instance per scope, capability, adapter and
 *   revision; concurrent `get` calls share one `create`.
 * - **Revision change.** When `choose` reports a new revision, the old
 *   instances are dropped and their `dispose()` is called without being
 *   awaited unless the host requests drainBeforeReplace for that capability.
 * - **Drain rule.** One singleton instance per scope owns its sessions; its
 *   `dispose()` stops new work and resolves only after its last open session
 *   closes. The resolver relies on that and never cuts a live session.
 * - **Unavailable, not a throw.** A missing configuration, an unknown
 *   adapter, settings that fail the schema, or a `scopeFor` or `create` that
 *   throws all return `{ ok: false, reason }`; a failure is not cached.
 * - **Selector fallback.** With a `sessionId`, the selector's id is used only
 *   when it is the configured adapter or one configured side by side for that
 *   scope; anything else (including a selector that throws) silently falls
 *   back to the configured adapter. Each selection is reported once through
 *   `onSelect`. An adapter that is not selected is neither created nor given a scope.
 * - **Isolation.** Two scopes never share an instance.
 */
export function createResolver(opts: ResolverOptions): Resolver {
  const entries = new Map<string, Entry>();
  let closed = false;

  const disposeInstance = (adapterId: string, instance: unknown): Promise<void> => {
    const dispose = (instance as { dispose?: unknown } | null)?.dispose;
    if (typeof dispose !== 'function') return Promise.resolve();
    return Promise.resolve()
      .then(() => dispose.call(instance))
      .then(
        () => undefined,
        (error: unknown) => opts.onDisposeError?.(adapterId, error),
      );
  };

  /** Drops an entry's instances: each is disposed once created; nothing is awaited by `get`. */
  const retire = (entry: Entry): Promise<void>[] =>
    [...entry.instances].map(([adapterId, pending]) =>
      pending.then((created) => (created.ok ? disposeInstance(adapterId, created.instance) : undefined)),
    );

  const build = async (scopeId: string, capability: string, adapterId: string, settings: unknown): Promise<Created> => {
    const descriptor = opts.registry.get(adapterId);
    if (descriptor === undefined || descriptor.capability !== capability) {
      return { ok: false, reason: `${capability} unavailable in ${scopeId}: adapter ${adapterId} is not registered` };
    }
    const parsed = descriptor.settingsSchema.safeParse(settings);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join('.') || '(root)').join(', ');
      return {
        ok: false,
        reason: `${capability} unavailable in ${scopeId}: ${adapterId} settings are invalid (${paths})`,
      };
    }
    try {
      const scope = await opts.scopeFor(scopeId, descriptor);
      const instance = await descriptor.create(scope, parsed.data);
      return { ok: true, instance };
    } catch (error) {
      return {
        ok: false,
        reason: `${capability} unavailable in ${scopeId}: ${adapterId} failed to start: ${message(error)}`,
      };
    }
  };

  const select = (scopeId: string, capability: string, sessionId: string, choice: ResolverChoice): string => {
    let picked: string | undefined;
    try {
      picked = opts.selector?.({ scopeId, capability, sessionId })?.adapterId;
    } catch {
      picked = undefined;
    }
    const chosen =
      picked !== undefined && (picked === choice.adapterId || has(choice.sideBySide, picked))
        ? picked
        : choice.adapterId;
    try {
      opts.onSelect?.(scopeId, capability, sessionId, chosen);
    } catch {
      // A failing audit hook must not break resolution.
    }
    return chosen;
  };

  return Object.freeze({
    async get(scopeId: string, capability: string, getOpts?: { sessionId?: string }): Promise<ResolveResult> {
      if (closed) return { ok: false, reason: `${capability} unavailable in ${scopeId}: the resolver is closed` };
      const key = JSON.stringify([scopeId, capability]);
      const drain = opts.drainBeforeReplace?.(capability);
      const drop = async () => {
        const entry = entries.get(key);
        if (!entry) return;
        entries.delete(key);
        await Promise.all(retire(entry));
      };
      let choice: ResolverChoice | null;
      try {
        choice = await opts.choose(scopeId, capability);
      } catch (error) {
        if (drain) await drop();
        return {
          ok: false,
          reason: `${capability} unavailable in ${scopeId}: configuration unreadable: ${message(error)}`,
        };
      }
      if (choice === null) {
        if (drain) await drop();
        return { ok: false, reason: `${capability} unavailable in ${scopeId}: no adapter configured` };
      }
      if (closed) return { ok: false, reason: `${capability} unavailable in ${scopeId}: the resolver is closed` };

      const sessionId = getOpts?.sessionId;
      const adapterId = sessionId === undefined ? choice.adapterId : select(scopeId, capability, sessionId, choice);
      const settings = adapterId === choice.adapterId ? choice.settings : choice.sideBySide?.[adapterId];

      let entry = entries.get(key);
      if (entry === undefined || entry.revision !== choice.revision) {
        if (entry !== undefined) {
          if (drain) await drop();
          else void retire(entry);
        }
        entry = { revision: choice.revision, instances: new Map() };
        entries.set(key, entry);
      }
      let pending = entry.instances.get(adapterId);
      if (pending === undefined) {
        pending = build(scopeId, capability, adapterId, settings);
        entry.instances.set(adapterId, pending);
        const owner = entry;
        const mine = pending;
        void mine.then((created) => {
          if (!created.ok && owner.instances.get(adapterId) === mine) owner.instances.delete(adapterId);
        });
      }
      const created = await pending;
      return created.ok ? { ok: true, adapterId, instance: created.instance } : created;
    },

    async release(scopeId: string): Promise<void> {
      const all: Promise<void>[] = [];
      for (const [key, entry] of [...entries]) {
        if ((JSON.parse(key) as [string, string])[0] !== scopeId) continue;
        entries.delete(key);
        all.push(...retire(entry));
      }
      await Promise.all(all);
    },

    async dispose(): Promise<void> {
      closed = true;
      const all = [...entries.values()].flatMap(retire);
      entries.clear();
      await Promise.all(all);
    },
  });
}
