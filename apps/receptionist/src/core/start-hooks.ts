// What runs at `cardea start` after the listeners are up (S1.77). The list is static: a story adds
// one line to `startHooks`; nothing is discovered or loaded by name (B4.14). Hooks start in list
// order and stop in reverse order.
import type { Logger } from '../log/logger.js';
import type { RouteBindings } from '../public/binding.js';
import type { HomePath } from '../store/slug.js';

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
}

export interface StartHook {
  /** Names the hook in a start failure. */
  name: string;
  start(ctx: StartHookContext): Promise<void>;
  stop(): Promise<void>;
}

/**
 * The hooks of this build, in start order. The public-address hook (`tunnel/start-hook.ts`), the
 * phone channel and LiveKit each add one line here in their own story. Local voice
 * (`channels/local/voice-start-hook.ts`) joins once the composition root opens receptionists with
 * their hosts; `cardea talk --voice` runs it meanwhile.
 */
export const startHooks: readonly StartHook[] = Object.freeze([]);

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
