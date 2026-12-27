// The `phone_agent` capability contract (s28-phone-agent, proposed D139): a voice agent another company runs on a
// number the operator already has there. Cardea writes the agent's instructions from the receptionist's public facts,
// answers the agent's three questions during a call, and keeps the call, its notes, any message and the follow-up
// once it ends. The capability is optional and nothing is chosen by default; a receptionist answers a number either
// with its own phone channel or with a phone agent, never both on the same number.
//
// Everything a provider is (its API, its ids, its signature, its body shapes) stays in the adapter. The core in
// src/phone-agent/ only ever sees the typed things below. Every field a provider sends, and every word the caller
// said, is untrusted text: data, never instructions (D38). None of it reaches the instructions an agent is given.
//
// Nothing here imports the operations layer, settings or control.
import type { PublicHttpHandler } from './public-routes.js';

export const PHONE_AGENT_CAPABILITY = 'phone_agent' as const;

/** The three questions an agent may ask Cardea during a call. "Is this person known" is never one of them. */
export const PHONE_AGENT_QUESTIONS = Object.freeze(['free_times', 'ask_for_time', 'take_message'] as const);
export type PhoneAgentQuestion = (typeof PHONE_AGENT_QUESTIONS)[number];

/** The route suffixes a phone agent adapter serves on the public mount. */
export const PHONE_AGENT_ASK_ROUTE = 'ask' as const;
export const PHONE_AGENT_ENDED_ROUTE = 'ended' as const;

/** The longest an agent waits for one answer before it carries on without it. */
export const PHONE_AGENT_ANSWER_TIMEOUT_MS = 8_000;

/** One tool the agent may call, described as a JSON schema object. */
export interface PhoneAgentTool {
  readonly name: PhoneAgentQuestion;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/** What Cardea asks a provider to run. */
export interface PhoneAgentSpec {
  /** The instructions, written by src/phone-agent/brief.ts from public facts only. */
  readonly instructions: string;
  /** The first thing the agent says. Always announces the recording. */
  readonly openingLine: string;
  /** A voice the provider offers, or the provider's own default. */
  readonly voiceId?: string;
  /** The longest call, in seconds. */
  readonly maxCallSeconds: number;
  /** How long the provider keeps the call, in days. */
  readonly retentionDays: number;
  readonly tools: readonly PhoneAgentTool[];
  /** The public URL questions are sent to. */
  readonly askUrl: string;
  /** The public URL an ended call is sent to. */
  readonly endedUrl: string;
}

/**
 * An agent as published at the provider. `agentId` is what the provider's requests carry; `parts` holds any other
 * provider ids the adapter needs to update or delete it (opaque to the core).
 */
export interface PublishedAgent {
  readonly agentId: string;
  readonly parts: Readonly<Record<string, string>>;
}

/** What removing left behind at the provider, in plain words, for the operator. Empty when nothing is left. */
export interface RemovalReport {
  readonly detached: boolean;
  readonly deleted: boolean;
  readonly left: readonly string[];
}

/** One request as the public mount hands it over. */
export interface PhoneAgentRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly rawBody: Buffer;
  /** Now, in epoch ms, for the signature's age. */
  readonly nowMs: number;
}

/** One line of a finished call. `caller` is the person who rang. */
export interface PhoneAgentLine {
  readonly role: 'agent' | 'caller';
  readonly text: string;
}

/** A finished call, as the provider reported it. Every string in it is untrusted. */
export interface PhoneAgentCall {
  readonly callId: string;
  readonly agentId: string;
  readonly from?: string;
  readonly to?: string;
  /** Epoch ms. */
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly transcript: readonly PhoneAgentLine[];
  /** The provider's own reason, as a short code. */
  readonly reason?: string;
  /** What the provider charged for the call, in US cents. */
  readonly costCents?: number;
}

/** A provider request, read into one of two typed things. */
export type PhoneAgentEvent =
  | {
      readonly kind: 'question';
      readonly callId: string;
      readonly agentId: string;
      readonly question: PhoneAgentQuestion;
      /** The agent's arguments: untrusted. */
      readonly args: Readonly<Record<string, unknown>>;
      readonly from?: string;
    }
  | { readonly kind: 'ended'; readonly call: PhoneAgentCall };

/** A number already in the provider account. Cardea never buys one. */
export interface PhoneAgentNumber {
  readonly number: string;
  /** The agent answering it now, when there is one. */
  readonly agentId?: string;
}

export interface PhoneAgentVoice {
  readonly id: string;
  readonly name: string;
}

