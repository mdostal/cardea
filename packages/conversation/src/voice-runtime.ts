// The reserved `voice_runtime` contract type (D29, D42). The runtimes
// themselves (Pipecat, LiveKit Agents) are adapters in the next epic; this
// fixes the kill path they must provide.

/** Options for the kill path: one short line may be spoken before the cut. */
export interface TerminateOptions {
  speak?: string;
}

/**
 * The reserved contract a `voice_runtime` adapter implements. `terminate` is
 * the kill path (B4.32): idempotent (a second call resolves with no second
 * effect), cuts audio at once and completes within 500 ms.
 */
export interface VoiceRuntimeContract {
  terminate(sessionId: string, reasonCode: string, opts?: TerminateOptions): Promise<void>;
}

/** The time `terminate` must complete within, in milliseconds. */
export const TERMINATE_DEADLINE_MS = 500;
