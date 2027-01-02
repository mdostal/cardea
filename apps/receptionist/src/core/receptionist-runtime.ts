// One receptionist as a running conversation host, built from what is stored (s1-wizard-e2e, D16,
// D45): the model and the memory its settings name, through the resolver; its screening rules and
// forward targets from its settings document; its recording choice through the recording reader;
// and its finished calls written to its own file. `cardea start` (the phone channel), `cardea talk`
// and the operator's talk sessions all get their host here, so every path runs the same host, gate,
// guard and limits (D34, D38) and reads nothing from a config file or the environment.
//
// One receptionist only: every read goes to the receptionist's own file, its own secrets and the
// adapters its own settings name (D10).

import { createHash } from 'node:crypto';
import type {
  Clock,
  ContactRef,
  ConversationLimits,
  LlmAdapter,
  LlmError,
  RealtimeCostMapping,
  Registry,
  ThoughtEvent,
} from '@cardea/conversation';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import { deepModelOf } from '../adapters/llm/deep.js';
import { CARRIER_SPEECH_RUNTIME_ID } from '../adapters/voice-runtime/carrier-speech/runtime.js';
import { createAccountsProvider } from '../answers/accounts-provider.js';
import { createAnswersProvider } from '../answers/provider.js';
import { roleAudienceOf, walledOutside } from '../assistants/audience.js';
import { greetingForCall, keptGreeting } from '../assistants/greeting-picks.js';
import { assistantForCall } from '../assistants/store.js';
import { wearAssistant } from '../assistants/wear.js';
import { createBookingSession, openBookingStore, withDefaultEventType } from '../booking/index.js';
import type { LinkSender } from '../booking/link.js';
import { busyAcross } from '../calendar/busy.js';
import { createCardQueue } from '../calls/card-queue.js';
import { type FinishingConversation, finishCall } from '../calls/finish.js';
import { createRecallIndex, lastConversation } from '../calls/recall-index.js';
import type { StoredTurn } from '../calls/records.js';
import { type CallFacts, createSqliteOutcomeSink, UNKNOWN_CALL_FACTS } from '../calls/sqlite-store.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import { createElevationFilter, type ElevationFilter } from '../channels/elevation-filter.js';
import {
  type ConversationHostDeps,
  createConversationHost,
  fixedLinesOf,
  type HostedConversationHost,
  leftBehindBy,
  wayBackFrom,
} from '../channels/host.js';
import { LOCAL_CHANNEL_ID } from '../channels/local/adapter.js';
import type { PhonePairing } from '../channels/pairing.js';
import { createPairingFilter, type PairingFilter } from '../channels/pairing-filter.js';
import { personaOfCharacter } from '../character/library.js';
import { meetingSpeakingName } from '../character/meeting-name.js';
import { readCharacter } from '../character/store.js';
import type { BookingAdapter, BookingSlot } from '../contracts/booking.js';
import type { BusyResult, CalendarReader } from '../contracts/calendar.js';
import type { StoredEnds } from '../contracts/caller-number.js';
import type { TriedAssistant } from '../contracts/channel.js';
import type { EmbeddingsAdapter } from '../contracts/embeddings.js';
import type {
  CallOutcome,
  Chattiness,
  ConversationHost,
  DeskOffer,
  EndHow,
  FrontDesk,
  MessageRecord,
  OutcomeSink,
} from '../contracts/index.js';
import { dispatchDrivers } from '../dispatch/drivers.js';
import { createDispatchEngine } from '../dispatch/service.js';
import { composeEvents, emitSafely, type HostEventMeta, recordingReports, untrustedText } from '../events/index.js';
import type { HomePath } from '../home/resolve.js';
import { createIntakeSession, type IntakeSession } from '../intake/session.js';
import { createIntakeStore } from '../intake/store.js';
import { levelSearchFor, publicKnowledgeFor, readableLevelIds } from '../knowledge/public-knowledge.js';
import { writeAudit } from '../log/audit.js';
import { MEETING_FAREWELL_LINE, meetingClosingLine } from '../meetings/behaviour/lines.js';
import type { LiveTranscript } from '../meetings/live-transcript.js';
import { dispatchSettings } from '../operations/dispatch-settings.js';
import type { RecordingAccess } from '../operations/types.js';
import { readOperatorPhone } from '../operator-call/store.js';
import { freeDay } from '../outgoing/free-day.js';
import { withOwnPhone } from '../phone/forward-targets.js';
import {
  type CalendarPolicy,
  createSessionPolicy,
  readCalendarPolicy,
  recipientTier,
  storedContactLevels,
} from '../policy/index.js';
import { refusalOf } from '../policy/slots.js';
import {
  type CallRecorder,
  createHostRecording,
  createOperatorRecordingStart,
  createOperatorRecordingStop,
  createRecordingControl,
  createRecordingSessions,
  type HostRecording,
  type RecordingChange,
  recordingPolicyOf,
  standaloneAnnouncement,
} from '../recording/index.js';
import { createSafetyFactories } from '../safety/factories.js';
import { DEFAULT_CLOSING_LINES, personAnswerOf } from '../screening/config.js';
import { type MeetingStance, meetingScreeningPolicy, type ScreeningSetup } from '../screening/index.js';
import { throughRulesOf } from '../screening/through.js';
import { allowedThrough } from '../screening/through-choice.js';
import { houseRulesOf } from '../settings/house-rules.js';
import { improveOf, inQuestionOrder } from '../settings/improve.js';
import { personaOf, referralOf } from '../settings/persona.js';
import {
  bookingOf,
  brainOf,
  chattinessSettingOf,
  earlyAnswerOf,
  elevationOf,
  handoverRingOf,
  handoverWaitSecondsOf,
  mentionFirstOf,
  putThroughOf,
  recallOf,
  sellersOf,
  type TypeId,
} from '../settings/schema.js';
import { type ScreeningSettingsDocument, settingsConfigSource } from '../settings/screening-source.js';
import { createSetupCall, SETUP_CHAT_INTAKE } from '../setup-chat/call.js';
import { createSetupChats } from '../setup-chat/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { withTakeover } from '../takeover/host-wrapper.js';
import { createLiveHandover, type LiveHandover } from '../takeover/live-handover.js';
import { createTakeoverService, type OperatorOutput, type TakeoverService } from '../takeover/service.js';
import { CALENDAR_CAPABILITY } from '../wizard/steps/core.js';
import type { ChooseAdapter, HomeRuntime } from './adapters.js';
import { offerCallContact } from './call-contacts.js';
import { askForOnePagerAfterCall, type CallTurnStates, onePagerKindOf } from './call-one-pager.js';
import { fileHeardOutCaller, heardInKind } from './heard-out.js';
import type { LiveSide } from './live-side.js';
import { hedgedModel, reportingModel } from './model-failures.js';
import { openNamedModel } from './named-model.js';

/**
 * How the composition root reads stored settings. `cli/services.ts` supplies it over the settings
 * model, so nothing in core imports the settings modules.
 */
export interface StoredSettingsAccess {
  /** The adapter choice of every receptionist of a home, read from its settings on each call. */
  chooser(home: HomePath): { choose: ChooseAdapter; close(): Promise<void> };
  /** The settings document of the receptionist `store` is the file of, validated. */
  document(store: Store): Promise<ScreeningSettingsDocument>;
}

/** A receptionist that cannot take a conversation yet; the message names the fix. */
export class ReceptionistNotReadyError extends Error {
  override readonly name = 'ReceptionistNotReadyError';
}

/** What a conversation held in a meeting does differently from a call (j3-meeting-screening). */
export interface MeetingPath {
  recordSummary?: ConversationHostDeps['recordSummary'];
  offers?: (tool: 'book' | 'forward', enabled: boolean) => void;
  allowed?: (tool: import('../meetings/call-tools.js').Tool) => boolean;
  /** The meeting's words on disk while it runs (PANT-4247), and which call a conversation goes on with. */
  live?: LiveTranscript;
  /** The meeting in the call record, read when the conversation ends. */
  facts(): NonNullable<CallFacts['meeting']>;
  /** `meetings.record_audio`: the meeting's own choice, in place of the default for calls. */
  recordAudio: boolean;
  /** False when the operator is in the meeting themselves: nobody is fetched, and the outcome is a message. */
  mayForward: boolean;
  /** The first words were picked from the assistant's own list as the meeting was joined (PANT-3657). */
  greeted?: boolean;
  /** The fixed first line of a conversation; it says what is being recorded. */
  openingLine(mode: 'screen' | 'message_only'): string;
  /** The name it goes by in this meeting (`meetingSpeakingName`); absent: its character's, or its own. */
  speakingName?: string;
  /**
   * How it is in the meeting: host it, take part in it (the default here), or screen it as a call (PANT-2716); as
   * a function where that changes while the meeting runs (`meetings.stance` `auto`, PANT-3281).
   */
  stance?: MeetingStance | (() => 'host' | 'meeting');
  /** Not a word is said after the announcement (PANT-4301), not even that a recording was stopped. */
  silent?(): boolean;
  /** Whether the people there were told that the sound is recorded: none is before. */
  toldOfSound?(): boolean;
  /** Another Cardea is in this meeting in its place, and has stored what was heard here: no call is written. */
  disowned?(): boolean;
  /** What is said after it said goodbye is not written down. */
  unkept?(text: string): boolean;
  /** What has to be said before a setup interview held in this meeting: what it is and what is kept (S16-09). */
  announcement?(): string;
  /** A host model's `end`, held back so that it first asks whether there is anything else (PANT-3307). */
  proposeEnd?(): boolean;
  /** Puts the meeting's rules around the engine's conversations (meetings/behaviour). */
  wrap(host: ConversationHost): ConversationHost;
  /**
   * The public findings of the booking this meeting came from (PANT-3342), decided before anybody speaks; the rules
   * keep them only while it hosts. Absent or undefined: nothing of the brief reaches the conversation.
   */
  research?: () => Promise<FrontDesk['research']>;
}

