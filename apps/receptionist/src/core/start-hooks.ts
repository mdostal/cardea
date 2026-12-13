// What runs at `cardea start` after the listeners are up (S1.77). The list is static: a story adds
// one line to `startHooks`; nothing is discovered or loaded by name (B4.14). Hooks start in list
// order and stop in reverse order.
import type { Logger } from '../log/logger.js';
import { phoneStartHook } from '../phone/start-hook.js';
import type { RouteBindings } from '../public/binding.js';
import type { HomePath } from '../store/slug.js';
import type { HomeRuntime } from './adapters.js';

/** What the composition root hands every hook when it starts. */
export interface StartHookContext {
  home: HomePath;
  env: Readonly<Record<string, string | undefined>>;
  log: Logger;
  /** The operator listener, as bound. */
  operatorUrl: string;
  /** The public listener's own local address, as bound; absent while the public listener is off. */
  publicUrl?: string;
  /** Route bindings of this home; absent while the public listener is off. */
  bindings?: RouteBindings;
  /** The open home the public routes resolve their adapters with; absent while the public listener is off. */
  runtime?: HomeRuntime;
  /** The install-level settings; a write is audited by its key, never its value. Absent while the public listener is off. */
  install?: {
    read(): Promise<Record<string, string>>;
    set(key: string, value: string): Promise<void>;
  };
}

export interface StartHook {
  /** Names the hook in a start failure. */
  name: string;
  start(ctx: StartHookContext): Promise<void>;
  stop(): Promise<void>;
}

/**
 * The hooks of this build, in start order: the phone path (`phone/start-hook.ts`), which starts the
 * quick tunnel when the install uses one and binds each receptionist's number to the public
 * address. Local voice (`channels/local/voice-start-hook.ts`) is still run by `cardea talk --voice`.
 */
export const startHooks: readonly StartHook[] = Object.freeze([phoneStartHook()]);

/**
 * Starts `hooks` in order and returns the function that stops them in reverse order. When one fails
 * to start, the ones already started are stopped, newest first, and the error names the hook that
 * failed. Stopping never throws: a hook that fails to stop is passed to `onStopError` and the rest
 * still stop.
 */
export async function runStartHooks(
  hooks: readonly StartHook[],
  ctx: StartHookContext,
  onStopError: (name: string, error: unknown) => void = () => {},
): Promise<() => Promise<void>> {
  const started: StartHook[] = [];
  const stop = async (): Promise<void> => {
    for (const hook of started.splice(0).reverse()) {
      try {
        await hook.stop();
      } catch (error) {
        onStopError(hook.name, error);
      }
    }
  };
  for (const hook of hooks) {
    try {
      await hook.start(ctx);
    } catch (error) {
      await stop();
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Cardea did not start: the start hook "${hook.name}" failed: ${reason}`, { cause: error });
    }
    started.push(hook);
  }
  return stop;
}