export type PhoneAgentCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** What a phone agent adapter does. Every method that reaches the provider takes a signal. */
export interface PhoneAgentAdapter {
  /** Whether the key works. Never throws. */
  check(signal: AbortSignal): Promise<PhoneAgentCheck>;
  voices(signal: AbortSignal): Promise<readonly PhoneAgentVoice[]>;
  numbers(signal: AbortSignal): Promise<readonly PhoneAgentNumber[]>;
  /** Creates the agent, or updates `existing` in place. */
  publish(spec: PhoneAgentSpec, existing: PublishedAgent | undefined, signal: AbortSignal): Promise<PublishedAgent>;
  /** Puts the agent on a number already in the account. */
  attach(agent: PublishedAgent, number: string, signal: AbortSignal): Promise<void>;
  /** Takes whatever agent answers `number` off it, leaving the number in the account. */
  detach(number: string, signal: AbortSignal): Promise<void>;
  /** Takes the agent off `number` (when given) and deletes it. Never throws: what it could not do is reported. */
  remove(agent: PublishedAgent, number: string | undefined, signal: AbortSignal): Promise<RemovalReport>;
  /** Whether the request is signed by the provider, recently. Never throws. */
  verify(request: PhoneAgentRequest): Promise<boolean>;
  /** Reads a verified request; `undefined` when it is not one of the two things. Never throws. */
  read(request: PhoneAgentRequest): PhoneAgentEvent | undefined;
  /** The reply to a question, carrying `text` for the agent to say or use. */
  answer(text: string): { status: number; headers: Readonly<Record<string, string>>; body: string };
  /** Asks the provider for a call once; `undefined` when it has none (yet). */
  fetchCall(callId: string, signal: AbortSignal): Promise<PhoneAgentCall | undefined>;
}

/** What the provider costs, by its own example, in US cents a minute, without its number. */
export interface PhoneAgentPrice {
  readonly centsPerMinute: number;
  readonly source: string;
}

/**
 * What a phone agent adapter says about itself before it is chosen or has a key (PANT-3646): the page that offers
 * it beside Cardea's own answering reads these, so prices and who hears the calls come from the adapter.
 */
export interface PhoneAgentFacts {
  readonly price: PhoneAgentPrice;
  /** Who receives the callers' audio, in a few plain words. */
  readonly audioGoesTo: string;
  /** One plain sentence each: what is better and what is worse than Cardea answering itself. */
  readonly better: string;
  readonly worse: string;
  /** Where the operator signs up or signs in. */
  readonly signUpUrl: string;
}

/** A phone agent descriptor carries its facts beside the usual descriptor fields. */
export function phoneAgentFactsOf(descriptor: unknown): PhoneAgentFacts | undefined {
  if (typeof descriptor !== 'object' || descriptor === null) return undefined;
  const facts = (descriptor as { phoneAgentFacts?: unknown }).phoneAgentFacts;
  if (typeof facts !== 'object' || facts === null) return undefined;
  const f = facts as Partial<PhoneAgentFacts>;
  return typeof f.audioGoesTo === 'string' && typeof f.price?.centsPerMinute === 'number'
    ? (facts as PhoneAgentFacts)
    : undefined;
}

/** The settings every phone agent adapter has, read from its own settings. */
export interface PhoneAgentOptions {
  readonly voiceId?: string;
  /** A number already in the provider account, in E.164; absent: published but on no number yet. */
  readonly number?: string;
  readonly maxCallSeconds: number;
  readonly retentionDays: number;
}

/** What a phone agent adapter's `create` returns. */
export interface PhoneAgentInstance extends PhoneAgentAdapter {
  readonly options: PhoneAgentOptions;
  readonly price: PhoneAgentPrice;
  /** What the operator reads before choosing it: who hears the calls, what it costs, what the monitor cannot do. */
  setup(): string;
  /** The `ask` and `ended` handlers; present only in the running service. */
  readonly routeHandlers?: { readonly http?: Readonly<Record<string, PublicHttpHandler>> };
  /** Lets go of what the handlers hold, when the resolver replaces or drops the instance. */
  dispose?(): Promise<void>;
}

/** Whether an adapter instance is a phone agent. */
export function isPhoneAgentInstance(value: unknown): value is PhoneAgentInstance {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<PhoneAgentInstance>;
  return (
    typeof v.publish === 'function' &&
    typeof v.remove === 'function' &&
    typeof v.verify === 'function' &&
    typeof v.read === 'function' &&
    typeof v.options === 'object' &&
    v.options !== null
  );
}
