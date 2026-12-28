// Minimal types of a `cardea start` hook. Kept free of `core/adapters.ts` and `operations/` so a
// hook module under `channels/` can type itself without pulling in the composition root.
import type { Logger } from '../log/logger.js';
import type { HomePath } from '../store/slug.js';

/** The fields every start hook receives; `core/start-hooks.ts` extends this with the public side. */
export interface BaseStartHookContext {
  home: HomePath;
  env: Readonly<Record<string, string | undefined>>;
  log: Logger;
  /** The operator listener, as bound. */
  operatorUrl: string;
  /** The public listener's own local address, as bound; absent while the public listener is off. */
  publicUrl?: string;
}

export interface StartHook<C extends BaseStartHookContext = BaseStartHookContext> {
  /** Names the hook in a start failure. */
  name: string;
  start(ctx: C): Promise<void>;
  stop(): Promise<void>;
}
