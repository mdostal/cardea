// The conversation host (s1-console-channel, D34): the one place a channel
// session becomes an engine conversation. Every channel and voice runtime
// calls it, so the console, phone and local voice paths share one set of
// limits, one gate and one guard. It holds no channel code: a channel reads
// and writes its own medium and hands the host turns and an `EndHow`.
//
// It builds each session's engine configuration (screening policy, mode,
// guard, monitor, fixed lines; the guard and the monitor are s1-safety-minimum's,
// from src/safety/factories.ts) and runs it through s1-call-outcomes'
// `createCallHost`, which owns finishing: the one `CallOutcome`, the summary,
// the message record, memory and the outcome sink.

import {
  type BrainConfig,
  type Clock,
  type ContactRef,
  type ContentPart,
  type ConversationLimits,
  type ConversationMonitor,
  type ConversationState,
  createEarlyModel,
  DECISION_CAPS,
  type DecisionAction,
  type EarlyAsk,
  type ExchangedLine,
  type HistoryMessage,
  hookParts,
  type LlmAdapter,
  LlmError,
  type OutputGuard,
  type OutputGuardOptions,
  type QuietLines,
  type RealtimeCostMapping,
  type ScriptedLines,
  saidGoodbye,
  saidSomething,
  type ThoughtEvent,
  type Turn,
} from '@cardea/conversation';
import type { AccountsProvider } from '../answers/accounts-provider.js';
import { type AnswersProvider, asksForOverview, isShortFollowUp, searchWords } from '../answers/provider.js';
import type { BookingSession } from '../booking/session.js';
import { BOOKED } from '../calls/finish.js';
import { createCallHost, readVisibleCard } from '../calls/host.js';
import type { MemoryCapability } from '../calls/memory-seam.js';
import { withoutNoNumber } from '../calls/message.js';
import { lastConversationText, type RecallDeps, type RecallHook, startRecall } from '../calls/recall.js';
import type { MessageAfterForward, TriedAssistant } from '../contracts/channel.js';
import {
  type ConversationHost,
  type EndHow,
  type EnquiryKind,
  type LiveConversation,
  NEVER_SILENT_LINES,
  type OutcomeSink,
  type ScreeningConfig,
  WAIT_LINES,
} from '../contracts/index.js';
import type { InboundRoute } from '../contracts/recipient.js';
import { beginIntake, type IntakeRun } from '../intake/host.js';
import { askedForContact, CONTACT_ASKED_NOTICE, withoutRepeatedOffer } from '../meetings/behaviour/turns.js';
import type { RecipientIdentity, SessionPolicy } from '../policy/index.js';
import type { HostRecording } from '../recording/host.js';
import {
  type AnsweringRules,
  answerKind,
  answersQuestion,
  asksWhatYouDo,
  createAskedTracker,
  createScreeningPolicy,
  deskNotice,
  isStated,
  knownFromCard,
  type NameAnswer,
  type ScreeningPolicyHandle,
  sanitiseFacts,
  speechHold,
  speechRulesText,
} from '../screening/index.js';
import {
  type KnownTies,
  ONLY_FOR_US_LINE,
  saysNothing,
  tieHold,
  withoutInventedTies,
} from '../screening/invented-ties.js';
import { isOwnName, ownNames } from '../screening/own-names.js';
import { ownNumber, pointsAtOwnNumber } from '../screening/own-number.js';
import { type PartnerTurnState, partnerTurn } from '../screening/partner-turn.js';
import { newSellerTurnState, type SellerTurnState, sellerTurn } from '../screening/seller-turn.js';
import { leftSomething } from '../screening/something-left.js';
import {
  fallbackQuestion,
  HELD_TURNS_MAX,
  linesOfTranscript,
  notTakenNote,
  type TalkState,
  talkHold,
  talkNotice,
  talkState,
  withoutOffers,
} from '../screening/talk-first.js';
import { SOMEBODY } from '../store/answers-for.js';
import { behaviourOf, type ReceptionistTypeId } from '../types/behaviour.js';
import type { ElevationFilter } from './elevation-filter.js';
import type { PairingFilter } from './pairing-filter.js';
import { realtimeTurnText, tapRealtime } from './realtime-taps.js';

/** The name, company and reason a caller gave, from the screening facts; untrusted data for the whisper. */
export function callerStated(facts: Readonly<Record<string, string>>): {
  name?: string;
  company?: string;
  reason?: string;
} {
  const pick = (...keys: string[]) => keys.map((key) => facts[key]?.trim()).find((value) => value);
  const name = pick('name', 'caller_name');
  const company = pick('company', 'organisation', 'organization');
  const reason = pick('reason', 'topic', 'purpose');
  return {
    ...(name === undefined ? {} : { name }),
    ...(company === undefined ? {} : { company }),
    ...(reason === undefined ? {} : { reason }),
  };
}

export type HostMode = 'screen' | 'message_only';

/** How long the brain's own search of earlier conversations may take: it runs in the background. */
export const BRAIN_RECALL_WAIT_MS = 2000;

/** What a guard or monitor factory knows about the session it serves. */
export interface HostSessionInfo {
  readonly judgement?: ReadonlySet<string>;
  /** The public knowledge the current turn was given, which a reply may repeat even where the rules hold it too. */
  readonly sayable?: () => readonly string[];
  /** What the caller said so far; a figure of theirs may be said back as theirs (PANT-3530). */
  readonly partySaid?: () => readonly string[];
  sessionId: string;
  contact: ContactRef;
  mode: HostMode;
  /** The session's rules text, which no reply may repeat. */
  rulesText: string;
  /** The other rules texts the conversation may change to while it runs; no reply may repeat those either. */
  otherRulesTexts?: readonly string[];
  /** The receptionist's screening config as loaded for this session, targets included whatever the mode. */
  config: ScreeningConfig;
  /** Phrases the operator never wants said (`response_rules.answers.never_say`). */
  neverSay: readonly string[];
  /** This session's own limits and refusal line, where they are not the host's (a setup interview). */
  limits?: ConversationLimits;
  refusal?: string;
}

