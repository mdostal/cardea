// The Transport port: how frames reach and leave a session. Types only; the
// engine imports no `node:` module here, and an implementation needs only web
// globals (an async generator and an AbortController).
import type { TerminateOptions } from './voice-runtime.js';

/**
 * A bidirectional frame stream for one session.
 *
 * `terminate` is the kill path (B4.32): it is idempotent, cuts audio at once,
 * may speak one short line first, and completes within 500 ms.
 */
export interface Transport {
  readonly inbound: AsyncIterable<Uint8Array>;
  send(frame: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** Aborts when the session ends, from either side. */
  readonly signal: AbortSignal;
  terminate(sessionId: string, reasonCode: string, opts?: TerminateOptions): Promise<void>;
}
