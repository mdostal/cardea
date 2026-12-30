// `fetch` that keeps a connection to a provider open between two turns of a call (PANT-4120). Node's own closes one
// after four idle seconds, which is shorter than most callers speak, so nearly every turn paid for a new connection to
// the model and to the voice. Node gives no public way to set that, so this asks for the dispatcher `fetch` already
// uses to be made once more with a longer wait; where that is not possible, `fetch` works as it always has.

/** Shorter than any large provider keeps an idle connection, so a request does not meet one that was just closed. */
export const KEPT_OPEN_MS = 30_000;

const NODE_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

type Dispatcher = object;
let kept: Dispatcher | undefined;

function keptOpen(): Dispatcher | undefined {
  if (kept !== undefined) return kept;
  const own = (globalThis as unknown as Record<symbol, unknown>)[NODE_DISPATCHER];
  // It is there once something was fetched. Only a plain agent is made again: a proxy the operator set up stays.
  if (typeof own !== 'object' || own === null || own.constructor.name !== 'Agent') return undefined;
  const Agent = own.constructor as new (opts: { keepAliveTimeout: number }) => Dispatcher;
  try {
    kept = new Agent({ keepAliveTimeout: KEPT_OPEN_MS });
  } catch {
    return undefined;
  }
  return kept;
}

/** `fetch`, on connections that stay open for `KEPT_OPEN_MS`. */
export const keptFetch: typeof fetch = (input, init) => {
  const dispatcher = keptOpen();
  return globalThis.fetch(input, dispatcher === undefined ? init : ({ ...init, dispatcher } as RequestInit));
};