/** Everything the host needs; each session reads the config and builds its policy afresh. */
export interface ConversationHostDeps {
  /**
   * The receptionist's screening config: target ids and labels only. `contact` is who the conversation is with,
   * so a role with several assistants gives the same person the same one (PANT-3359).
   */
  loadConfig(ctx?: { contact: ContactRef; trying?: TriedAssistant }): Promise<ScreeningConfig>;
  /**
   * The goodbye said when an ending reply has no words (PANT-3754): a meeting's thanks nobody for calling. Absent:
   * `NEVER_SILENT_LINES.farewell`.
   */
  farewell?: string;
  llm(): Promise<LlmAdapter>;
  /** The model for the post-call summary; defaults to none, which gives the template summary. */
  summaryLlm?(): Promise<LlmAdapter>;
  recordSummary?: import('../calls/finish.js').FinishDeps['recordSummary'];
  /**
   * The background brain as stored now (PANT-2904): its model and budget, or undefined while it is
   * off. Read once per conversation. Not used on a speech-to-speech path, which has no turn loop.
   */
  brain?(): Promise<Pick<BrainConfig, 'llm' | 'timeoutMs' | 'maxThoughts'> | undefined>;
  /** Told of each change to a thought of a conversation's brain; its text is untrusted. */
  onThought?(sessionId: string, event: ThoughtEvent): void;
  /** Builds the screening policy from a config; defaults to `createScreeningPolicy`. */
  policy?: (config: ScreeningConfig, answering?: AnsweringRules) => ScreeningPolicyHandle;
  /**
   * Answers from the receptionist's public knowledge (src/answers/provider.ts). Absent, or with
   * answering off as the session starts, no knowledge enters the conversation. A session that only
   * takes a message answers nothing.
   */
  answers?: AnswersProvider;
  /** Per-caller account answers provider (src/answers/accounts-provider.ts) for `internal-call-centre`. */
  accounts?: AccountsProvider;
  /** Returns the receptionist's type id; consulted via `behaviourOf` to decide knowledge behaviour. */
  receptionistType?(): Promise<ReceptionistTypeId>;
  /** `memory.mention_first` as stored now: whether it may speak of an earlier conversation first. Absent: it waits. */
  mentionFirst?(): Promise<boolean>;
  /**
   * `speech.early_answer` as stored now (PANT-3435): whether a turn may start the model on the words heard
   * so far while the end of the turn is still being decided. Absent, or failing: off. Never on a Live session.
   */
  earlyAnswer?(): Promise<boolean>;
  /** The channel's voice makes the first sentence of a reply while the rest is still written (PANT-4120). Absent: no. */
  wordsAhead?: boolean;
  /** The receptionist's memory; the engine reads it, only `finish` writes. */
  memory?: MemoryCapability;
  /** Receptionist id, used to filter install memory when `callers.shared_memory` is off. */
  receptionistId?: string;
  /** Returns whether `callers.shared_memory` is enabled (default true per D58). */
  sharedMemory?: () => Promise<boolean>;
  /** The search through a caller's earlier conversations, asked before each turn (calls/recall.ts). Absent: none. */
  recall?: RecallDeps;
  /** A manual channel may supply its own thread history in place of private recall. */
  threadHistory?: RecallHook;
  /** What code found out about a time they asked for without a day (s46-free-day), in our words; not on a live line. */
  freeDay?(contactId: string, words: string): Promise<string | undefined>;
  clock: Clock;
  newId(): string;
  outcomeSink: OutcomeSink;
  /** The output guard for a session; `createSafetyFactories` (src/safety/factories.ts) builds the real one. */
  guardFactory(info: HostSessionInfo): OutputGuard;
  /**
   * The monitor for a session. Required: no conversation runs unwatched, and
   * a factory that throws refuses the session before it starts.
   */
  monitorFactory(info: HostSessionInfo): ConversationMonitor;
  /**
   * Set when the path's voice runtime is speech-to-speech (PANT-2921): every session then runs on the
   * engine's realtime governor, with the runtime's cost mapping and the guard's options, and its
   * model is set up with the session's rules text (the persona and flair are fenced inside it).
   */
  realtime?: {
    costMapping: RealtimeCostMapping;
    guardOptions(info: HostSessionInfo): Omit<OutputGuardOptions, 'lines'>;
  };
  limits: ConversationLimits;
  /**
   * The receptionist's recording (s1-recording-minimum): the default decides how each session is
   * recorded, a caller's request to stop is detected on every party turn before the model sees it,
   * and a receptionist whose recording question is unanswered gets no session. Absent, nothing is
   * recorded or kept by this host.
   */
  recording?: HostRecording;
  /**
   * Wraps each session's engine conversation before the recording does (ui-takeover-ops): what the
   * caller says while an operator answers is then still heard, transcribed and read for a request to
   * stop recording.
   */
  wrapEngine?(host: ConversationHost): ConversationHost;
  /** Opens a setup interview (S16-09) by its name; absent where a path runs none. */
  intake?(info: { name: string; sessionId: string; contact: ContactRef }): Promise<IntakeRun>;
  onSignal?(sessionId: string, signal: 'refused' | 'ask_again' | 'booked'): void;
  /** Optional booking session factory for offering free times and booking on a call or chat. */
  booking?(info: {
    contact: ContactRef;
    sessionId: string;
    /** `message_only` books too: a caller nobody could be reached for may still pick a time (PANT-3738). */
    mode: HostMode;
    calendarPolicy?: SessionPolicy;
  }): Promise<BookingSession | undefined>;
  /**
   * The calendar policy's side of a session (S13.5): the recipient's booking tier, decided once as the session
   * starts from the identity the channel vouches for, wraps the output guard with the leak guard and may tell the
   * model the one booking page this recipient may be given. Absent, or resolving to undefined, no policy applies;
   * a policy that cannot be read refuses the session (fail closed).
   */
  calendarPolicy?(info: {
    sessionId: string;
    contact: ContactRef;
    identity?: RecipientIdentity;
  }): Promise<SessionPolicy | undefined>;
  /**
   * The keypad side of linking a chat account to a phone (channels/pairing-filter.ts), for a session on a
   * call. It sits between the recording and the conversation: what it says is in the transcript, and
   * what it holds reaches neither the model nor the engine.
   */
  pairing?(session: { sessionId: string; contact: ContactRef; live: LiveConversation }): PairingFilter;
  /**
   * The seller state of a session whose config has `sellers` (screening/seller-turn.ts); a fresh one
   * per session by default. A channel whose thread spans sessions supplies its own, seeded with the
   * replies already kept.
   */
  sellerState?(): SellerTurnState;
  /** Whether the seller limits hold right now (a meeting where it is a guest: no); always, by default. */
  sellersActive?(): boolean;
  /**
   * Files what a heard-out seller or would-be partner left (PANT-3540): a draft contact and a held ask for one
   * page. Called once the conversation is written, only when one was heard out.
   */
  heardOut?(
    heard: import('../calls/hear-out-intake.js').HeardOut,
    /** `onePager`: they were asked for a one-page summary (`house_rules.ask_one_pager`). */
    call: { sessionId: string; contactId: string; endedAt: string; onePager: boolean },
  ): Promise<void>;
  /**
   * Hears the seller and partner state of each session under `sellers.handling: decline` as it starts; the objects
   * change as the conversation goes on, so what they hold when it ends says who it was with (the one-pager after a
   * call, PANT-3530). Not called when sellers are heard out (`heardOut` files those) or sent through, so one call
   * never files two contacts or holds two emails.
   */
  turnStates?(sessionId: string, states: { seller?: SellerTurnState; partner?: PartnerTurnState }): void;
  /**
   * In-call passphrase unlock and re-lock filter (PANT-2677, D94): checks a passphrase outside the
   * model, unlocks only the contact's own records, and re-locks when anyone else joins. Never built on
   * a speech-to-speech path: there the model hears the phrase before any filter could.
   */
  elevation?(session: {
    sessionId: string;
    contact: ContactRef;
    internalCall?: boolean;
  }): Promise<ElevationFilter | undefined> | ElevationFilter | undefined;
}

/** A `LiveConversation` as the host builds it: the contact, the mode and the opening line are always set. */
export interface HostedConversation extends LiveConversation {
  readonly contact: ContactRef;
  readonly mode: HostMode;
  readonly openingLine: string;
  /** In a setup interview: names spelled right, for the speech recognition to expect. */
  readonly names?: readonly string[];
  /** True while the session has unlocked the contact's own records (D94). */
  isElevated?(): boolean;
  /** A speech-to-speech session's instructions: the session's rules text. */
  readonly realtimeInstructions?: string;
}

export interface HostedConversationHost extends ConversationHost {
  begin(init: {
    channelSessionRef: string;
    contact: ContactRef;
    mode?: HostMode;
    /** What the caller stated earlier on the same call (PANT-3738); see `ConversationHost.begin`. */
    stated?: Readonly<Record<string, string>>;
    /** The first line as the channel says it itself (PANT-4151); it is the one kept and told to the model. */
    opened?: string | undefined;
    /** The channel keeps its opening itself, as it says it (PANT-4927); see `ConversationHost.begin`. */
    saysOpening?: boolean;
    /** The number the call came from, null when it is withheld (PANT-4152); see `ConversationHost.begin`. */
    callingFrom?: string | null | undefined;
    internalCall?: boolean;
    /** Who the replies go to, as the channel verified them (a mail From with its DMARC result); absent: unknown. */
    identity?: RecipientIdentity;
    /** How inbound triage routed the message the session opened on (PANT-2985); absent on a call. */
    inbound?: InboundRoute;
    /** Holds a setup interview of this name in place of a call (S16-09). */
    intake?: string;
    /** Answers as this unsaved assistant (PANT-3532). */
    trying?: TriedAssistant;
    /** The signed-in operator tries it out on the Talk page: it answers although answering callers is still off. */
    practice?: boolean;
  }): Promise<HostedConversation>;
}

/** What the other party said this turn, read for what code decides; it is never copied into a notice. */
const partyText = (turn: Turn): string =>
  turn.parts.map((part) => (part.type === 'text' && part.origin === 'party' ? part.text : '')).join(' ');

/** The one more ask for a way back, when a message holds none (PANT-3423). */
const ASK_FOR_CONTACT = 'Before I pass this on, what is the best number or email to reach you on?';
/** The same when the call came with a number: it is offered, not read out (D157), and stands when they name no other. */
const OFFER_THEIR_NUMBER =
  'Before I pass this on, is the number you are calling from the best one to reach you on, or is there a better one?';

/** Whether the receptionist's last line asked how the caller can be reached ("how can they reach you?"). */
function askedHowToReach(history: readonly { role: string; text: string }[]): boolean {
  const last = history.findLast((line) => line.role === 'assistant');
  return last !== undefined && CONTACT_QUESTION.test(last.text);
}
/** Whether nobody has asked them so far, which a message waits for (PANT-3537). */
const neverAskedHowToReach = (history: readonly { role: string; text: string }[]): boolean =>
  !history.some((line) => line.role === 'assistant' && CONTACT_QUESTION.test(line.text));
const CONTACT_QUESTION = /\b(?:reach (?:you|them)|(?:phone )?number|e-?mail|contact (?:you|details))\b/i;

/** Whether any of `values` holds an email address or a phone number, or points at the number they call from. */
function reachable(values: readonly string[]): boolean {
  return values.some(
    (value) =>
      pointsAtOwnNumber(value) || /[^\s@]+@[^\s@]+\.[^\s@]+/.test(value) || (value.match(/\d/g)?.length ?? 0) >= 7,
  );
}

const wordsOf = (said: readonly string[]): string => said.join(' ').replace(/\s+/g, ' ').trim();

