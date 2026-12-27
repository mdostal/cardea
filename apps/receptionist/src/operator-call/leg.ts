// What the phone channel and the calls to the operator (service.ts) say to each other (PANT-3665, D141). Types only:
// an adapter never reaches the store the calls are written down in.
import type { ContactRef, SttAdapter, TtsAdapter } from '@cardea/conversation';
import type { CarrierSpeechRuntime } from '../adapters/voice-runtime/carrier-speech/runtime.js';
import type { ConversationHost } from '../contracts/index.js';

/** One post of the phone company about the call, already signed and read. */
export interface OperatorCallEvent {
  kind: 'answer' | 'code' | 'machine' | 'end';
  from: string;
  to: string;
  request: string;
  leg: string;
  digits: string;
}

/** What holds the talk once the code was right. */
export interface OperatorLeg {
  contact: ContactRef;
  greeting: string;
  host: ConversationHost;
  runtime: CarrierSpeechRuntime;
  stt(): Promise<SttAdapter | undefined>;
  tts(): Promise<TtsAdapter | undefined>;
  /** The talk is over, however it ended. */
  ended(): void;
}

export type OperatorCallStep =
  { do: 'ask'; line: string } | { do: 'say'; line: string } | { do: 'talk'; leg: OperatorLeg } | { do: 'hangup' };

/** The phone channel's side of the calls to the operator. */
export interface OperatorCallPort {
  event(event: OperatorCallEvent): Promise<OperatorCallStep>;
}
