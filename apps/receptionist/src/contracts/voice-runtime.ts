// Voice runtime contracts (s1-contracts, D29): a runtime wraps a speech
// framework (carrier speech, LiveKit Agents, Pipecat); the engine stays the
// brain and the runtime only moves speech to and from a `LiveConversation`.
// A speech-to-speech runtime (PANT-2920, proposed D82) is the one exception:
// its model hears and speaks itself, so it drives the conversation's realtime
// governor instead of the turn handler, and the governor holds D38 in code.
// This file is frozen: `test/contracts/frozen/voice-runtime.txt`.
import type { ContactRef, VoiceRuntimeContract } from '@cardea/conversation';
import type { LiveConversation } from './channel.js';

/** What a runtime can do; core reads these before offering warm transfer or recording. */
export interface RuntimeCapabilities {
  warmTransfer: boolean;
  audioRecording: boolean;
  bargeIn: boolean;
  textOnlyTurns: boolean;
  /**
   * The runtime can speak a line outside a model turn (`speak`). Without it an operator can neither
   * say a line nor take the conversation (ui-takeover-ops).
   */
  operatorSpeech: boolean;
  /**
   * The runtime's model hears the caller and speaks its own replies (Gemini Live). Such a runtime
   * never calls `handler`: it drives `LiveConversation.realtime`, reports every transcript piece,
   * function call and usage there, and plays no audio the governor has not allowed. It is attached
   * only to a conversation that has a governor.
   */
  speechToSpeech: boolean;
}

/** What a runtime reports about a session. `heardText` is what the caller said: untrusted data. */
export type RuntimeEvent =
  | { type: 'speech'; speaker: 'agent' | 'caller' | 'none' }
  | { type: 'first_audio'; atMs: number }
  | { type: 'barge_in'; heardText?: string }
  | { type: 'silence'; ms: number }
  | { type: 'ended'; by: 'caller' | 'engine' | 'carrier' | 'error' };

/**
 * A voice runtime adapter. `terminate` is the kill path (B4.32): idempotent,
 * cuts audio at once and resolves within 500 ms. `dispose` drains live
 * sessions first.
 */
export interface VoiceRuntimeAdapter extends VoiceRuntimeContract {
  readonly runtimeId: string;
  readonly capabilities: RuntimeCapabilities;
  attach(s: {
    sessionId: string;
    contact: ContactRef;
    conversation: LiveConversation;
    onEvent(e: RuntimeEvent): void;
  }): Promise<void>;
  /** Speaks a line on a live session now, outside a model turn. Present when `operatorSpeech` is true; rejects when the session is not live. */
  speak?(sessionId: string, text: string): Promise<void>;
  dispose(): Promise<void>;
}