/** The same as `finishCall` asks for it, with whether the number is only the line's. */
export function wayBackFrom(from: string | null | undefined, said: () => readonly string[]) {
  return (message: MessageAfterForward): { message: MessageAfterForward; lineNumber: boolean } => {
    const complete = withWayBack(message, said(), from);
    return {
      message: complete,
      lineNumber: complete.callbackNumber !== message.callbackNumber && complete.callbackNumber === from,
    };
  };
}

/** In the note of a message nobody read back to them (PANT-4295). */
export const UNCONFIRMED_NOTE = 'They were not asked to confirm this.';
/** In the note of a caller who went on after recording stopped. */
export const NOT_KEPT_NOTE = 'Recording was stopped, so what they said after that is not kept.';

const howItEnded = (how: EndHow | undefined): string => {
  if (how?.by === 'caller_hung_up') return 'They hung up after saying';
  if (how?.by === 'our_failure') return 'The call broke off after they said';
  return how?.by === 'forward_result' ? 'Nobody took the call after they said' : 'They said';
};

/** The most of their words a note keeps: the last ones. */
const WORDS_MAX = 1000;
/** The start of what they stated a field keeps. */
const short = (text: string): string =>
  text.length > DECISION_CAPS.messageField ? `${text.slice(0, DECISION_CAPS.messageField - 1)}…` : text;

/**
 * What a phone caller leaves the operator, whoever ended the call (PANT-4295): the message that was taken, if one was,
 * what they stated, the way back, and always their own words. Undefined when no message was taken and they said nothing
 * but a greeting, a goodbye or that they had the wrong number.
 */
export function leftBehindBy(input: {
  message?: MessageAfterForward | undefined;
  said: readonly string[];
  /** Those of `said` that may be written down; absent, all. The others were said after recording stopped. */
  kept?: readonly string[];
  facts: Readonly<Record<string, string>>;
  /** The message was read back to them, or taken in the ordinary way. */
  confirmed?: boolean;
  /** Absent: not over yet. */
  how?: EndHow;
  /** The number the call came from, which will stand in the message when they gave none. */
  from?: string | null | undefined;
}): MessageAfterForward | undefined {
  const { said, facts, how, kept = said } = input;
  const stopped = kept.length < said.length;
  // What a model took after recording stopped may hold what they said after it.
  const message = stopped ? undefined : input.message;
  if (!saidSomething(said)) return message;
  const { name, company, reason } = callerStated(facts);
  const words = wordsOf(kept);
  const phone = contactGiven(kept).phone ?? facts.phone;
  const numbered = phone !== undefined || typeof input.from === 'string';
  const noted = numbered ? withoutNoNumber(message?.note ?? '') : (message?.note ?? '');
  const parts = [
    noted,
    input.confirmed || noted.includes(UNCONFIRMED_NOTE) ? '' : UNCONFIRMED_NOTE,
    message === undefined && company !== undefined ? `${short(company)}.` : '',
    words === '' ? '' : `${howItEnded(how)}: ${words.length > WORDS_MAX ? `…${words.slice(1 - WORDS_MAX)}` : words}`,
    stopped ? NOT_KEPT_NOTE : '',
  ];
  return {
    ...(name === undefined ? {} : { callerName: short(name) }),
    ...(reason === undefined ? {} : { reason: short(reason) }),
    ...(phone === undefined ? {} : { callbackNumber: short(phone) }),
    ...message,
    note: parts.filter((part) => part !== '').join(' '),
  };
}

/** In the note of a message nobody can answer: the call came without a number, and they gave none (PANT-4295). */
export const NO_NUMBER_NOTE = 'No number: it was withheld, and they gave none.';

/**
 * The message of a caller who said goodbye or hung up, before anybody could ask how to reach them (PANT-4295): with
 * the number they gave, else the one the call came from, else a word that there is none. `from` is null when it was
 * withheld, and undefined on a channel that has no numbers.
 */
export function withWayBack<M extends MessageAfterForward>(
  message: M,
  said: readonly string[],
  from: string | null | undefined,
): M {
  const gave = contactGiven(said);
  if ((message.callbackNumber?.match(/\d/g)?.length ?? 0) >= 7) return message;
  const number = gave.phone ?? from;
  if (typeof number === 'string') return { ...message, callbackNumber: number.slice(0, DECISION_CAPS.messageField) };
  if (from === undefined || gave.email !== undefined || reachable(said) || message.note?.includes(NO_NUMBER_NOTE))
    return message;
  return { ...message, note: message.note === undefined ? NO_NUMBER_NOTE : `${NO_NUMBER_NOTE} ${message.note}` };
}