/**
 * Persona settings a try-it conversation previews over the stored ones (PANT-3007): what the operator asked for in
 * the conversation before it is stored. Each field left out is the stored value.
 */
export interface TrialPersona {
  fillers?: boolean;
  chattiness?: Chattiness;
  offers?: readonly DeskOffer[];
}

export interface ReceptionistRuntimeDeps {
  home: HomePath;
  slug: Slug;
  /** The open home: its resolver and the receptionist's secrets. */
  runtime: HomeRuntime;
  registry: Registry;
  settings: Pick<StoredSettingsAccess, 'document'>;
  /**
   * The receptionist's file, already open: conversations are then written through this connection, which
   * the caller closes after this. Without it the runtime opens its own.
   */
  store?: ReceptionistStore;
  /**
   * The seller handling in place of the stored `sellers.*` settings (a LinkedIn paste reads them with
   * its own policy). Absent, they are read from settings for every conversation but a meeting's.
   */
  sellers?: import('../contracts/index.js').SellersConfig;
  /** The seller state of each conversation; a LinkedIn thread seeds it with the replies already kept. */
  sellerState?(): import('../screening/seller-turn.js').SellerTurnState;
  turnModel?(model: LlmAdapter): LlmAdapter;
  threadHistory?: import('../calls/recall.js').RecallHook;
  /** The path the conversations arrive on, for the recording decision and the call record. */
  path: {
    channelId: string;
    audience?: 'guests' | 'operator_only';
    /** `message` for a typed conversation; a spoken one is `live`, the default. */
    channelKind?: 'message' | 'live';
    runtimeId: string;
    runtimeAudioRecording: boolean;
    /**
     * True when the channel answers with `answering` before the conversation begins (PANT-3657): the conversation then
     * takes the greeting kept for the call and never picks one. Absent, beginning the conversation is the answer.
     */
    answeredBefore?: boolean;
    /** What the caller really hears first, given the host's opening line; the line itself when absent. */
    opening?: HostEventMeta['opening'];
    /** The meeting the conversation is held in; absent on every other path. */
    meeting?: MeetingPath;
    /**
     * Set when the path's voice runtime is speech-to-speech (PANT-2921): every session runs on the
     * engine's realtime governor, with this runtime's cost mapping.
     */
    realtime?: { costMapping: RealtimeCostMapping };
    /**
     * The adapters that listen and speak on this path, for each conversation's usage record (PANT-2889).
     * Absent: the voice runtime does both, or neither when it is speech-to-speech.
     */
    speech?: HostEventMeta['speech'];
    /**
     * The assistant asked for by what brought the call: the line, the invitation or the desk rule (PANT-3333,
     * D108). Absent: the role's default. One the role does not allow is refused and the default answers. Never
     * taken from anything said in the conversation. A function is asked as each conversation starts, so a
     * line whose assistant the operator changed answers with the new one on its next call (PANT-3337).
     */
    assistant?: string | (() => Promise<Parameters<typeof assistantForCall>[2]>);
    /**
     * How `assistant` was set when it was not named by the operator: a mixed role's pick at booking (PANT-3387).
     * The call record keeps it, so the comparison counts the meeting with the mix. Absent: `requested`.
     */
    assistantFrom?: 'mix' | 'returning';
  };
  /** The carrier's call recording, on a path that has one. */
  recorder?: CallRecorder;
  limits: ConversationLimits;
  /** Secrets used outside the active adapter choices, such as browser speech beside phone service. */
  extraSecrets?: readonly string[];
  clock?: Clock;
  /** Replaces the stored model (a replayed conversation fixture). */
  llm?: LlmAdapter;
  /** Also told of every outcome, after it is stored (the terminal prints it). */
  alsoRecord?: OutcomeSink;
  /**
   * The live side of a running service: every conversation then publishes its events under this
   * receptionist's slug, they are stored with the call, and the operator's live operations reach it.
   * Absent (the terminal), nothing is published.
   */
  live?: LiveSide;
  /** How an operator's line, forward and end reach a call on this path. With `live`, calls can then be taken over. */
  operator?: OperatorOutput;
  /** Linking a chat account to this phone by keyed digits; only on a phone channel's calls. */
  pairing?: PhonePairing;
  /** Receives failures, never anything that was said. */
  warn?(error: unknown, message: string): void;
  /** Told why a model call got no answer, in place of `warn`. */
  modelFailed?(error: LlmError): void;
  /**
   * A try-it conversation (PANT-3007): the stored rules, model, knowledge, guard and monitor, with the persona the
   * operator is trying out on top, read as each conversation starts. Nothing of any caller is read or remembered
   * (no memory, earlier conversations or caller card), nothing is recorded, booked or stored, and it has no live
   * side. Fillers are previewed as on a call, whatever the path.
   */
  trial?: {
    persona(): TrialPersona;
    /** The one code-led talk this trial runs, and nothing else: a call Cardea placed to the operator (PANT-3665). */
    run?: NonNullable<ConversationHostDeps['intake']>;
  };
}

/**
 * What a call answered by another company's voice agent writes and reads through this receptionist (PANT-3630,
 * D139). The call happened elsewhere: nothing here speaks, listens or steers it. It only answers the agent's
 * three questions and keeps the call once it ended, through the same code as the receptionist's own calls.
 */
export interface HostedCalls {
  /**
   * Writes the ended call once, through `finishCall`: summary, message, memory, notes and the outcome sink.
   * The transcript is kept as text only (`transcript_only`).
   */
  finish(conversation: FinishingConversation, how: EndHow, call: HostedCallFacts): Promise<CallOutcome>;
  /**
   * Up to `max` free times the booking settings and the calendar policy let through: start and end only. Empty
   * when booking is off, has no meeting type, or the times cannot be read.
   */
  freeTimes(signal: AbortSignal, max: number): Promise<readonly { start: string; end?: string }[]>;
  /**
   * Holds `start` as a booking request for the operator, through the booking store and `bookingRequested`, as
   * the receptionist's own calls hold a time for a caller without a confirmed address. Never books outright.
   */
  askForTime(
    contact: ContactRef,
    request: { start: string; name?: string; note?: string },
    signal: AbortSignal,
  ): Promise<{ held: true; start: string; end?: string } | { held: false; why: 'booking_off' | 'not_free' }>;
}

/** What the call record keeps of a hosted call besides its outcome. */
export interface HostedCallFacts {
  startedAt: string;
  endedAt: string;
  /** The instructions' hash and the provider's agent, in place of a model and fixed rules this install ran. */
  rulesHash: string;
  modelId: string;
  turns: readonly StoredTurn[];
  /** No forward target: the agent can only take a message. */
  messageOnly?: boolean;
  /** The caller's number as the provider says, and the line (PANT-3747): for the operator's record only. */
  ends?: StoredEnds;
}

export interface ReceptionistRuntime {
  readonly host: HostedConversationHost;
  /** Calls another company's voice agent answered for this receptionist (PANT-3630). */
  readonly hosted: HostedCalls;
  /** The receptionist's contact-id salt. */
  readonly salt: string;
  /**
   * The screening setup as stored now: greeting, questions and the forward targets with their numbers. With
   * `call`, a mixed role makes (or reads back) that caller's pick first, so the carrier's first line names the
   * assistant the call is recorded with (PANT-3386); without it, the role's own name.
   */
  screening(call?: { contactId: string }): Promise<ScreeningSetup>;
  /**
   * The same as a new call of this caller is answered, with the greeting picked for it (PANT-3657). The conversation
   * that follows takes the pick this kept; `screening` never names one.
   */
  answering(call: { contactId: string }): Promise<ScreeningSetup>;
  /** Whether a caller can be offered a time: booking is on, with a calendar and a meeting type (PANT-3738). */
  books(): Promise<boolean>;
  /**
   * The assistant that answers this caller's call (PANT-3386): the same open pick `screening(call)` and the
   * conversation read, so the speech voice follows it. Undefined when the role answers as its own receptionist.
   */
  assistantFor(call: { contactId: string }): Promise<string | undefined>;
  readonly recording: HostRecording;
  /** The operator's stop and start of a live session's recording. */
  readonly operatorRecording: RecordingAccess;
  /** Keeps a fixed line the channel said outside a turn: in the transcript, the events and the history. */
  noteSaid(sessionId: string, line: string): void;
  /** Keeps a line of the opening a channel said itself (PANT-4927): in the transcript only, as the host kept it before. */
  noteOpening(sessionId: string, line: string): void;
  /** True while an operator speaks with the other side, not the model. */
  holds(sessionId: string): boolean;
  /** Whether a model-written text holds anything the guard protects, for a printed field. */
  withholds(text: string): boolean;
  /**
   * Waits for what finished conversations still write to memory (the caller's card, the recall index) and lets
   * it finish; `close` cuts it short. `cardea talk --vouched`, a process that ends after one conversation, calls
   * this first, so the next conversation reads the card this one wrote (PANT-3005).
   */
  settle(): Promise<void>;
  close(): Promise<void>;
}