const EMAIL_IN = /[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[^\s@<>(),;:"'.!?]+/;
/** A phone number as said: digits with the usual separators, at least seven digits in it, and an extension. */
const PHONE_IN = /\+?\(?\d[\d\s().-]{5,}\d(?:[\s,]*(?:extension|ext\.?|x)\s*\d{1,6}\b)?/gi;
const phoneIn = (text: string): string | undefined =>
  [...text.matchAll(PHONE_IN)].map((match) => match[0].trim()).find((said) => (said.match(/\d/g)?.length ?? 0) >= 7);

/**
 * The number and the email address a caller gave, the last of each, in their own words. A caller who is asked for
 * neither often says them before the put-through; the conversation after it must not lose them (PANT-4102).
 */
export function contactGiven(said: readonly string[]): { phone?: string; email?: string } {
  const phone = said.map(phoneIn).findLast((value) => value !== undefined);
  const email = said.map((text) => EMAIL_IN.exec(text)?.[0]).findLast((value) => value !== undefined);
  return { ...(phone === undefined ? {} : { phone }), ...(email === undefined ? {} : { email }) };
}
/** The last line asked for their message: what to pass on. */
const MESSAGE_QUESTION = /\b(?:message|pass (?:it|that|this) on|let (?:him|her|them) know|tell (?:him|her|them))\b/i;

/**
 * What a turn the model did not answer gave (PANT-3706), read from the caller's own words: an email address or
 * a phone number, kept under the question that asks for it (by id, then by its wording) or as `email` / `phone`,
 * and whether there was something to take down, a contact detail or the message they were asked for.
 */
export function failedTurnOf(
  party: string,
  history: readonly { role: string; text: string }[],
  questions: readonly { id: string; ask?: string }[],
): { facts: Record<string, string>; noted: boolean } {
  const facts: Record<string, string> = {};
  const keyFor = (kind: 'email' | 'phone'): string => {
    const words = kind === 'email' ? /\be-?mail\b/i : /\b(?:phone|number|mobile|cell)\b/i;
    const question =
      questions.find(({ id }) => words.test(id.replace(/_/g, ' '))) ??
      questions.find(({ ask }) => ask !== undefined && words.test(ask));
    return question?.id ?? kind;
  };
  const email = EMAIL_IN.exec(party)?.[0];
  if (email !== undefined) facts[keyFor('email')] = email;
  const phone = phoneIn(party);
  if (phone !== undefined) facts[keyFor('phone')] = phone;
  const last = history.findLast((line) => line.role === 'assistant');
  const message = last !== undefined && MESSAGE_QUESTION.test(last.text) && party.trim().split(/\s+/).length >= 3;
  return { facts, noted: Object.keys(facts).length > 0 || message };
}

const partyLines = (line: { role: string; text: string }): string[] => (line.role === 'party' ? [line.text] : []);

/** Told to the model on the turn the caller says goodbye. */
const GOODBYE_NOTICE =
  'The caller is saying goodbye. Say goodbye in one short sentence and ask nothing, not even how to reach them. If they left something to pass on, take the message now with what you know.';

/** What the model is told when they say goodbye (PANT-4295). */
const leavingNotice = (lines: readonly HistoryMessage[]): string | undefined =>
  saidGoodbye(lines.flatMap(partyLines)) ? GOODBYE_NOTICE : undefined;

/** What a booking needs to know about the caller, also when no screening question asks for it. */
const BOOKING_FACTS = ['name', 'email'] as const;
/** How long a reply waits for free times still being looked up before it goes on without them. */
const BOOKING_LOOKUP_WAIT_MS = 1_000;

/**
 * Said when the model gave no usable answer in time (PANT-3314). It was heard: the line does not claim it
 * misheard, it says the answer was slow.
 */
export const HOST_APOLOGY = 'Sorry, that took me too long. Could you say it once more?';

/**
 * Said when the model gave no usable answer in time on a turn that gave a contact detail or a message
 * (PANT-3706): it was kept, so the caller is not asked for it again.
 */
export const HOST_NOTED = 'Thank you, I have noted that. Is there anything else?';

/** The engine's fixed lines, built from the operator's closing lines; none of them is model-written. */
export function hostScriptedLines(
  config: ScreeningConfig,
  farewell: string = NEVER_SILENT_LINES.farewell,
): ScriptedLines {
  return Object.freeze({
    apology: HOST_APOLOGY,
    noted: HOST_NOTED,
    limit: config.closingLines.limit,
    refusal: 'I cannot help with that, but I can take a message.',
    replyRedirect: 'Sorry, I am repeating myself. Could you put that another way, or shall I take a message?',
    notForwarded: `I cannot put you through right now, but I will take a message for ${config.receptionistName}.`,
    handoff: `I am having trouble right now, so I will take a message for ${config.receptionistName}.`,
    emptyReply: NEVER_SILENT_LINES.empty,
    ungrounded: ONLY_FOR_US_LINE,
    emptyClose: Object.freeze({
      forward: config.closingLines.forwarded,
      take_message: config.closingLines.messageTaken,
      end: farewell,
    }),
  });
}

/** A caller who says nothing for this long is asked whether they are still there (PANT-4143). */
export const QUIET_CHECK_MS = 6_000;
/** Still nothing this long after that ends the call, with words. */
export const QUIET_END_MS = 8_000;

/** Up to this silence limit a conversation is spoken and quick: a phone call or a talk in the page, not a thread or a meeting. */
const SPOKEN_SILENCE_MS = 30_000;

/** The last question of a line, on its own. */
const questionIn = (text: string): string | undefined =>
  text
    .match(/[^.!?]+\?/g)
    ?.at(-1)
    ?.trim();

export const STILL_THERE = 'Hey, are you still there?';
/** A call is never ended for no reason, nor without these words. */
export const QUIET_NOBODY =
  "Sorry, I haven't heard anything. If you aren't coming through, please call back and try again.";
export const QUIET_GOODBYE = `${QUIET_NOBODY} I have kept your message.`;

/** What a caller who went quiet hears: whether they are there, with the question that is open, and then why it ends. */
export function quietLines(config: ScreeningConfig): QuietLines {
  return Object.freeze({
    afterMs: QUIET_CHECK_MS,
    thenMs: QUIET_END_MS,
    line({ history }: Readonly<ConversationState>) {
      const last = history.findLast((line) => line.role === 'assistant')?.text ?? config.greeting;
      const question = questionIn(last);
      return question === undefined || question === STILL_THERE ? STILL_THERE : `${STILL_THERE} ${question}`;
    },
    // PANT-4161.
    goodbye: ({ history }: Readonly<ConversationState>) =>
      leftSomething(history.filter((line) => line.role === 'party').map((line) => line.text))
        ? QUIET_GOODBYE
        : QUIET_NOBODY,
  });
}

/** Everything the receptionist says in the same words in every conversation after its opening line. */
export const fixedLinesOf = (config: ScreeningConfig): readonly string[] => [
  ...Object.values(hostScriptedLines(config)).filter((line): line is string => typeof line === 'string'),
  ...Object.values(config.closingLines),
  ...Object.values(NEVER_SILENT_LINES),
  ...WAIT_LINES,
  STILL_THERE,
  QUIET_GOODBYE,
  QUIET_NOBODY,
];

/** A summary model that always fails, so the summary is the deterministic template. */
const noSummaryModel: LlmAdapter = Object.freeze({
  id: 'llm.none',
  async generate(): Promise<never> {
    throw new LlmError('unavailable', false, 'no summary model');
  },
});

/** The setup for a caller who may only leave a message: a seller among them is declined, and nobody is asked for a page. */
function onlyMessage(config: ScreeningConfig): ScreeningConfig {
  return config.sellers === undefined
    ? config
    : { ...config, sellers: { ...config.sellers, handling: 'decline', askOnePager: false } };
}

export function createConversationHost(deps: ConversationHostDeps): HostedConversationHost {
  const makePolicy = deps.policy ?? createScreeningPolicy;
  /** What came of the message conversation a call went on with after its put-through, by the call. */
  const fallbacks = new Map<string, () => string | undefined>();

  return {
    async begin({
      channelSessionRef,
      contact,
      mode: requestedMode = 'screen',
      internalCall,
      identity,
      inbound,
      intake,
      practice = false,
      trying,
      stated: statedBefore,
      opened,
      saysOpening = false,
      callingFrom,
    }) {
      if (channelSessionRef.length === 0) throw new TypeError('a channel session needs a reference');
      if (intake !== undefined)
        return beginIntake(deps, intake, { channelSessionRef, contact, mode: requestedMode, saysOpening });
      const loaded = await deps.loadConfig({ contact, ...(trying === undefined ? {} : { trying }) });
      // A caller on the operator's never list only leaves a message, before anything else is decided: no forward, no
      // booking, and as a seller or partner nobody hears them out or asks them for a page (PANT-3530).
      const neverThrough = loaded.houseRules?.caller === 'never';
      const config = neverThrough ? onlyMessage(loaded) : loaded;
      const mode: HostMode = neverThrough ? 'message_only' : requestedMode;
      const sessionId = deps.newId();
      const elevation =
        deps.realtime === undefined
          ? await deps.elevation?.({
              sessionId,
              contact,
              ...(internalCall !== undefined ? { internalCall } : {}),
            })
          : undefined;
      // Only the reads of this contact's own records see an unlock (D94); every other read, every action
      // and the conversation's record keep `contact` as the channel set it.
      const recordsContact = (): ContactRef => elevation?.recordsContact() ?? contact;
      // Message-only offers no forward at all: the rules are the no-target variant and the gate knows no target.
      const effective: ScreeningConfig =
        mode === 'message_only' ? Object.freeze({ ...config, forwardTargets: Object.freeze([]) }) : config;
      // What each question asks for (a name, a company, a purpose), for the shape check of its answers.
      const kinds = new Map(effective.questions.map((question) => [question.id, answerKind(question)]));
      const type = deps.receptionistType === undefined ? undefined : await deps.receptionistType();
      const knowledge = type === undefined ? 'public' : behaviourOf(type).knowledge;
      const started = knowledge === 'none' ? undefined : await deps.answers?.atStart({ practice });
      const publicAnswering = mode === 'screen' && knowledge !== 'none' ? started?.answering : undefined;
      const accountsActive =
        mode === 'screen' && knowledge === 'account' && deps.accounts !== undefined
          ? await deps.accounts.isActive()
          : false;
      const answering: AnsweringRules | undefined =
        publicAnswering === undefined && !accountsActive
          ? undefined
          : {
              ...(publicAnswering === undefined ? {} : { whenUnknown: publicAnswering.whenUnknown }),
              ...(accountsActive ? { accounts: true } : {}),
            };
      const judgement = new Set<string>();
      const protect = (text: string) => judgement.add(text);
      let publicTexts: readonly string[] = [];
      const partySaid: string[] = [];
      /** Which of them were said after recording stopped: they go into no record, only a word that they are missing. */
      const unkept = new Set<number>();
      const partySays = (text: string): void => {
        if (recording?.keptLine() === false) unkept.add(partySaid.length);
        partySaid.push(text);
        leftWithoutAsk = false;
      };
      const keptFrom = (from: number): string[] => partySaid.filter((_, at) => at >= from && !unkept.has(at));
      /** `facts`, once recording stopped only those they had stated before that. */
      const factsKept = (facts: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
        unkept.size === 0
          ? facts
          : {
              ...saidFacts,
              ...Object.fromEntries(Object.entries(facts).filter(([, it]) => isStated(it, keptFrom(0)))),
            };
      /** They left without being asked how to reach them, so code completes their message (PANT-4295). */
      let leftWithoutAsk = false;
      /** Up to which of their lines the operator had them; undefined while an operator does. */
      let saidToOperator: number | undefined = 0;
      const own = callingFrom === undefined ? undefined : ownNumber(callingFrom, partySaid);
      /** What they brought is being thought about, and no considered reply was given yet. */
      let weighing = false;
      /** Public entries the deep thinker was given: the front may repeat what its notes take from them. */
      const brainTexts = new Set<string>();
      /** Recent non-empty public knowledge query, carried over for at most 2 caller turns on short follow-ups. */
      let recentQuery:
        | { query: string; age: number; lastTurnKey: number; carriedForTurn?: { turnKey: number; query: string } }
        | undefined;
      const contextHook:
        | ((turn: Turn, release: (text: string) => void, early?: boolean) => Promise<readonly ContentPart[]>)
        | undefined =
        knowledge === 'none' || answering === undefined
          ? undefined
          : async (turn: Turn, release, early = false): Promise<readonly ContentPart[]> => {
              const parts: ContentPart[] = [];
              if (accountsActive && deps.accounts !== undefined) {
                parts.push(...(await deps.accounts.contextFor(recordsContact(), protect)));
              }
              if (publicAnswering !== undefined && deps.answers !== undefined) {
                const scopedTurn = { ...turn, contact: recordsContact() };
                const party = partyText(turn);
                const words = searchWords(scopedTurn);
                const turnKey = partySaid.length;
                let found = await deps.answers.context(scopedTurn, protect, {
                  practice,
                  release,
                });
                if (found.length > 0) {
                  if (!early) {
                    const query = asksForOverview(scopedTurn) ? party.trim() : words !== '' ? words : party.trim();
                    if (query !== '') recentQuery = { query, age: 0, lastTurnKey: turnKey };
                  }
                } else if (recentQuery !== undefined) {
                  if (recentQuery.lastTurnKey === turnKey) {
                    // Repeated lookup on the same caller turn (e.g. Realtime look_up): reuse without aging again.
                    if (recentQuery.carriedForTurn?.turnKey === turnKey) {
                      found = await deps.answers.context(
                        {
                          ...scopedTurn,
                          parts: [{ type: 'text', text: recentQuery.carriedForTurn.query, origin: 'party' }],
                        },
                        protect,
                        { practice, release },
                      );
                    }
                  } else if (recentQuery.age < 2 && isShortFollowUp(party)) {
                    const carriedQuery = recentQuery.query;
                    found = await deps.answers.context(
                      { ...scopedTurn, parts: [{ type: 'text', text: carriedQuery, origin: 'party' }] },
                      protect,
                      { practice, release },
                    );
                    if (!early) {
                      recentQuery = {
                        query: carriedQuery,
                        age: recentQuery.age + 1,
                        lastTurnKey: turnKey,
                        carriedForTurn: { turnKey, query: carriedQuery },
                      };
                    }
                  } else if (!early) {
                    if (words !== '') {
                      recentQuery = undefined;
                    } else {
                      const nextAge = recentQuery.age + 1;
                      recentQuery =
                        nextAge < 2 ? { query: recentQuery.query, age: nextAge, lastTurnKey: turnKey } : undefined;
                    }
                  }
                }
                parts.push(...found);
              }
              return parts;
            };
      const mentionFirst = deps.memory !== undefined && (await deps.mentionFirst?.()) === true;
      // What the caller's card already answers counts as answered and is not asked again (PANT-3001). A card
      // that cannot be read answers nothing: the questions are asked as for anyone else.
      const known =
        deps.memory === undefined
          ? new Set<string>()
          : await readVisibleCard(deps.memory, contact, {
              ...(deps.receptionistId !== undefined ? { receptionistId: deps.receptionistId } : {}),
              ...(deps.sharedMemory !== undefined ? { sharedMemory: deps.sharedMemory } : {}),
            }).then(
              (card) => knownFromCard(effective, card.lines),
              () => new Set<string>(),
            );
      // How often each question was asked: at most twice, never again while the caller is asking (PANT-3001).
      const asked = createAskedTracker(effective, known);
      const spoken = deps.limits.maxSilenceMs <= SPOKEN_SILENCE_MS;
      // A meeting ends when it ends, and a thread is never closed over a goodbye.
      const endsOnGoodbye = spoken && deps.farewell === undefined;
      // A real talk before the put-through, on a call or a chat somebody is on (PANT-4292). A mail thread has its own pace.
      const talksFirst =
        config.houseRules?.questionsFirst !== undefined &&
        mode === 'screen' &&
        deps.threadHistory === undefined &&
        inbound === undefined &&
        deps.farewell === undefined;
      /** What they told in their last conversation: a caller is not asked all of it again. Read by code only. */
      const earlier =
        !talksFirst || deps.recall === undefined
          ? []
          : linesOfTranscript((await lastConversationText(deps.recall, contact).catch(() => undefined)) ?? '');
      /** On which line of theirs an action was held back because it came too early. */
      const heldOn = new Set<number>();
      /** The conversation with their last line: the turn loop adds that to its history after the turn, Live before. */
      const linesNow = (
        state: Readonly<ConversationState>,
        party = partySaid.at(-1) ?? '',
      ): readonly HistoryMessage[] =>
        deps.realtime === undefined ? [...state.history, { role: 'party', text: party }] : state.history;
      /** Where the talk stands; undefined where there is nothing to hold: no target and no booking. */
      const talkOf = (
        { forwardTargets }: ScreeningConfig,
        booking: unknown,
        lines: readonly HistoryMessage[],
      ): TalkState | undefined =>
        talksFirst && config.houseRules && !policy.takingPart && (forwardTargets.length > 0 || booking !== undefined)
          ? talkNow(lines)
          : undefined;
      /** The one word on it for the gate, the notice and the reply, so that they never disagree. */
      const talkNow = (lines: readonly HistoryMessage[]): TalkState => {
        const talk = talkState(
          config.houseRules ?? {},
          lines,
          sellers?.kind ?? (sellers?.pitch === true ? 'seller' : undefined),
          earlier,
        );
        // Live speech may report many lines of theirs with no word of ours between them, which count as one turn.
        const held = [...heldOn].filter((line) => line < partySaid.length).length;
        return held >= HELD_TURNS_MAX ? { ...talk, left: 0 } : talk;
      };
      /** Whether this reply lost a sentence about another company. */
      let tieCut = false;
      /** Public entries of this conversation so far: what they say of a tie may be said in any later turn. */
      const madePublic = new Set<string>();
      /** Everything the operator made public, looked up or not: a name in it is no invented one. */
      const publicKnown = (await deps.answers?.publicTexts?.().catch(() => [])) ?? [];
      const knownTies = (): KnownTies => ({
        publicTexts: [
          ...publicKnown,
          ...madePublic,
          ...brainTexts,
          ...config.operatorSegments,
          ...config.fitCriteria,
          config.greeting,
          ...(config.desk?.purpose === undefined ? [] : [config.desk.purpose]),
        ],
        own: [config.receptionistName, config.assistantName ?? '', ...config.forwardTargets.map(({ label }) => label)],
      });
      /** How the name question was answered in this turn. */
      let nameAnswer: NameAnswer | undefined;
      /** Whether code kept the name, because the model did not. */
      let nameKept = false;
      /** The line the caller heard first; it is in no history. */
      let openingSaid: string | undefined;
      // Before anything that writes to the other party: its tier decides which booking page may reach them.
      const sessionPolicy = await deps.calendarPolicy?.({
        sessionId,
        contact,
        ...(identity === undefined ? {} : { identity }),
      });
      // Only a message triage routed to escalate_or_book may be offered a booking (PANT-2985, G12): a
      // quarantined, deflected or context-first thread never is. A call carries no route.
      const mayBook = !neverThrough && (inbound === undefined || inbound.route === 'escalate_or_book');
      // Both modes book: a typed conversation (S13.6), and a call whose put-through nobody took (PANT-3738).
      const bookingSession = mayBook
        ? await deps.booking?.({
            contact,
            sessionId,
            mode,
            ...(sessionPolicy === undefined ? {} : { calendarPolicy: sessionPolicy }),
          })
        : undefined;
      // The caller's stated facts as of the last action the engine proposed (s11-one-phone whisper).
      // A number and an email count only as what they look like, whatever the key they came under.
      const contactBefore = contactGiven([statedBefore?.phone ?? '', statedBefore?.email ?? '']);
      const startingFacts: Readonly<Record<string, string>> =
        statedBefore === undefined
          ? {}
          : {
              ...sanitiseFacts(effective, statedBefore),
              ...(contactBefore.email === undefined || bookingSession === undefined
                ? {}
                : { email: contactBefore.email }),
            };
      const saidFacts = { ...contactBefore, ...startingFacts };
      let stated: Readonly<Record<string, string>> = startingFacts;
      const policy = makePolicy(
        effective,
        mentionFirst || bookingSession !== undefined || config.sellers !== undefined
          ? {
              ...answering,
              mentionFirst,
              booking: bookingSession !== undefined,
              sellers: config.sellers !== undefined,
              hearOut: config.sellers?.handling === 'hear_out',
              onePager: config.sellers?.askOnePager !== false,
            }
          : answering,
      );
      const rules = policy.rules();
      const { rulesTexts } = policy;
      const otherRulesTexts = (rulesTexts ?? []).map(({ text }) => text).filter((text) => text !== rules.text);
      // First: an unanswered recording question refuses the session before anything is built.
      // A turn that carried a passphrase attempt is kept covered in the transcript (D94).
      const recording = await deps.recording?.begin({
        sessionId,
        channelSessionRef,
        ...(elevation === undefined ? {} : { cover: (turn: Turn) => elevation.mask(turn) }),
      });
      // The seller limits hold on every channel, in code: the turn model is wrapped whenever sellers are set.
      const sellers = config.sellers === undefined ? undefined : (deps.sellerState?.() ?? newSellerTurnState());
      // The early model call (PANT-3435) sits closest to the model, so every wrapper above it sees only the
      // answer the turn takes: a dropped early answer never reaches the seller state or the recording.
      const earlyAnswer = deps.realtime === undefined && (await deps.earlyAnswer?.().catch(() => false)) === true;
      const turnModel = await deps.llm();
      const model = earlyAnswer ? createEarlyModel(turnModel) : turnModel;
      // A partner is asked which way the work goes, and the two directions' terms are never mixed (PANT-3530).
      const referral = config.desk?.referral;
      const partner: PartnerTurnState | undefined =
        referral === undefined || config.houseRules?.partnerDirection !== true ? undefined : {};
      const withSellers =
        config.sellers === undefined || sellers === undefined
          ? model
          : sellerTurn(model, config.sellers, sellers, {
              active: deps.sellersActive,
              live: deps.threadHistory === undefined && identity === undefined,
              sayable: () => (brainTexts.size === 0 ? publicTexts : [...publicTexts, ...brainTexts]),
              ...(partner === undefined || referral === undefined ? {} : { partner: { state: partner, referral } }),
            });
      const llm =
        partner === undefined || referral === undefined ? withSellers : partnerTurn(withSellers, referral, partner);
      const hearsOut = config.sellers?.handling === 'hear_out';
      if (sellers !== undefined && !hearsOut && !neverThrough)
        deps.turnStates?.(sessionId, { seller: sellers, ...(partner === undefined ? {} : { partner }) });
      const { heardOut } = deps;
      const onePager = config.sellers?.askOnePager !== false;
      const info: HostSessionInfo = Object.freeze({
        sessionId,
        contact,
        mode,
        rulesText: rules.text,
        ...(otherRulesTexts.length === 0 ? {} : { otherRulesTexts }),
        config,
        judgement,
        sayable: () => (brainTexts.size === 0 ? publicTexts : [...publicTexts, ...brainTexts]),
        partySaid: () => partySaid,
        neverSay: started?.neverSay ?? [],
      });
      // Built first: a monitor or a guard that cannot be built refuses the session (fail closed).
      const monitor = deps.monitorFactory(info);
      const baseGuard = deps.guardFactory(info);
      const bookingGuard = bookingSession ? bookingSession.wrapGuard(baseGuard) : baseGuard;
      // Outermost: whatever the other guards let through or wrote themselves is checked for higher-tier pages.
      const guard = sessionPolicy ? sessionPolicy.wrapGuard(bookingGuard) : bookingGuard;
      const policyParts = sessionPolicy?.contextParts() ?? [];
      // The facts as the engine last reported them, read by the desk notice of the same turn: the engine asks
      // for the progress notice before it asks for the context.
      let progressFacts: Readonly<Record<string, unknown>> = {};
      // The same, as an early model call last saw them (PANT-3435); an early call moves nothing the turn reads.
      let earlyFacts: Readonly<Record<string, unknown>> = {};
      let nextNotice: string | undefined;
      let nextData: string | undefined;
      // The caller's own words from before the put-through, as data in every turn: the engine keeps the keys only.
      const saidBefore: ContentPart | undefined =
        Object.keys(saidFacts).length === 0
          ? undefined
          : {
              type: 'text',
              text: `Stated by the caller earlier on this call: ${JSON.stringify(saidFacts)}`,
              origin: 'memory',
            };
      const combinedContextHook = async (turn: Turn, early?: EarlyAsk): Promise<readonly ContentPart[]> => {
        const parts: ContentPart[] = [];
        if (nextNotice !== undefined) parts.push({ type: 'text', text: nextNotice, origin: 'system_notice' });
        if (nextData !== undefined) parts.push({ type: 'text', text: nextData, origin: 'memory' });
        if (saidBefore !== undefined) parts.push(saidBefore);
        // An early call reads the notice; only the turn's own call takes it.
        if (early === undefined) {
          nextData = undefined;
          nextNotice = undefined;
        }
        if (early === undefined && deps.freeDay !== undefined) {
          const found = await deps.freeDay(contact.contactId, partyText(turn)).catch(() => undefined);
          if (found !== undefined) parts.push({ type: 'text', text: found, origin: 'system_notice' });
        }
        // The caller asks what it can do: the answer's shape and its one bridge question, by id only.
        if (!policy.takingPart && !weighing && asksWhatYouDo(partyText(turn))) {
          // Only what this reply may ask: not answered (here or on their card), not let go, not held (PANT-3001).
          const left = asked.askable(early === undefined ? progressFacts : earlyFacts, partyText(turn));
          parts.push({ type: 'text', text: deskNotice(left), origin: 'system_notice' });
        }
        // Speculative requests can finish after the real turn. Only its own lookup grants exceptions.
        const texts: string[] = [];
        const pending: readonly string[] = [];
        if (!early) publicTexts = pending;
        if (contextHook) {
          parts.push(...(await contextHook(turn, (text) => texts.push(text), early !== undefined)));
        }
        if (bookingSession) {
          // A lookup that answers within a moment is in this reply, not the next one (PANT-3418). An early call
          // neither waits nor tells the booking what was heard: the answer it gets is dropped if that changes.
          if (early === undefined) {
            await bookingSession.settle(BOOKING_LOOKUP_WAIT_MS);
            bookingSession.heard(partyText(turn));
          }
          parts.push(...bookingSession.contextParts());
        }
        parts.push(...policyParts);
        // A cancelled lookup may finish after the next turn starts. Live applies its own memory-only
        // budget in the governor. For ordinary turns, notices and account data can crowd out an entry.
        if (publicTexts === pending && texts.length) {
          const kept = deps.realtime ? parts : hookParts(parts);
          publicTexts = texts.filter((text) =>
            kept.some((part) => part.type === 'text' && part.origin === 'memory' && part.text.includes(text)),
          );
          for (const text of publicTexts) madePublic.add(text);
        }
        return parts;
      };

      // A conversation is never refused for want of its memory.
      const recall =
        deps.threadHistory ??
        (await (deps.recall && startRecall(deps.recall, { sessionId, contact }).catch(() => undefined)));

      // The background brain (PANT-2904), never on a speech-to-speech path, and never refusing a conversation.
      const brainModel = deps.realtime === undefined ? await deps.brain?.().catch(() => undefined) : undefined;
      // Its own search of the same caller's earlier conversations, with the same scope as the front's (D58)
      // but with time to wait: it runs in the background, so it is never late, and it reports nothing.
      const recallDeps = deps.recall;
      const brainRecall =
        brainModel === undefined || recallDeps === undefined || deps.threadHistory !== undefined
          ? undefined
          : await startRecall(
              {
                ...recallDeps,
                settings: async () => ({ ...(await recallDeps.settings()), recall_wait_ms: BRAIN_RECALL_WAIT_MS }),
                skipped: undefined,
              },
              { sessionId, contact },
            ).catch(() => undefined);
      const brain: BrainConfig | undefined =
        brainModel === undefined
          ? undefined
          : {
              ...brainModel,
              // Notes for the talk are made before anybody asks, on a screening; a call that only takes a message
              // has nothing to weigh (PANT-3537).
              prepare: mode === 'screen',
              // Everything it may read (D58): what this receptionist knows, by the same switches, levels and leak
              // protection as the front's own look-up, and the same caller's earlier conversations. Searched with
              // the question of the job: the front model's words over the caller's, data either way.
              context: async (question: string, turn: Turn) => {
                const asking: Turn = {
                  ...turn,
                  contact: recordsContact(),
                  parts: [{ type: 'text', text: question, origin: 'party' }],
                };
                const [known, remembered] = await Promise.all([
                  publicAnswering === undefined
                    ? []
                    : (deps.answers?.everything?.(asking, protect, {
                        practice,
                        release: (text) => brainTexts.add(text),
                      }) ?? []),
                  brainRecall?.({ ...asking, contact: turn.contact }) ?? [],
                ]);
                return [...remembered, ...known];
              },
              onThought: (event) => {
                if (event.thought.kind === 'prepare') {
                  weighing = event.thought.closed === undefined && event.type !== 'failed';
                }
                deps.onThought?.(sessionId, event);
              },
            };

      const summaryLlm = deps.summaryLlm ? await deps.summaryLlm() : noSummaryModel;
      type BookingSession = typeof bookingSession;
      // The engine for this session, and for the message-only conversation a live handover falls back to
      // (s12-push): the same session, memory and recording, with the no-target rules and no booking.
      const callsFor = (
        policy: ReturnType<typeof makePolicy>,
        effective: ScreeningConfig,
        bookingSession: BookingSession,
      ) => {
        const rules = policy.rules();
        const { rulesTexts } = policy;
        const otherRulesTexts = (rulesTexts ?? []).map(({ text }) => text).filter((text) => text !== rules.text);
        return createCallHost({
          engine: {
            rules,
            ...(rulesTexts === undefined ? {} : { rulesChoice: { texts: rulesTexts, pick: () => policy.rules() } }),
            onSignal: (signal) => deps.onSignal?.(sessionId, signal),
            limits: deps.limits,
            llm: recording ? recording.llm(llm) : llm,
            guard,
            clock: deps.clock,
            allowedTargets: effective.forwardTargets.map(({ id, label }) => ({ id, label })),
            startingFacts,
            ...(bookingSession
              ? {
                  allowedOptions: () => bookingSession.allowedOptions(),
                  onBookingReschedule: (optionId) => bookingSession.onBookingReschedule(optionId),
                  onSelect: (optionId, state) => bookingSession.onSelect(optionId, state),
                  resolveOption: (optionId, say) => bookingSession.meant(optionId, say),
                  onInvalidSelect: () => bookingSession.offerAgain(),
                  onSendLink: (state) => bookingSession.onSendLink(state),
                }
              : {}),
            gate: (action, state) => {
              stated = state.facts;
              const passed = policy.gate(action, state, new Set([...known, ...asked.unheard(state.facts)]));
              if (passed?.type !== 'forward' && passed?.type !== 'select' && passed?.type !== 'send_link')
                return passed;
              // The gate said yes; whether it is too early for it is decided here (PANT-4292).
              const lines = linesNow(state);
              const talk = talkOf(effective, bookingSession, lines);
              // The model's word that it is urgent skips the questions, never the gate above.
              const urgent = action.type === 'forward' && action.urgent === true;
              const hold = urgent ? undefined : talk && talkHold(talk, lines);
              if (hold !== undefined) heldOn.add(partySaid.length);
              return hold ?? passed;
            },
            factKeys: [
              ...new Set([
                ...effective.questions.map(({ id }) => id),
                ...(bookingSession === undefined ? [] : BOOKING_FACTS),
                ...(policy.factKeys ?? []),
              ]),
            ],
            // The caller said it (PANT-2384) and it answers what was asked, not a claim or a demand (PANT-2730).
            acceptFact: (key, value, said) =>
              isStated(value, said) &&
              answersQuestion(kinds.get(key) ?? 'other', value) &&
              !(kinds.get(key) === 'company' && isOwnName(value, ownNames(effective.assistantName))),
            // A turn the model did not answer still keeps the contact detail the caller gave in it (PANT-3706).
            // The answer to the name question is the name, whatever the model made of it (PANT-4142).
            heardFacts: (party, state) => {
              nameAnswer = undefined;
              nameKept = false;
              if (policy.takingPart || !spoken) return {};
              const before = state.history.findLast((line) => line.role === 'assistant')?.text ?? openingSaid;
              nameAnswer = asked.nameHeard(party, before);
              if (nameAnswer?.name === undefined || (state.facts[nameAnswer.id] ?? '').trim() !== '') return {};
              nameKept = true;
              return { [nameAnswer.id]: nameAnswer.name };
            },
            failedTurn: (party, state) => failedTurnOf(party, state.history, effective.questions),
            // Counted when it is said: the engine passes the line through `shapeReply`.
            askBeforeForward: (state) => (policy.takingPart ? undefined : asked.nextRequiredQuestion(state.facts)),
            // A message with no way back gets one ask, also when they were asked just before (PANT-3423); then a no
            // stands. A caller whose number the line vouches for, or who writes in a thread, can be reached (PANT-3537).
            askBeforeMessage: (state, message, party) =>
              (policy.takingPart ? undefined : own?.beforeMessage(message, party)) ??
              (policy.takingPart ||
              identity !== undefined ||
              own?.chosen() ||
              !(
                askedHowToReach(state.history) ||
                (brain !== undefined &&
                  contact.assurance === 'claimed' &&
                  deps.threadHistory === undefined &&
                  neverAskedHowToReach(state.history))
              ) ||
              reachable([
                ...Object.values(message),
                ...Object.values(state.facts),
                party,
                ...state.history.filter((line) => line.role === 'party').map((line) => line.text),
              ])
                ? undefined
                : typeof callingFrom === 'string'
                  ? OFFER_THEIR_NUMBER
                  : ASK_FOR_CONTACT),
            // Somebody who says goodbye, or hangs up, is asked nothing more, and what they left is a message (PANT-4295).
            ...(endsOnGoodbye
              ? {
                  onLeaving: (state, how, proposed) => {
                    if (how === 'hung_up') {
                      // The question how to reach them was still open.
                      leftWithoutAsk = true;
                      return proposed ?? undefined;
                    }
                    if (proposed !== null && proposed.type !== 'take_message' && proposed.type !== 'end')
                      return proposed;
                    leftWithoutAsk = true;
                    if (proposed?.type === 'take_message') return proposed;
                    // A message they left is kept, also when the model only said goodbye; its words are added at the end.
                    return sellers?.pitch !== true &&
                      saidSomething([...partySaid, ...state.history.flatMap(partyLines)])
                      ? { type: 'take_message', message: {} }
                      : (proposed ?? { type: 'end', reason: 'caller_request' });
                  },
                }
              : {}),
            progressNotice: (state, party, early) => {
              if (early === undefined) progressFacts = state.facts;
              else earlyFacts = state.facts;
              const turn = policy.takingPart ? undefined : asked.turnNotice(state.facts, party);
              const lines = linesNow(state, party);
              const talk = talkOf(effective, bookingSession, lines);
              const progress = policy.progressNotice(state.facts, known, weighing, talk && talkNotice(talk, lines));
              const goodbye = !endsOnGoodbye ? undefined : leavingNotice(lines);
              const contact =
                policy.takingPart && lines.some((line) => line.role === 'assistant' && askedForContact(line.text))
                  ? CONTACT_ASKED_NOTICE
                  : undefined;
              return [progress, ...(goodbye === undefined ? [turn] : [goodbye]), contact].filter(Boolean).join(' ');
            },
            // A tie to a company nobody asked about is not said, whatever the reply does besides (PANT-4274).
            groundReply: (text) => {
              const kept = policy.takingPart ? text : withoutInventedTies(text, partySaid, knownTies());
              tieCut = kept !== text;
              return kept;
            },
            shapeReply: (text, state, party) => {
              if (policy.takingPart)
                return withoutRepeatedOffer(
                  text,
                  state.history.flatMap((line) => (line.role === 'assistant' ? [line.text] : [])),
                );
              // The model kept no name, so its line was written for something else: thanks, and on.
              const line = nameKept && nameAnswer !== undefined ? asked.thankFor(nameAnswer, text) : text;
              const shaped = asked.shape(line, state.facts, party, weighing);
              const goesOn = nameAnswer === undefined ? shaped : asked.goOn(shaped, state.facts, party);
              // A put-through or a time that is not coming yet is not offered either.
              const lines = linesNow(state, party);
              const talk = talkOf(effective, bookingSession, lines);
              const asks = talk && talk.left > 0 ? withoutOffers(goesOn, fallbackQuestion(talk.kind, lines)) : goesOn;
              // "Got it." is all that was left of the answer: the caller gets one that says something.
              const next = tieCut && saysNothing(asks) ? `${asks} ${ONLY_FOR_US_LINE}`.trim() : asks;
              return own?.reply(next, party) ?? next;
            },
            context: combinedContextHook,
            ...(earlyAnswer ? { early: true } : {}),
            ...(recall === undefined ? {} : { rememberedContext: recall }),
            ...(brain === undefined ? {} : { brain }),
            monitor,
            scriptedLines: hostScriptedLines(config, deps.farewell),
            // In a meeting it hosts or takes part in, the refusal line three times would end its part (PANT-4802).
            ...(policy.takingPart ? { rewordRefused: true } : {}),
            ...(spoken ? { quiet: quietLines(config) } : {}),
            // A Live session is set up with the speech form of the rules (PANT-3017); no reply may repeat either.
            protectedTexts: [rules.text, ...otherRulesTexts].flatMap((text) =>
              deps.realtime === undefined ? [text] : [text, speechRulesText(text)],
            ),
          },
          ...(deps.wordsAhead === true ? { wordsAhead: true } : {}),
          ...(deps.memory ? { memory: deps.memory } : {}),
          ...(deps.receptionistId !== undefined ? { receptionistId: deps.receptionistId } : {}),
          ...(deps.sharedMemory !== undefined ? { sharedMemory: deps.sharedMemory } : {}),
          finish: {
            summary: {
              llm: summaryLlm,
              ourNames: [
                ...ownNames(effective.assistantName),
                ...(effective.receptionistName === SOMEBODY ? [] : [effective.receptionistName]),
              ],
            },
            completeMessage: (message) => (own === undefined ? message : own.complete(message)),
            heldByOperator: (held) => {
              saidToOperator = held ? undefined : partySaid.length;
            },
            ...(endsOnGoodbye
              ? {
                  leftBehind: ({ facts = {} }, how, message) =>
                    saidToOperator === undefined || policy.takingPart || elevation?.isElevated()
                      ? undefined
                      : leftBehindBy({
                          message,
                          said: partySaid.slice(saidToOperator),
                          kept: keptFrom(saidToOperator),
                          facts: factsKept({ ...contactBefore, ...stated, ...facts }),
                          confirmed: message !== undefined && !leftWithoutAsk,
                          how,
                          from: callingFrom,
                        }),
                  withWayBack: wayBackFrom(callingFrom, () => keptFrom(0)),
                  noAlert: () => sellers?.pitch === true,
                  bookedAfter: () => BOOKED.has(fallbacks.get(channelSessionRef)?.()),
                }
              : {}),
            // Who it was, what about and what they answered, when nobody took the put-through (PANT-4292).
            notTaken: (history) => {
              const said = callerStated(factsKept(stated));
              // After recording stopped nothing they said is written down, only who it was.
              if (unkept.size > 0) return notTakenNote(said.name, undefined, talkState({}, []));
              const about = said.reason ?? partySaid.find((line) => leftSomething([line]));
              return notTakenNote(said.name, about, talkState(config.houseRules ?? {}, history, sellers?.kind));
            },
            ...(deps.recordSummary && { recordSummary: deps.recordSummary }),
            sink: deps.outcomeSink,
            newMessageId: deps.newId,
            now: () => new Date(deps.clock.now()).toISOString(),
            ...(sellers === undefined
              ? {}
              : { endedWhy: () => (sellers.closed ? ('pitch_kept' as const) : undefined) }),
            ...(sellers === undefined || heardOut === undefined || !hearsOut
              ? {}
              : {
                  heardOut: {
                    kind: () => sellers.kind,
                    file: (heard, call) => heardOut(heard, { ...call, onePager }),
                  },
                }),
          },
          newSessionId: () => sessionId,
          ...(deps.realtime === undefined
            ? {}
            : {
                realtime: {
                  costMapping: deps.realtime.costMapping,
                  guard: deps.realtime.guardOptions(info),
                  instructions: speechRulesText(rules.text),
                  // The re-ask check on speech (PANT-3009): a question the card answers or that was let go is
                  // not released; what the caller heard is counted, as `shapeReply` counts on the turn path.
                  checkReply: (text, state, done) => {
                    const repeated = speechHold(effective, new Set([...known, ...asked.letGo(state.facts)]), text);
                    const tie = policy.takingPart ? text.length : tieHold(text, partySaid, knownTies(), done);
                    if (repeated === 'cut') return 'cut';
                    return tie === 'cut' ? { instead: ONLY_FOR_US_LINE } : Math.min(repeated, tie);
                  },
                  noteSaid: (text) => asked.noteSaid(text),
                  // The transcript keeps what the caller said and heard, as the handler does on the turn path.
                  wrap: (governor) =>
                    tapRealtime(governor, {
                      heard: (turn) => {
                        recording?.heardLine(realtimeTurnText(turn));
                        partySays(realtimeTurnText(turn));
                      },
                      due: () => recording?.dueLine(),
                      spoke: (text) => recording?.noteLine('assistant', text),
                    }),
                },
              }),
        });
      };
      const calls = callsFor(policy, effective, bookingSession);
      let messageCalls: typeof calls | undefined;
      const messageEngine = (): typeof calls => {
        const noTarget: ScreeningConfig = Object.freeze({ ...config, forwardTargets: Object.freeze([]) });
        messageCalls ??= callsFor(makePolicy(noTarget), noTarget, undefined);
        return messageCalls;
      };
      // What wraps the engine (a meeting's rules) can add a notice to the next turn. Asked for a
      // message-only conversation in a screening, it begins one on the no-target engine (s12-push).
      const noted: typeof calls = {
        ...calls,
        begin: async (init) => {
          const engine = await (init.mode === 'message_only' && mode === 'screen' ? messageEngine() : calls).begin(
            init,
          );
          if (init.mode === 'message_only') fallbacks.set(channelSessionRef, () => engine.outcome()?.action.type);
          return {
            ...engine,
            // Every turn of theirs is kept as it comes, whatever is done with it (PANT-4295); on live speech the tap
            // hears them all.
            ...(deps.realtime === undefined
              ? {
                  handler: (turn: Turn, signal: AbortSignal) => {
                    partySays(partyText(turn));
                    return engine.handler(turn, signal);
                  },
                }
              : {}),
            noteForModel: (notice: string, data?: string) => {
              nextData = data;
              nextNotice = notice;
            },
          };
        },
      };
      const live = await (deps.wrapEngine?.(noted) ?? noted).begin({ channelSessionRef, contact, mode });

      const openingLine = opened ?? policy.openingLine(mode);
      openingSaid = openingLine;
      const pairing = deps.pairing?.({ sessionId, contact, live });
      const pairedHandler = pairing === undefined ? live.handler : pairing.handler(live.handler);
      const handler = elevation === undefined ? pairedHandler : elevation.handler(pairedHandler);
      // The first voice the meeting service names; any other one is someone else, and re-locks (D94).
      let firstSpeaker: string | undefined;
      return Object.freeze({
        sessionId: live.sessionId,
        ...(config.assistantPick && { answeringAssistant: config.assistantPick.assistant }),
        ...(live.settledThoughts ? { settledThoughts: live.settledThoughts } : {}),
        handler: recording ? recording.handler(handler) : handler,
        signal: live.signal,
        tick: () => {
          const verdict = live.tick();
          const closing = verdict === undefined ? undefined : live.outcome()?.finalLine;
          if (closing !== undefined) recording?.noteLine('assistant', closing);
          return verdict;
        },
        quietLine: () => {
          const line = live.quietLine?.();
          if (line !== undefined) recording?.noteLine('assistant', line);
          return line;
        },
        outcome: () => live.outcome(),
        // Read by a phone channel, so a caller nobody took the call of is not asked everything again (PANT-3738).
        facts: () => factsKept({ ...contactGiven(partySaid), ...live.facts?.() }),
        // The engine keeps no line of the keypad's or elevation filter's, so an interruption is not about its last reply.
        noteInterrupted: (heardText: string) => {
          if (pairing?.spokeLast() !== true && elevation?.spokeLast() !== true) {
            live.noteInterrupted?.(heardText);
            asked.cutOff(heardText);
          }
        },
        ...(live.onWordsAhead === undefined ? {} : { onWordsAhead: live.onWordsAhead }),
        ...(elevation
          ? {
              noteOutsideParty: () => elevation.noteOutsideParty(),
              isElevated: () => elevation.isElevated(),
            }
          : {}),
        noteActivity: () => live.noteActivity?.(),
        // Only words that hold no passphrase or start of one go to the model early (PANT-3435); a keyed pairing code
        // is never text, and the engine starts nothing early on a keyed turn, but it is refused here as well.
        ...(earlyAnswer && live.anticipate !== undefined
          ? {
              anticipate: (turn: Turn) => {
                if (pairing?.mask(turn) !== undefined) return;
                if (elevation !== undefined && !elevation.mayAnticipate(turn)) return;
                live.anticipate?.(turn);
              },
            }
          : {}),
        // A line nobody answers here: an operator's takeover, or a message only observed (PANT-2937).
        noteExchange: (line: ExchangedLine) => live.noteExchange?.(line),
        ...(live.aside === undefined
          ? {}
          : {
              aside: async (turn: Turn, notice: string, signal: AbortSignal) =>
                pairing?.mask(turn) === undefined ? live.aside?.(turn, notice, signal) : undefined,
            }),
        ...(recording === undefined ? {} : { keptWords: (line: ExchangedLine) => recording.keptWords(line) }),
        callerStated: () => callerStated(stated),
        noteSpeaker: (label: string, saidAt?: number) => {
          const voice = label.trim();
          if (voice !== '') {
            firstSpeaker ??= voice;
            if (voice !== firstSpeaker) elevation?.noteOutsideParty();
          }
          recording?.noteSpeaker(label, saidAt);
          live.noteSpeaker?.(label, saidAt);
        },
        messageLeft() {
          const action = live.outcome()?.action;
          if (action === undefined || action.type === 'end' ? mode !== 'message_only' : action.type !== 'take_message')
            return undefined;
          const taken = action?.type === 'take_message' && Object.keys(action.message).length > 0;
          const left = leftBehindBy({
            message: taken ? action.message : undefined,
            said: partySaid,
            kept: keptFrom(0),
            facts: factsKept({ ...contactBefore, ...stated, ...live.facts?.() }),
            confirmed: taken && !leftWithoutAsk,
          });
          // Only a number they chose themselves: the line's own is added once the summary is written.
          return left && own ? own.complete(left) : left;
        },
        // Words of theirs that no turn holds: the call ended while they were said.
        lastWords: (text: string) => {
          const turn: Turn = {
            sessionId: live.sessionId,
            contact,
            modality: 'text',
            parts: [{ type: 'text', text, origin: 'party' }],
          };
          // Never a pairing code, or a passphrase or the start of one.
          if (text.trim() === '' || pairing?.mask(turn) !== undefined || elevation?.mayAnticipate(turn) === false)
            return;
          recording?.noteLine('party', text.trim());
          partySays(text.trim());
        },
        endedAs: () => live.endedAs?.(),
        discard: (how?: EndHow) => {
          live.discard?.(how);
          void recording?.finish(); // Never rejects. A session that shares the call's recording only leaves it.
        },
        finish: recording
          ? async (how: EndHow) => {
              try {
                return await live.finish(how);
              } finally {
                fallbacks.delete(channelSessionRef);
                await recording.finish();
              }
            }
          : (how: EndHow) => {
              const done = live.finish(how);
              const forget = () => void fallbacks.delete(channelSessionRef);
              done.then(forget, forget);
              return done;
            },
        contact,
        mode,
        openingLine:
          recording && !saysOpening
            ? recording.openingLine(openingLine, [effective.receptionistName, effective.assistantName])
            : openingLine,
        ...(deps.farewell === undefined ? {} : { farewell: deps.farewell }),
        ...(live.realtime === undefined
          ? {}
          : {
              realtime: live.realtime,
              realtimeInstructions:
                (live as { realtimeInstructions?: string }).realtimeInstructions ?? speechRulesText(rules.text),
            }),
      });
    },
  };
}