/** A takeover left idle never keeps the process up. */
const realTimers = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const CAPABILITIES_WITH_NAMES = ['llm'] as const;

const elevationSecretOwner = {
  id: 'knowledge.elevation',
  secrets: [{ name: 'PASSPHRASE', required: false, purpose: 'in-call knowledge elevation passphrase' }],
} as unknown as Parameters<HomeRuntime['access']['secretsFor']>[1];

/**
 * What no line of this receptionist's may carry: every protected value of the adapters it uses and its elevation
 * passphrase (`secrets`), and the names of its model (`names`). The operator's own lines are checked against the
 * same values, on a call (`calls.live.say`) and in a meeting the assistant sits in ("say: …", s18-operator-replies).
 */
export async function heldSecretsOf(
  runtime: HomeRuntime,
  registry: Registry,
  slug: Slug,
): Promise<{ secrets: string[]; names: string[] }> {
  const secrets: string[] = [];
  const names: string[] = [];
  for (const capability of registry.capabilities) {
    const choice = await runtime.choose(slug, capability);
    const adapter = choice === null ? undefined : registry.get(choice.adapterId);
    if (choice === null || adapter === undefined) continue;
    const scoped = runtime.access.secretsFor(slug, adapter);
    for (const spec of adapter.secrets) {
      const value = (await scoped.get(spec.name))?.reveal();
      if (value !== undefined && value !== '') secrets.push(value);
    }
    if ((CAPABILITIES_WITH_NAMES as readonly string[]).includes(capability)) {
      const settings = (choice.settings ?? {}) as Record<string, unknown>;
      for (const key of ['model', 'baseUrl']) {
        const value = settings[key];
        if (typeof value === 'string' && value !== '') names.push(value);
      }
    }
  }
  const passphrase = (await runtime.access.secretsFor(slug, elevationSecretOwner).get('PASSPHRASE'))?.reveal();
  if (passphrase !== undefined && passphrase !== '') secrets.push(passphrase);
  return { secrets, names };
}

/** Opens one receptionist for conversations. The caller closes it. */
export async function openReceptionistRuntime(deps: ReceptionistRuntimeDeps): Promise<ReceptionistRuntime> {
  const { home, slug, runtime, registry } = deps;
  const clock = deps.clock ?? { now: () => Date.now() };
  const warn = deps.warn ?? (() => {});
  const { store, close } =
    deps.store === undefined
      ? await openReceptionistFile(home, slug)
      : { store: deps.store, close: async (): Promise<void> => {} };
  try {
    if (deps.trial !== undefined && (deps.live !== undefined || deps.path.meeting !== undefined)) {
      throw new Error('a try-it conversation has no live side and is never held in a meeting');
    }
    const salt = await ensureContactSalt(store);
    const source = settingsConfigSource({
      readSettings: () => deps.settings.document(store),
    });
    const meeting = deps.path.meeting;
    // A meeting's stance: taking part as a guest unless it says otherwise.
    const meetingStance = meeting?.stance ?? 'meeting';
    const audience = deps.path.audience ?? 'guests';
    // An inside role is verified as inside only on a path only the operator talks to (PANT-3339): anywhere else it
    // reads what a guest may hear, as an outside persona does. A role whose audience cannot be read is walled too.
    const outsideOnly = walledOutside(await roleAudienceOf(home, slug).catch(() => 'inside' as const), audience);
    /**
     * How it answers "what can you do" (PANT-3003): the operator's `persona.*`, with the example tasks of the
     * knowledge levels it reads on this path only (D58), and fillers only in a spoken conversation.
     */
    const frontDesk = async (document: object): Promise<FrontDesk> => {
      const persona = personaOf(document);
      const improve = improveOf(document);
      const readable =
        persona.examples.length === 0 && improve.knowledge_drafts.length === 0
          ? new Set<string>()
          : await readableLevelIds(store, audience, { outsideOnly });
      return {
        offers: persona.offers,
        examples: persona.examples.filter((example) => readable.has(example.level)).map((example) => example.text),
        // A try-it conversation previews the spoken receptionist, so it hears the fillers a call would.
        fillers: persona.fillers && (deps.trial !== undefined || deps.path.channelKind !== 'message'),
        ...(persona.department === undefined ? {} : { department: persona.department }),
        ...(persona.purpose === undefined ? {} : { purpose: persona.purpose }),
        // What the improvement loop wrote (PANT-3316): style notes everywhere, knowledge drafts at the private level.
        ...(improve.style_notes.length === 0 ? {} : { styleNotes: improve.style_notes }),
        ...(improve.knowledge_drafts.length === 0 || !readable.has('private')
          ? {}
          : { knowledgeDrafts: improve.knowledge_drafts }),
        ...referralOf(persona),
        ...(outsideOnly
          ? { audience: 'outside' as const }
          : persona.audience === undefined
            ? {}
            : { audience: persona.audience }),
        ...(persona.playbook === undefined ? {} : { playbook: persona.playbook }),
      };
    };
    /**
     * The setup for one conversation. `call` is set when a conversation is starting with a known contact;
     * without it (the carrier's first line, before anyone is known) a mixed role names no assistant.
     */
    const screening = async (
      call?: { contactId: string; trying?: TriedAssistant },
      greeting?: 'pick' | 'kept',
    ): Promise<ScreeningSetup> => {
      try {
        const loaded = await withOwnPhone(await source.load(), async () => (await readOperatorPhone(home)).number);
        // An assistant tried before it is saved (PANT-3532) answers in place of the pairing, picks nothing and
        // is not counted for any assistant.
        const trying = call?.trying;
        // Who answers (PANT-3333, D108): fixed here, from the stored pairing and what brought the call only.
        // A role with several assistants picks here too, before the first word, and keeps a person's pick
        // (PANT-3359). A try-it conversation picks but keeps nothing. A meeting never picks here: a mixed role's
        // meeting names the assistant picked at booking (PANT-3387), so the invitation, the name in the room and
        // the voice agree.
        const asked = typeof deps.path.assistant === 'function' ? await deps.path.assistant() : deps.path.assistant;
        const paired =
          trying === undefined
            ? await assistantForCall(
                home,
                slug,
                asked,
                call === undefined || meeting !== undefined
                  ? undefined
                  : deps.trial === undefined
                    ? { picks: store, contactId: call.contactId }
                    : { picks: store },
              )
            : undefined;
        if (paired?.refused !== undefined) {
          warn(
            undefined,
            `${slug} does not allow assistant ${paired.refused}; its default ${paired.assistant.slug} answers.`,
          );
        }
        const characterOwner =
          trying !== undefined ? trying.character : paired === undefined ? slug : paired.assistant.character;
        const character = characterOwner === null ? null : readCharacter(home, characterOwner);
        // Before anyone is known a mixed role cannot say which assistant will answer: it greets in the role's name.
        const unnamed = call === undefined && paired?.pairing.mix !== undefined && typeof asked !== 'string';
        const worn =
          trying !== undefined
            ? wearAssistant(
                loaded,
                { name: trying.name, personality: { tone: trying.tone, bio: trying.bio } },
                personaOfCharacter(character),
              )
            : paired === undefined || unnamed
              ? loaded
              : wearAssistant(loaded, paired.assistant, personaOfCharacter(character));
        const setup =
          paired === undefined || unnamed
            ? worn
            : {
                ...worn,
                assistantPick: {
                  assistant: paired.assistant.slug,
                  // A meeting's assistant picked from the mix at booking counts as the mix's (PANT-3387).
                  from:
                    paired.from === 'requested' && deps.path.assistantFrom !== undefined
                      ? deps.path.assistantFrom
                      : paired.from,
                },
              };
        const persona = paired === undefined && trying === undefined ? personaOfCharacter(character) : undefined;
        const document = await deps.settings.document(store);
        // The receptionist's own chattiness, read as each conversation starts; absent, the character's applies.
        const chattiness = chattinessSettingOf(document);
        const withPersona = persona ? { ...setup, characterPersona: persona } : setup;
        const withManner = chattiness === undefined ? withPersona : { ...withPersona, chattiness };
        // The order the improvement loop chose for the screening questions (PANT-3316); the rest keep their place.
        const ordered = {
          ...withManner,
          questions: inQuestionOrder(withManner.questions, improveOf(document).question_order),
        };
        const findings = await meeting?.research?.();
        const desk =
          findings === undefined ? await frontDesk(document) : { ...(await frontDesk(document)), research: findings };
        const configured = deps.trial === undefined ? { ...ordered, desk } : trialSetup(ordered, desk);
        if (meeting === undefined) {
          // A typed conversation has no first words to vary, and an assistant that is only tried has no list yet.
          if (call === undefined || greeting === undefined || trying || deps.path.channelKind === 'message')
            return configured;
          const line = await greetingOf(call.contactId, greeting, configured, paired);
          return line === undefined ? configured : { ...configured, greeting: line, greetingPicked: true };
        }
        // A meeting hears the character's name, as the opening line and the shown name say (PANT-2801).
        // In a meeting whom it answers for is said apart, so the assistant's name is the one it goes by.
        const { assistantName: _apart, ...inMeeting } = configured;
        const named = {
          ...inMeeting,
          personAnswer: personAnswerOf(configured),
          ...(meeting.greeted === true ? { greetingPicked: true } : {}),
          receptionistName:
            paired !== undefined
              ? paired.assistant.name
              : (meeting.speakingName ?? meetingSpeakingName(configured.receptionistName, character)),
        };
        const forward = meeting.mayForward && meeting.allowed?.('forward') !== false;
        meeting.offers?.('forward', forward && named.forwardTargets.length > 0);
        return !forward ? { ...named, forwardTargets: [] } : named;
      } catch (error) {
        throw new ReceptionistNotReadyError(
          `${slug} has no usable screening settings (${(error as Error).message}); run the setup wizard for it.`,
        );
      }
    };

    /** This call's own greeting (PANT-3657), or undefined for today's line. It never keeps a call from being answered. */
    const greetingOf = async (
      contactId: string,
      how: 'pick' | 'kept',
      setup: ScreeningSetup,
      paired: Awaited<ReturnType<typeof assistantForCall>>,
    ): Promise<string | undefined> => {
      try {
        if (how === 'kept') return await keptGreeting(store, contactId, clock.now());
        const picked = await greetingForCall(
          home,
          paired?.assistant.slug ?? slug,
          {
            audience: paired?.pairing.audience ?? (await roleAudienceOf(home, slug)),
            receptionistName: setup.receptionistName,
            assistantName: setup.assistantName,
          },
          // A try-it conversation hears the list and keeps nothing.
          deps.trial === undefined ? { kept: { picks: store, contactId }, now: clock.now() } : {},
        );
        return picked?.line;
      } catch (error) {
        warn(error, 'the greeting could not be picked; the usual first words are said');
        return undefined;
      }
    };

    /** The stored setup with the persona being tried on top (PANT-3007). */
    const trialSetup = (setup: ScreeningSetup, desk: FrontDesk): ScreeningSetup => {
      const tried = deps.trial?.persona() ?? {};
      const fillers = tried.fillers ?? desk.fillers;
      return {
        ...setup,
        ...(tried.chattiness === undefined ? {} : { chattiness: tried.chattiness }),
        desk: { ...desk, fillers, ...(tried.offers === undefined ? {} : { offers: tried.offers }) },
      };
    };

    // What no reply may carry: every protected value of the adapters this receptionist uses, and
    // the names of its model. Read again as each session starts, so a rotated key is covered.
    let secrets: string[] = [];
    let names: string[] = [];
    const refreshForbidden = async (): Promise<void> => {
      const held = await heldSecretsOf(runtime, registry, slug);
      secrets = [...(deps.extraSecrets ?? []), ...held.secrets];
      names = held.names;
    };

    const safety = createSafetyFactories({
      limits: deps.limits,
      clock,
      secrets: () => secrets,
      internalNames: () => names,
    });

    const memory = runtime.memory(slug);
    const answers = createAnswersProvider({
      publicKnowledge: publicKnowledgeFor(store),
      levelSearch: levelSearchFor(store, audience, { outsideOnly }),
      settings: () => deps.settings.document(store),
    });
    const accounts = createAccountsProvider({
      memory,
      settings: () => deps.settings.document(store),
      outsideOnly,
    });

    const modelFailed = deps.modelFailed ?? ((error: LlmError) => warn(error, 'the model did not answer'));
    const storedModel = async (): Promise<LlmAdapter> => {
      // A replayed script that ran out is no model the operator could mend.
      if (deps.llm !== undefined) return deps.llm;
      const resolved = await runtime.resolver.get(slug, 'llm');
      if (!resolved.ok) {
        throw new ReceptionistNotReadyError(
          `${slug} has no usable model (${resolved.reason}); run the setup wizard for it, or cardea settings adapter ${slug} llm <adapter>.`,
        );
      }
      return reportingModel(resolved.instance as LlmAdapter, modelFailed);
    };

    /** Room to think: the deep model's thinking counts against its output tokens (PANT-3537). */
    const DEEP_THINKING = { thinking: 'low', maxOutputTokens: 4000 } as const;
    /**
     * The deep thinker behind the front model (PANT-2904, PANT-3537), with its own budget: the one
     * `brain.model` names, or the stronger model of the front model's own company. Undefined with
     * `brain.mode quick`, when there is no stronger model, or when the chosen one cannot be opened.
     */
    const brainModel = async () => {
      const document = await deps.settings.document(store);
      const settings = brainOf(document);
      let base: LlmAdapter | undefined = deps.llm;
      if (base === undefined) {
        const resolved = await runtime.resolver.get(slug, 'llm');
        base = resolved.ok ? (resolved.instance as LlmAdapter) : undefined;
      }
      if (base === undefined) return undefined;
      const front = base;
      const named = deepModelOf(settings, { adapter: front.id, model: front.model ?? '' });
      if (named === undefined) return undefined;
      const llm = await openNamedModel({ runtime, registry }, slug, named, async () => front, front.id);
      if (llm === undefined) return undefined;
      return {
        llm: reportingModel(llm, modelFailed),
        timeoutMs: settings.timeout_ms,
        maxThoughts: settings.max_thoughts,
        ...DEEP_THINKING,
      };
    };
    const onThought = (sessionId: string, event: ThoughtEvent) => {
      const bus = deps.live?.bus;
      const ref = bus?.session(sessionId);
      if (!bus || !ref || ref.scopeId !== slug) return;
      const { thought } = event;
      emitSafely(bus, {
        ...ref,
        type: 'thought.changed',
        data: {
          thoughtId: thought.id,
          change: event.type,
          kind: thought.kind,
          status: thought.status,
          ...(thought.found === undefined ? {} : { found: thought.found }),
          ...(thought.failure === undefined ? {} : { failure: thought.failure }),
          ...(event.ms === undefined ? {} : { ms: Math.max(0, Math.round(event.ms)) }),
        },
        untrusted: {
          question: untrustedText(thought.question, 'assistant'),
          ...(thought.answer === undefined ? {} : { answer: untrustedText(thought.answer, 'brain') }),
        },
      });
    };

    // A model server on this machine drops an idle model and needs seconds to load it again, which the
    // first turn would spend in silence and an apology. So it is loaded while the greeting is spoken
    // (and for a phone at start, phone/start-hook.ts). Nothing waits for it, and a real turn reports a failure.
    const closing = new AbortController();
    const warmUp = (model: LlmAdapter): void => {
      model.warm?.(closing.signal).catch((error) => {
        if (!closing.signal.aborted) warn(error, 'the model could not be loaded ahead of a conversation');
      });
    };

    const onChange = deps.live === undefined ? undefined : recordingReports(deps.live.bus);
    const sessions = createRecordingSessions({
      warn,
      clock,
      onAudioFailed: (sessionId) =>
        onChange?.({ sessionId, from: 'recording', to: 'transcript_only', reason: 'carrier_failed' }),
      ...(meeting?.live === undefined ? {} : { sink: meeting.live }),
    });
    const audit = async (change: RecordingChange): Promise<void> => {
      await writeAudit(store, {
        kind: 'recording_state_changed',
        actor: change.reason === 'operator' ? 'operator' : 'system',
        receptionistId: store.receptionistId,
        at: change.at,
        sessionId: change.sessionId,
        from: change.from,
        to: change.to,
        reason: change.reason,
        ...(change.surface === undefined ? {} : { surface: change.surface }),
      });
    };
    const reported = onChange === undefined ? {} : { onChange };
    const callPolicy = recordingPolicyOf(store);
    const recording = createHostRecording({
      receptionist: slug,
      async policy() {
        const chosen = await callPolicy();
        // An unanswered question still refuses every conversation, a meeting's too.
        return meeting === undefined || chosen.audioDefault === null
          ? chosen
          : { ...chosen, audioDefault: meeting.recordAudio };
      },
      ...(meeting === undefined ? {} : { meeting: true, ownAnnouncement: true }),
      ...(meeting?.silent === undefined ? {} : { silent: meeting.silent }),
      ...(meeting?.unkept === undefined ? {} : { unkept: meeting.unkept }),
      ...(meeting?.toldOfSound === undefined ? {} : { toldOfSound: meeting.toldOfSound }),
      channelId: deps.path.channelId,
      runtimeAudioRecording: deps.path.runtimeAudioRecording,
      sessions,
      callerStop: createRecordingControl({ sessions, reason: 'caller_request', audit, ...reported }),
      ...(deps.recorder === undefined ? {} : { recorder: deps.recorder }),
      ...(meeting?.live === undefined ? {} : { silenced: meeting.live.silenced }),
      warn,
    });

    // What the call record keeps besides the outcome, gathered as each session starts.
    const started = new Map<
      string,
      {
        startedAt: string;
        rulesHash: string;
        modelId: string;
        contactId: string;
        assistant?: NonNullable<ScreeningSetup['assistantPick']>;
        greeted: boolean;
      }
    >();
    let modelId = 'unknown';
    const facts = (sessionId: string): CallFacts => {
      const begun = started.get(sessionId);
      started.delete(sessionId);
      meeting?.live?.closing(sessionId);
      const continues = meeting?.live?.continues(sessionId);
      const kept = sessions.facts(sessionId);
      sessions.forget(sessionId);
      const startedAt = begun?.startedAt ?? new Date(clock.now()).toISOString();
      return {
        ...UNKNOWN_CALL_FACTS,
        startedAt,
        channelId: deps.path.channelId,
        runtimeId: deps.path.runtimeId,
        modelId: begun?.modelId ?? modelId,
        rulesHash: begun?.rulesHash ?? 'unknown',
        ...(begun?.assistant === undefined ? {} : { assistant: { ...begun.assistant, contactId: begun.contactId } }),
        ...(begun?.greeted === true ? { greetedContact: begun.contactId } : {}),
        ...(deps.path.meeting === undefined
          ? {}
          : {
              meeting: { ...deps.path.meeting.facts(), ...(continues === undefined ? {} : { continues }) },
            }),
        ...(kept === undefined
          ? { recordingState: 'off' as const }
          : {
              recordingState: kept.recordingState,
              recordingMode: kept.recordingMode,
              turns: kept.turns,
              ...(kept.beganStopped === undefined ? {} : { beganStopped: kept.beganStopped }),
              ...(kept.transcriptStoppedAtTurn === undefined
                ? {}
                : { transcriptStoppedAtTurn: kept.transcriptStoppedAtTurn }),
              ...(kept.audioRecordingId === undefined ? {} : { audioRecordingId: kept.audioRecordingId }),
              // How far into the call the audio begins, so a transcript line can be played (s7-recording-playback).
              ...(kept.audioLeadMs === undefined ? {} : { audioLeadMs: kept.audioLeadMs }),
              ...(kept.audioEndMs === undefined ? {} : { audioEndMs: kept.audioEndMs }),
              ...(kept.moreAudioRecordingIds === undefined
                ? {}
                : { moreAudioRecordingIds: kept.moreAudioRecordingIds }),
            }),
      };
    };
    const now = () => new Date(clock.now()).toISOString();

    const embeddingsAdapter = async (): Promise<EmbeddingsAdapter | undefined> => {
      const resolved = await runtime.resolver.get(slug, 'embeddings');
      return resolved.ok ? (resolved.instance as EmbeddingsAdapter) : undefined;
    };

    // After a call is written, it can be searched and its caller's card is updated. Nothing waits for it:
    // what this process does not finish is done at the next start (core/caller-cards.ts).
    const index = createRecallIndex({
      store,
      ...(store.installMemory !== undefined ? { installMemory: store.installMemory } : {}),
      receptionistId: store.receptionistId,
      memory,
      embeddings: embeddingsAdapter,
      fixedLines: async () => fixedLinesOf(await source.load()),
      warn,
      signal: closing.signal,
    });
    const cards = createCardQueue({
      store,
      receptionistId: store.receptionistId,
      memory,
      llm: storedModel,
      warn,
      signal: closing.signal,
    });
    const updates = new Set<Promise<void>>();
    /** The call's own contact proposal while it is being held, so a heard-out filing lands in the same row. */
    const offering = new Map<string, Promise<void>>();
    // A call that learned who the person is offers them to the contact book, held for the operator unless
    // `contacts_sink.auto_send` is on (PANT-2881). A meeting offers its people itself, a typed chat is not a call.
    const offersContacts =
      deps.path.meeting === undefined &&
      deps.path.channelKind !== 'message' &&
      deps.path.channelId !== LOCAL_CHANNEL_ID;
    // The seller and partner state of each call, for the one-pager it asks for when it ends (PANT-3530).
    const turnStates = new Map<string, CallTurnStates>();
    const keepTurnStates = (sessionId: string, states: CallTurnStates): void => {
      if (!offersContacts) return;
      // A session that never ends through `rememberAfter` is not kept for good.
      if (turnStates.size >= 500) turnStates.delete(turnStates.keys().next().value as string);
      turnStates.set(sessionId, states);
    };
    const rememberAfter = (entry: {
      sessionId: string;
      contactId?: string;
      callerAssurance?: string;
      outcome?: CallOutcome;
      message?: MessageRecord;
      summary?: string;
    }): void => {
      const states = turnStates.get(entry.sessionId);
      turnStates.delete(entry.sessionId);
      // An interview fills a draft: no caller card, no search index, no contact offered.
      if (interviews.delete(entry.sessionId)) {
        const undo = store.run('delete from card_updates where call_id = ?', [entry.sessionId]).then(
          () => {},
          (error: unknown) => warn(error, 'an interview was left waiting for a caller card'),
        );
        const tracked = undo.finally(() => updates.delete(tracked));
        updates.add(tracked);
        return;
      }
      const tasks: Promise<unknown>[] = [index.add(entry.sessionId), cards.run(entry.sessionId)];
      if (offersContacts && entry.contactId !== undefined && entry.outcome !== undefined) {
        const call = {
          sessionId: entry.sessionId,
          contactId: entry.contactId,
          outcome: entry.outcome,
          message: entry.message,
          summary: entry.summary,
        };
        const asked =
          onePagerKindOf(states) === undefined
            ? undefined
            : askForOnePagerAfterCall(
                {
                  store,
                  slug,
                  now,
                  warn,
                  // Over this call's own connection; the running service's dispatch timer drafts the email.
                  dispatch: async (fn) =>
                    fn(
                      createDispatchEngine({
                        store,
                        slug,
                        dial: undefined,
                        drivers: dispatchDrivers(slug, store, undefined),
                        connections: () => dispatchSettings.connections(store),
                        expireDays: await dispatchSettings.expireDays(store),
                      }),
                    ),
                },
                { call, note: entry.message?.note, states },
              );
        // After the ask, which knows the email address, so the call stays one row with everything in it.
        const offer = Promise.resolve(asked).then(() =>
          offerCallContact({ store, slug, registry, resolver: runtime.resolver as never, now, warn }, call),
        );
        const sessionId = entry.sessionId;
        offering.set(sessionId, offer);
        void offer.finally(() => offering.delete(sessionId));
        tasks.push(offer);
      }
      if (
        store.installMemory !== undefined &&
        entry.contactId !== undefined &&
        (entry.callerAssurance === 'carrier_attested' || entry.callerAssurance === 'verified')
      ) {
        tasks.push(
          store.installMemory.setLastReceptionist(entry.contactId, store.receptionistId, now()).catch((error) => {
            warn(error, 'could not record last_receptionist for caller');
          }),
        );
      }
      for (const work of tasks) {
        const update = work.then(
          () => {},
          () => {},
        );
        const tracked = update.finally(() => updates.delete(tracked));
        updates.add(tracked);
      }
    };

    const takeoverOf = (live: LiveSide, output: OperatorOutput): TakeoverService =>
      createTakeoverService({
        output,
        clock,
        timers: realTimers,
        bus: live.bus,
        screening,
        secrets: () => secrets,
        // The call record's transcript has what was said to the caller, and whose line it was.
        onSpoken: (sessionId, text, by) =>
          sessions.noteTurn(sessionId, by === 'operator' ? 'operator' : 'assistant', text),
        async audit({ sessionId, action, by }) {
          await writeAudit(store, {
            kind: 'takeover_action',
            actor: by === undefined ? 'system' : 'operator',
            receptionistId: store.receptionistId,
            at: now(),
            sessionId,
            action,
            ...(by === undefined ? {} : { surface: by.via, via: by.via }),
            ...(by?.tokenId === undefined ? {} : { tokenId: by.tokenId }),
            ...(by?.client === undefined ? {} : { client: by.client }),
          });
        },
        warn,
      });

    const takeover = deps.live && deps.operator ? takeoverOf(deps.live, deps.operator) : undefined;
    /** A decided forward asks a paired device, when `handover.ring` says so and there is one (s12-push). */
    const handoverOf = (live: LiveSide): LiveHandover | undefined => {
      const push = live.handover?.(slug);
      if (push === undefined) return undefined;
      return createLiveHandover({
        bus: live.bus,
        timers: realTimers,
        applies: push.applies,
        notify: push.notify,
        ring: async () => handoverRingOf(await deps.settings.document(store)),
        waitSeconds: async () => handoverWaitSecondsOf(await deps.settings.document(store)),
        screening,
      });
    };
    const handover = takeover === undefined || deps.live === undefined ? undefined : handoverOf(deps.live);

    /** What steers a conversation from outside the model: the operator, and in a meeting its own rules. */
    const steered = (inner: ConversationHost): ConversationHost => {
      const held = takeover === undefined ? inner : withTakeover(inner, takeover, handover);
      return meeting?.wrap(held) ?? held;
    };

    /** The keypad filter of each live call, so that what it holds is published covered. */
    const filters = new Map<string, PairingFilter>();
    const elevationFilters = new Map<string, ElevationFilter>();
    /** The setup interviews held here; what one says is a draft, not something to remember a caller by. */
    const interviews = new Map<string, Pick<IntakeSession, 'mask'>>();
    const { pairing } = deps;

    const trialOnly = (options: ConversationHostDeps): ConversationHostDeps =>
      deps.trial === undefined
        ? options
        : { ...withoutCallers(options), ...(deps.trial.run === undefined ? {} : { intake: deps.trial.run }) };

    let nextId = 0;
    const onSignal = (sessionId: string, signal: 'booked' | 'ask_again' | 'refused') => {
      const bus = deps.live?.bus;
      const ref = bus?.session(sessionId);
      if (bus && ref && ref.scopeId === slug)
        emitSafely(bus, { ...ref, type: 'conversation.signal', data: { signal } });
    };
    /**
     * The provider's free times the calendar policy lets through (S13.6): busy times are read across the
     * receptionist's calendar and the policy's `busy_calendars`; when one cannot be read, nothing is offered.
     */
    const allowedByPolicy = async (
      policy: CalendarPolicy,
      slots: readonly BookingSlot[],
      signal: AbortSignal,
      noticeHours: number | undefined,
      daysAhead: number | undefined,
    ): Promise<BookingSlot[]> => {
      const now = clock.now();
      const window = {
        from: new Date(now).toISOString(),
        to: new Date(now + (daysAhead ?? 14) * 86_400_000 + 86_400_000).toISOString(),
      };
      let busy: BusyResult = { intervals: [], complete: true };
      // No calendar set up: the policy alone decides. A calendar that could not be opened: busy times are unknown.
      const calendar = await Promise.resolve()
        .then(() => runtime.resolver.get(slug, CALENDAR_CAPABILITY))
        .catch(() => 'failed' as const);
      if (calendar === 'failed') return [];
      if (calendar.ok) {
        busy = await busyAcross(
          [{ reader: calendar.instance as CalendarReader, calendars: policy.busy_calendars }],
          window,
          signal,
        );
      }
      if (!busy.complete) return [];
      const opts = { policy, busy: busy.intervals, now, ...(noticeHours === undefined ? {} : { noticeHours }) };
      return slots.filter((slot) => refusalOf(opts, Date.parse(slot.start)) === undefined);
    };
    const buildHost = (outcomeSink: OutcomeSink): HostedConversationHost =>
      createConversationHost(
        trialOnly({
          recording,
          ...(meeting === undefined ? {} : { farewell: MEETING_FAREWELL_LINE }),
          async loadConfig(ctx) {
            await refreshForbidden();
            const config = await screening(
              ctx === undefined
                ? undefined
                : {
                    contactId: ctx.contact.contactId,
                    ...(ctx.trying === undefined ? {} : { trying: ctx.trying }),
                  },
              deps.path.answeredBefore === true ? 'kept' : 'pick',
            );
            const document = await deps.settings.document(store);
            const sellers = deps.sellers ?? storedSellers(document);
            if (meeting !== undefined) {
              // Closing lines written for the phone that speak of calling are not said in a meeting (PANT-3754).
              const closing = Object.fromEntries(
                Object.entries(config.closingLines).map(([key, line]) => [
                  key,
                  meetingClosingLine(line, DEFAULT_CLOSING_LINES[key as keyof typeof DEFAULT_CLOSING_LINES]),
                ]),
              ) as typeof config.closingLines;
              const met = { ...config, closingLines: closing };
              // In a meeting nobody is declined as a seller: several may speak, and none is vouched for. One it
              // screens or hosts hears a seller or a would-be partner out (PANT-3540); as a guest it hears nobody out.
              // Nobody in a meeting is on a list or counts as urgent, so a narrower choice than "those who fit" puts
              // nobody through from one (PANT-3738).
              const reached = putThroughOf(document).through === 'fit' ? met : { ...met, forwardTargets: [] };
              return sellers.handling === 'hear_out' && meetingStance !== 'meeting' ? { ...reached, sellers } : reached;
            }
            // Who always or never gets through is read from the channel's contact id, never from what the caller says.
            const callerRules = throughRulesOf(houseRulesOf(document as Parameters<typeof houseRulesOf>[0]), {
              contact: ctx?.contact,
              salt,
              atMs: clock.now(),
              timeZone: bookingOf(document as Parameters<typeof bookingOf>[0]).time_zone,
            });
            const allowed = allowedThrough(putThroughOf(document).through, callerRules);
            const houseRules = {
              ...storedHouseRules(document),
              ...callerRules,
              ...(allowed.onlyUrgent ? { onlyUrgent: true as const } : {}),
            };
            const reached = allowed.targets ? config : { ...config, forwardTargets: [] };
            // "Send them to me" (PANT-3540): a seller or a would-be partner is screened like anyone else.
            return sellers.handling === 'send_through'
              ? { ...reached, houseRules }
              : { ...reached, sellers, houseRules };
          },
          async llm() {
            const stored = await storedModel();
            // Somebody is waiting on the line: a hosted model that stalls is asked a second time (PANT-3314). A model
            // on this machine (it has `warm`) would only get slower, and a typed channel can wait.
            const hosted = deps.llm === undefined && stored.warm === undefined;
            const model = hosted && deps.path.channelKind !== 'message' ? hedgedModel(stored) : stored;
            modelId = modelIdOf(model);
            warmUp(model);
            return deps.turnModel?.(model) ?? model;
          },
          ...(deps.sellerState === undefined ? {} : { sellerState: deps.sellerState }),
          // `meetings.stance` `auto` moves between host and guest while the meeting runs: only a host hears out.
          ...(typeof meetingStance === 'function' ? { sellersActive: () => meetingStance() === 'host' } : {}),
          // A heard-out seller or would-be partner is filed as a draft contact, with a held ask for one page (PANT-3540).
          heardOut: (heard, call) =>
            fileHeardOutCaller(
              {
                home,
                store,
                slug,
                kind: heardInKind({
                  meeting: meeting !== undefined,
                  channelKind: deps.path.channelKind,
                  channelId: deps.path.channelId,
                }),
                now,
                warn,
                before: async (sessionId) => offering.get(sessionId),
              },
              heard,
              call,
            ),
          turnStates: keepTurnStates,
          summaryLlm: storedModel,
          ...(meeting?.recordSummary && { recordSummary: meeting.recordSummary }),
          brain: brainModel,
          onThought,
          answers,
          accounts,
          receptionistType: async () => ((await deps.settings.document(store)).type as TypeId) ?? 'incoming-calls',
          onSignal,
          calendarPolicy: async ({ sessionId, identity }) => {
            // Read as each conversation starts, so an import applies from the next one (S13.5).
            const stored = readCalendarPolicy(home, slug);
            if (stored === undefined) return undefined;
            const decision = await recipientTier(
              stored.policy,
              identity ?? { kind: 'unknown' },
              storedContactLevels(store),
            );
            return createSessionPolicy({
              policy: stored.policy,
              decision,
              // A page is written only on a typed channel; a call never hears a link read out (PANT-2727).
              offerPage: deps.path.channelKind === 'message' && meeting === undefined,
              onRefused: (refusal) =>
                deps.live?.bus.publish({
                  scopeId: slug,
                  sessionId,
                  channel: { id: deps.path.channelId, kind: deps.path.channelKind ?? 'live' },
                  type: 'policy.refused',
                  data: { ...refusal },
                }),
            });
          },
          booking: async ({ contact, sessionId, calendarPolicy }) => {
            meeting?.offers?.('book', false);
            if (meeting?.allowed?.('book') === false) return undefined;
            const doc = (await deps.settings.document(store)) as {
              booking?: Parameters<typeof bookingOf>[0]['booking'];
            };
            const stored = bookingOf(doc);
            if (stored.mode === 'off') return undefined;
            // Several people may speak: a meeting offers times only where hold_in_meetings is on, and the
            // session books one straight away only under D113 (book mode, confirmed or verified person).
            if (meeting !== undefined && !stored.hold_in_meetings) return undefined;
            let adapter: BookingAdapter | undefined;
            try {
              const resolved = await runtime.resolver.get(slug, BOOKING_CAPABILITY);
              if (resolved.ok) adapter = resolved.instance as BookingAdapter;
            } catch {
              return undefined;
            }
            if (!adapter) return undefined;
            // A provider with a single meeting type offers it when none is chosen (PANT-3418).
            const cfg = withDefaultEventType(stored, adapter);
            if (!cfg.event_type) return undefined;
            meeting?.offers?.('book', true);
            // Only a phone caller can request delivery. Missing email must not disable picking a time.
            let linkSender: LinkSender | undefined;
            if (cfg.mode === 'book' && meeting === undefined && deps.path.channelId.startsWith('channel.phone-')) {
              try {
                const email = await runtime.resolver.get(slug, 'email');
                if (email.ok) linkSender = email.instance as LinkSender;
              } catch {
                // An unavailable sender leaves the session without a link offer.
              }
            }
            const bookingStore = await openBookingStore(store);
            const session = createBookingSession({
              inMeeting: meeting !== undefined,
              onSignal: (signal) => onSignal(sessionId, signal),
              adapter,
              store: bookingStore,
              ...(linkSender ? { linkSender } : {}),
              onRequested: (request) => deps.live?.bookingRequested?.(slug, request),
              // In a meeting `book` mode books only for a confirmed or verified person; the session holds the
              // rest (D113). `hold` stays hold.
              settings: cfg,
              contact,
              now: () => clock.now(),
              ...(calendarPolicy === undefined
                ? {}
                : {
                    guardLink: (url: string) => calendarPolicy.guardText(url, 'booking_link'),
                    allowSlots: (slots: readonly BookingSlot[], signal: AbortSignal) =>
                      allowedByPolicy(calendarPolicy.policy, slots, signal, cfg.notice_hours, cfg.days_ahead),
                  }),
            });
            // Not awaited: the caller is answered at once, and the times join the conversation when they are
            // there. Without them it runs as one that does not book.
            session.refreshOffers(AbortSignal.timeout(10_000)).catch(() => {
              warn(
                new Error('Booking availability unavailable'),
                'Could not list free times. Run cardea doctor to check booking.',
              );
            });
            return session;
          },
          memory,
          receptionistId: store.receptionistId,
          ...(store.sharedMemory !== undefined ? { sharedMemory: store.sharedMemory } : {}),
          ...(deps.threadHistory ? { threadHistory: deps.threadHistory } : {}),
          // On a call or in a meeting the booking session offers times; here somebody reads the answer first.
          ...(deps.path.channelKind === 'message' && deps.trial === undefined
            ? {
                freeDay: (contactId: string, words: string) =>
                  freeDay(store, {
                    contactId,
                    words,
                    salt,
                    now: clock.now(),
                    policy: readCalendarPolicy(home, slug)?.policy,
                    warn,
                  }),
              }
            : {}),
          mentionFirst: async () => mentionFirstOf(await deps.settings.document(store)),
          earlyAnswer: async () => earlyAnswerOf(await deps.settings.document(store)),
          // Only this line has a voice of ours that can start before the reply is whole (PANT-4120).
          wordsAhead:
            meeting === undefined && deps.path.channelId === PLIVO && deps.path.runtimeId === CARRIER_SPEECH_RUNTIME_ID,
          recall: {
            memory,
            vectors: { store: store.installMemory ?? store, embeddings: embeddingsAdapter },
            last: (contact) => lastConversation(store, contact),
            settings: async () => recallOf(await deps.settings.document(store)),
            receptionistId: store.receptionistId,
            ...(store.sharedMemory !== undefined ? { sharedMemory: store.sharedMemory } : {}),
            skipped: (sessionId, reason) =>
              deps.live?.bus.publish({
                scopeId: slug,
                sessionId,
                channel: { id: deps.path.channelId, kind: deps.path.channelKind ?? 'live' },
                type: 'memory.skipped',
                data: { reason },
              }),
          },
          intake: async ({ name, sessionId, contact }) => {
            const announced = meeting?.announcement?.();
            // The install's setup chat on this call (PANT-3398): the same draft the start page shows and changes.
            if (name === SETUP_CHAT_INTAKE) {
              const chats = createSetupChats({ registry, env: {}, warn });
              const chat = await chats.start(home, { fresh: false });
              const run = createSetupCall({ chats, home, chat, clock, warn });
              interviews.set(sessionId, run.session);
              return { ...run, ...(announced === undefined ? {} : { announced }) };
            }
            const drafts = createIntakeStore(store, now);
            const { checklist, resumed } = await drafts.begin(name, contact.contactId);
            const session = createIntakeSession({
              interviewName: name,
              checklist,
              resumed,
              clock,
              save: (held, finished) => drafts.save(name, held, finished),
              typed: () => drafts.typed(name),
              warn,
            });
            interviews.set(sessionId, session);
            return { session, ...(announced === undefined ? {} : { announced }) };
          },
          clock,
          newId: () => `c${clock.now().toString(36)}${(++nextId).toString(36)}${randomSuffix()}`,
          outcomeSink,
          guardFactory(info) {
            const rulesHash = createHash('sha256').update(info.rulesText, 'utf8').digest('hex');
            meeting?.live?.described(info.sessionId, {
              contactId: info.contact.contactId,
              channelId: deps.path.channelId,
              runtimeId: deps.path.runtimeId,
              modelId,
              rulesHash,
            });
            started.set(info.sessionId, {
              startedAt: new Date(clock.now()).toISOString(),
              rulesHash,
              modelId,
              contactId: info.contact.contactId,
              ...(info.config.assistantPick === undefined ? {} : { assistant: info.config.assistantPick }),
              greeted: info.config.greetingPicked === true,
            });
            return safety.guardFactory(info);
          },
          monitorFactory: safety.monitorFactory,
          ...(deps.path.realtime === undefined
            ? {}
            : { realtime: { costMapping: deps.path.realtime.costMapping, guardOptions: safety.guardOptions } }),
          limits: deps.limits,
          ...(pairing === undefined || meeting !== undefined
            ? {}
            : {
                pairing: ({ sessionId, contact, live }) => {
                  const filter = createPairingFilter({ phone: pairing, contact, live, clock, warn });
                  filters.set(sessionId, filter);
                  live.signal.addEventListener('abort', () => filters.delete(sessionId), { once: true });
                  return filter;
                },
              }),
          elevation: async ({ sessionId, contact, internalCall }) => {
            const doc = (await deps.settings.document(store)) as {
              knowledge?: Parameters<typeof elevationOf>[0]['knowledge'];
            };
            const settings = elevationOf(doc);
            if (!settings.passphrase && !settings.internal_call) return undefined;
            const filter = createElevationFilter({
              contact,
              settings,
              ...(internalCall !== undefined ? { internalCall } : {}),
              // Read as the session starts, so a rotated phrase counts from the next call.
              passphrase: settings.passphrase
                ? await runtime.access.secretsFor(slug, elevationSecretOwner).get('PASSPHRASE')
                : undefined,
              // In a meeting others may listen from the start: no passphrase unlock is offered (D94).
              sharedRoom: meeting !== undefined,
              onEvent: (data) => {
                deps.live?.bus.publish({
                  scopeId: slug,
                  sessionId,
                  channel: { id: deps.path.channelId, kind: deps.path.channelKind ?? 'live' },
                  type: 'elevation.state',
                  data,
                });
              },
            });
            elevationFilters.set(sessionId, filter);
            return filter;
          },
          ...(takeover === undefined && meeting === undefined ? {} : { wrapEngine: steered }),
          ...(meeting === undefined
            ? {}
            : {
                policy: meetingScreeningPolicy(
                  (mode) => meeting.openingLine(mode),
                  meetingStance,
                  meeting.proposeEnd,
                  meeting.allowed,
                ),
              }),
        }),
      );

    /** A try-it conversation keeps nothing: only `alsoRecord` hears how it ended (PANT-3007). */
    const trialHost = (): HostedConversationHost =>
      buildHost({
        async record(entry) {
          await deps.alsoRecord?.record(entry);
        },
      });
    /** Without a live side: each outcome goes straight to the receptionist's file. */
    const quietHost = (): HostedConversationHost => {
      const stored = createSqliteOutcomeSink(store, { facts, now });
      return buildHost({
        async record(entry) {
          await stored.record(entry);
          rememberAfter(entry);
          await deps.alsoRecord?.record(entry);
        },
      });
    };
    /** With one: the same host publishes its events, and writes each call with them after it ended. */
    const liveHost = (live: LiveSide): HostedConversationHost => {
      const { alsoRecord } = deps;
      const composed = composeEvents({
        bus: live.bus,
        meta: {
          // The live operations and the event stream address a receptionist by its slug.
          scopeId: slug,
          channel: { id: deps.path.channelId, kind: deps.path.channelKind ?? 'live' },
          clock,
          runtimeId: deps.path.runtimeId,
          speech:
            deps.path.speech ??
            (() => (deps.path.realtime === undefined ? { stt: deps.path.runtimeId, tts: deps.path.runtimeId } : {})),
          opening: deps.path.opening ?? ((line) => line),
          covered: (sessionId, turn) =>
            interviews.get(sessionId)?.mask(turn) ??
            elevationFilters.get(sessionId)?.mask(turn) ??
            filters.get(sessionId)?.mask(turn),
          session: (sessionId, mode) => {
            const begun = started.get(sessionId);
            const kept = sessions.mode(sessionId);
            const canStart = takeover?.speaks === true && recording.audioStarter(sessionId) !== undefined;
            return {
              controls: [
                ...(takeover?.controls(mode) ?? []),
                'stop_recording',
                ...(canStart ? (['start_recording'] as const) : []),
              ],
              ...(kept === undefined ? {} : { recording: kept }),
              ...(begun === undefined ? {} : { modelId: begun.modelId, rulesHash: begun.rulesHash }),
            };
          },
        },
        host: ({ outcomeSink }) => buildHost(outcomeSink as OutcomeSink),
        record: {
          store,
          journal: live.journal,
          facts,
          now,
          ...(deps.path.meeting?.disowned === undefined ? {} : { skip: deps.path.meeting.disowned }),
          async onStored(entry) {
            rememberAfter(entry);
            await alsoRecord?.record(entry);
          },
        },
      });
      // The event decorators pass on every member they do not act on, so a session is still a hosted one.
      return composed.host as HostedConversationHost;
    };
    const host = deps.trial !== undefined ? trialHost() : deps.live === undefined ? quietHost() : liveHost(deps.live);

    const operatorRecording: RecordingAccess = {
      ...createOperatorRecordingStop({ sessions, audit, ...reported }),
      ...createOperatorRecordingStart({
        sessions,
        audit,
        ...reported,
        audioStarter: (sessionId) => recording.audioStarter(sessionId),
        ...(takeover === undefined ? {} : { announce: takeover.announce }),
        // A meeting has words of its own.
        ...(meeting === undefined
          ? { announcement: async () => standaloneAnnouncement((await callPolicy()).wording) }
          : {}),
        warn,
      }),
    };
    const leave = deps.live?.join(slug, {
      recording: operatorRecording,
      ...(takeover === undefined ? {} : { takeover }),
    });

    /** The booking settings and the provider when this receptionist books at all; undefined otherwise. */
    const bookingSetup = async () => {
      const doc = (await deps.settings.document(store)) as { booking?: Parameters<typeof bookingOf>[0]['booking'] };
      const stored = bookingOf(doc);
      if (stored.mode === 'off') return undefined;
      const resolved = await Promise.resolve()
        .then(() => runtime.resolver.get(slug, BOOKING_CAPABILITY))
        .catch(() => undefined);
      if (resolved === undefined || !resolved.ok) return undefined;
      const adapter = resolved.instance as BookingAdapter;
      const cfg = withDefaultEventType(stored, adapter);
      if (!cfg.event_type) return undefined;
      return { adapter, cfg };
    };
    /** The free times a hosted call may hear, through the same booking session and policy as a call here. */
    const hostedTimes = async (contact: ContactRef, signal: AbortSignal, max: number) => {
      const setup = await bookingSetup();
      if (setup === undefined) return undefined;
      const { adapter, cfg } = setup;
      const policy = readCalendarPolicy(home, slug)?.policy;
      const bookingStore = await openBookingStore(store);
      const session = createBookingSession({
        adapter,
        store: bookingStore,
        settings: cfg,
        contact,
        now: () => clock.now(),
        ...(policy === undefined
          ? {}
          : {
              allowSlots: (slots: readonly BookingSlot[], inner: AbortSignal) =>
                allowedByPolicy(policy, slots, inner, cfg.notice_hours, cfg.days_ahead),
            }),
      });
      const offered = await session.refreshOffers(signal, max);
      return { cfg, bookingStore, slots: offered.map((o) => o.slot) };
    };
    const hosted: HostedCalls = {
      async finish(conversation, how, call) {
        const kept: CallFacts = {
          ...UNKNOWN_CALL_FACTS,
          startedAt: call.startedAt,
          channelId: deps.path.channelId,
          runtimeId: deps.path.runtimeId,
          modelId: call.modelId,
          rulesHash: call.rulesHash,
          recordingState: 'on',
          recordingMode: 'transcript_only',
          turns: call.turns,
        };
        const stored = createSqliteOutcomeSink(store, {
          facts: () => kept,
          now: () => call.endedAt,
          ...(call.ends === undefined ? {} : { ends: call.ends }),
        });
        const sink: OutcomeSink = {
          async record(entry) {
            await stored.record(entry);
            rememberAfter(entry);
            await deps.alsoRecord?.record(entry);
          },
        };
        return finishCall(
          {
            summary: { llm: await storedModel() },
            sink,
            memory,
            receptionistId: store.receptionistId,
            newMessageId: () => `m${clock.now().toString(36)}${(++nextId).toString(36)}${randomSuffix()}`,
            now: () => call.endedAt,
            ...(call.messageOnly === true ? { messageOnly: true } : {}),
            leftBehind: ({ history }, ended, message) =>
              leftBehindBy({
                message,
                said: history.flatMap((line) => (line.role === 'party' ? [line.text] : [])),
                facts: {},
                confirmed: message !== undefined,
                how: ended,
                from: call.ends?.from,
              }),
            withWayBack: wayBackFrom(call.ends?.from, () => []),
          },
          conversation,
          how,
        );
      },
      async freeTimes(signal, max) {
        const unknown: ContactRef = { contactId: '', assurance: 'claimed' };
        const found = await hostedTimes(unknown, signal, max).catch(() => undefined);
        return (found?.slots ?? []).map((slot) => ({
          start: slot.start,
          ...(slot.end === undefined ? {} : { end: slot.end }),
        }));
      },
      async askForTime(contact, request, signal) {
        const found = await hostedTimes(contact, signal, 200);
        if (found === undefined) return { held: false, why: 'booking_off' };
        const wanted = Date.parse(request.start);
        const slot = found.slots.find((s) => Date.parse(s.start) === wanted);
        if (slot === undefined || Number.isNaN(wanted)) return { held: false, why: 'not_free' };
        const held = await found.bookingStore.create({
          contactId: contact.contactId,
          eventTypeId: slot.eventTypeId,
          slotStart: slot.start,
          ...(slot.end === undefined ? {} : { slotEnd: slot.end }),
          state: 'requested',
          attendeeName: request.name?.trim() || 'Caller',
          attendeeTimeZone: found.cfg.time_zone,
          ...(request.note?.trim() ? { note: request.note.trim() } : {}),
          now: now(),
        });
        deps.live?.bookingRequested?.(slug, held);
        return { held: true, start: slot.start, ...(slot.end === undefined ? {} : { end: slot.end }) };
      },
    };

    let lastConfig: ScreeningSetup | undefined;
    return {
      host,
      hosted,
      books: async () => (await bookingSetup()) !== undefined,
      salt,
      async screening(call) {
        lastConfig = await screening(call);
        return lastConfig;
      },
      answering: (call) => screening(call, 'pick'),
      async assistantFor(call) {
        return (await screening(call)).assistantPick?.assistant;
      },
      recording,
      operatorRecording,
      noteSaid(sessionId, line) {
        if (takeover?.noted(sessionId, line) !== true) sessions.noteTurn(sessionId, 'assistant', line);
      },
      noteOpening: (sessionId, line) => sessions.noteTurn(sessionId, 'assistant', line),
      holds: (sessionId) => takeover?.holds(sessionId) ?? false,
      withholds: (text) => (lastConfig === undefined ? false : safety.withholds(lastConfig)(text)),
      async settle() {
        while (updates.size > 0) await Promise.all(updates);
      },
      async close() {
        closing.abort();
        leave?.();
        await Promise.all(updates);
        await close();
      },
    };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

/**
 * What a try-it conversation's host leaves out (PANT-3007): every reader and writer of a caller's memory (memory,
 * earlier conversations, the caller card, account records), recording, booking, keypad pairing, elevation and the
 * summary for the record. What is left is the stored rules, model, public knowledge, guard and monitor.
 */
function withoutCallers(options: ConversationHostDeps): ConversationHostDeps {
  const {
    memory: _memory,
    recall: _recall,
    mentionFirst: _mentionFirst,
    sharedMemory: _sharedMemory,
    threadHistory: _threadHistory,
    accounts: _accounts,
    recording: _recording,
    booking: _booking,
    pairing: _pairing,
    elevation: _elevation,
    // An interview is kept, and a try keeps nothing.
    intake: _intake,
    // The summary of a call is for its record, and a try keeps none: no model call is spent on it.
    summaryLlm: _summaryLlm,
    heardOut: _heardOut,
    turnStates: _turnStates,
    ...kept
  } = options;
  return kept;
}

function modelIdOf(adapter: Pick<LlmAdapter, 'id' | 'model'>): string {
  const name = adapter.model?.trim();
  if (!name) return adapter.id;
  return name.startsWith(`${adapter.id}/`) ? name : `${adapter.id}/${name}`;
}

function randomSuffix(): string {
  return Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, '0');
}

/** The stored `house_rules.*` settings a call runs under (PANT-3530), every default filled in. */
function storedHouseRules(document: ScreeningSettingsDocument): import('../contracts/index.js').HouseRules {
  const stored = houseRulesOf(document as Parameters<typeof houseRulesOf>[0]);
  return {
    pricesFromKnowledge: stored.prices_from_knowledge,
    askOnePager: stored.ask_one_pager,
    partnerDirection: stored.partner_direction,
    questionsFirst: {
      project: stored.questions_first_project,
      job: stored.questions_first_job,
      partner: stored.questions_first_partner,
      other: stored.questions_first_other,
    },
  };
}

/** The stored `sellers.*` settings as the seller limits read them (screening/seller-turn.ts). */
function storedSellers(document: ScreeningSettingsDocument): import('../contracts/index.js').SellersConfig {
  const stored = sellersOf(document as Parameters<typeof sellersOf>[0]);
  return {
    signs: stored.signs,
    keepLimit: stored.keep_limit,
    handling: stored.handling,
    askOnePager: houseRulesOf(document as Parameters<typeof houseRulesOf>[0]).ask_one_pager,
    ...(stored.standing_offer ? { standingOffer: stored.standing_offer } : {}),
  };
}
