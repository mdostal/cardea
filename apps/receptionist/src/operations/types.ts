// The operations layer (D27, R0.18). Every operator action is one `Operation` in one registry; the CLI,
// the operator API and the MCP server (F6b) are thin surfaces over it. Operations live in the
// application, never in the engine.
import type { Answers, DoctorFinding, Registry, Secret, TtsAdapter } from '@cardea/conversation';
import type { PublicKnowledgeReader } from '@cardea/conversation/public';
import type { ZodTypeAny, z } from 'zod';
import type { TtsVoice } from '../adapters/tts/voices.js';
import type { AccountRules, AccountRulesChange } from '../answers/account-rules.js';
import type { AnswerRules, AnswerRulesChange } from '../answers/rules.js';
import type { CallScore } from '../calls/judge.js';
import type { JudgeInput } from '../calls/judge-facts.js';
import type { CallRecordsAccess } from '../calls/records.js';
import type { TalkSessions } from '../channels/local/types.js';
import type { AccountMemoryAccess } from '../core/account-memory.js';
import type { CallImprover } from '../core/call-improve.js';
import type { CallJudge } from '../core/call-judge.js';
import type { CallerCardsAccess } from '../core/caller-cards.js';
import type { ContactsSinkAccess } from '../core/contacts-sink.js';
import type { MeetingContactServices } from '../core/meeting-contacts.js';
import type { MeetingCaptureServices } from '../core/meetings-capture.js';
import type { MeetingChatServices } from '../core/meetings-chat.js';
import type { MeetingFallbackServices } from '../core/meetings-fallback.js';
import type { MemoryMoveAccess } from '../core/memory-move.js';
import type { OwnModel } from '../core/own-model.js';
import type { RecordingWords } from '../core/recording-words.js';
import type { TrySessions } from '../core/stored-try.js';
import type { Thinking } from '../core/thinking.js';
import type { DataHandlingAccess } from '../data-handling/types.js';
import type { LiveCallsAccess } from '../events/live-calls.js';
import type { UntrustedSource } from '../events/types.js';
import type { ServiceAnswer } from '../home/ask-service.js';
import type { HomePath } from '../home/resolve.js';
import type { KnowledgeAccess } from '../knowledge/service.js';
import type { AuditActor, ConfirmedVia } from '../log/audit.js';
import type { MeetingStateEntry, MeetingStoreState, MeetingTarget, StoredMeeting } from '../meetings/store.js';
import type { SyncFailure } from '../meetings/sync-state.js';
import type { TranscriptStatus } from '../meetings/transcripts/status.js';
import type { Objection, StoredTry } from '../meetings/way-claims.js';
import type { WayIn } from '../meetings/way-in.js';
import type { HandWay } from '../meetings/ways.js';
import type { ServiceWays } from '../meetings/ways-list.js';
import type { OperatorAddressService } from '../operator-address/service.js';
import type { OperatorCalls } from '../operator-call/service.js';
import type { AskedTarget } from '../phone/forward-plan.js';
import type { NumberLook, NumberSearch } from '../phone/look.js';
import type { PhoneSetup, PhoneSetupOutcome } from '../phone/setup.js';
import type { PhoneAgentServices } from '../phone-agent/services.js';
import type { PublicAddressService } from '../public-address/service.js';
import type { PlayOptions, RecordingPlay } from '../recording/playback.js';
import type { ForwardTarget } from '../screening/config.js';
import type { ImproveBy, ImproveStore } from '../settings/improve-store.js';
import type { SetupChats } from '../setup-chat/service.js';
import type { RestateResult } from '../share/restate.js';
import type { Slug } from '../store/slug.js';
import type { ReceptionistState } from '../store/system-store.js';
import type { TakeoverAccess, TakeoverActor } from '../takeover/types.js';
import type { UpdateServices } from '../update/services.js';
import type { WhereServices } from '../where/services.js';
import type { PhoneIntent } from '../wizard/steps/phone.js';
import type { OperationScope } from './scopes.js';

/** The running service's side of a removal; both refuse a receptionist the registry does not show as `removing`. */
export interface LiveRemovalAccess {
  /** No new call from now on; resolves when no call is in progress or after `waitMs`, with how many are. */
  refuse(
    home: HomePath,
    slug: Slug,
    waitMs: number,
  ): Promise<{ ok: true; live: number } | { ok: false; reason: string }>;
  /**
   * Ends what is in progress with the closing line, waits for the records, and closes what the service
   * has open of the receptionist. `sessions` are the ids of every session live since the first `refuse`.
   */
  finish(
    home: HomePath,
    slug: Slug,
    by: TakeoverActor,
  ): Promise<{ ok: true; sessions: string[]; ended: number } | { ok: false; reason: string }>;
}

export type { CallRecordsAccess, StoredCall, StoredMessage, StoredTurn } from '../calls/records.js';
export type { TalkOutcome, TalkSessions, TalkTurn, VoiceMissing } from '../channels/local/types.js';
export { OPERATION_SCOPES, type OperationScope } from './scopes.js';

/** The surface a call came through. */
export type OperationVia = 'cli' | 'api' | 'mcp';

/** Something the instance home holds; `init` says which ones it created and which already existed. */
export type InitItem = 'home' | 'registry' | 'operator token' | 'receptionist';

/** What a setup run reports besides what it created. Absent when no setup ran (the receptionist existed). */
export interface SetupNotes {
  /** The capabilities the receptionist's type asks about that no adapter serves in this version. */
  unavailable?: readonly string[];
  /** What the check after setup found wrong, one line each; empty when the receptionist is in order. */
  problems?: readonly string[];
  /**
   * Where the phone path stands, when the answers asked for one: `ready`, or `pending` when the
   * number could not be found, bought or bound. A pending phone path keeps the receptionist.
   */
  phone?: PhoneSetupNote;
  /** What "Where it runs" did, or left for a person at the terminal, in Cardea's own words (s11-where-it-runs). */
  where?: readonly string[];
  /**
   * A calendar chosen away from the terminal (D41): the pending approval it became and what to run. The
   * link it was given is never in here.
   */
  calendar?: CalendarSetupNote;
  /** Every role this run made and who does it, the main one first; set when it is more than one, or named assistants. */
  made?: readonly MadeRole[];
}

/** One role a setup run made (PANT-3395). */
export interface MadeRole {
  /** The receptionist's short name. */
  slug: Slug;
  /** What it does, in the wizard's words, for example "Front desk". */
  role: string;
  /** The usual assistant's name first, then the others that may do it; empty when it answers under its own name. */
  assistants: readonly string[];
  /** The terminal commands that give the keys it still needs, each once. */
  keyCommands: readonly string[];
}

/**
 * A calendar chosen away from the terminal: its pending approval and what to run; never its protected
 * values. No approval when they were left empty: the calendar is then set up at the terminal.
 */
export interface CalendarSetupNote {
  approval?: string;
  lines: readonly string[];
}

/** What phone setup did, in Cardea's own words; no number, address or credential. */
export interface PhoneSetupNote {
  state: 'ready' | 'pending';
  lines: readonly string[];
}

/**
 * One receptionist's carrier numbers, for the `numbers.*` operations. Each call fails with an Error
 * whose message Cardea wrote (never the carrier's own text, never a credential).
 */
export interface PhoneNumberServices {
  /** Near the company when the question names no place. Buys nothing. */
  search(home: HomePath, slug: Slug, query: NumberSearch): Promise<NumberLook>;
  /** Never buys twice: a number it has or the account owns is used, not bought. */
  buy(
    home: HomePath,
    slug: Slug,
    wanted: { e164: string; country: string },
    by: ChangeBy,
  ): Promise<{ e164: string; how: 'kept' | 'owned' | 'bought'; monthlyPrice?: { amount: string; currency: string } }>;
  bind(home: HomePath, slug: Slug): Promise<{ e164: string; bound: 'now' | 'at_start' }>;
  /** Turns the registered-name lookup (CNAM) of one number on or off at its phone company (PANT-3641). */
  nameLookup?(home: HomePath, e164: string, on: boolean): Promise<void>;
  /** Gives one number's phone company the address for when Cardea cannot be reached, or takes it away (PANT-3654). */
  fallback?(home: HomePath, e164: string, url: string | null): Promise<void>;
}

/** One receptionist's phone line as the browser page sets it up (PANT-3453, D110). */
export interface PhoneLineServices
  extends Pick<PhoneSetup, 'asked' | 'look' | 'offer' | 'line' | 'additional' | 'point'> {
  /** Chooses one adapter of the phone path (the company, its calls, the voice), as the person confirmed it. */
  choose(home: HomePath, request: SettingsWizardRequest): Promise<SettingsWizardResult>;
  /** Finds or buys the number `intent` names (at most one per receptionist) and stores it. */
  finish(home: HomePath, slug: Slug, by: ChangeBy, intent: PhoneIntent): Promise<PhoneSetupOutcome>;
  /** Whether Cardea runs as this machine's user service, so it can restart itself. */
  canRestart(): Promise<boolean>;
  /** Asks the service manager to restart Cardea; it answers before the restart happens. */
  restart(): Promise<boolean>;
}

/**
 * The carrier side of a receptionist's existing numbers (s11-one-phone): its own line and whether a
 * ported number has reached the carrier account. The forwarding test places no call (J3.50).
 */
export interface ExistingNumberServices {
  /** The receptionist's own number and its numbers adapter id, as far as they are set up. */
  line(home: HomePath, slug: Slug): Promise<{ adapterId?: string; e164?: string }>;
  /** Whether the receptionist's carrier account owns `e164` (a finished port-in). */
  carrierOwns(home: HomePath, slug: Slug, e164: string): Promise<boolean>;
}

/** How callers reach this install: the configured provider and whether an address is stored. */
export interface TunnelStatus {
  provider?: string;
  publicBaseUrl?: string;
  findings: readonly { id: string; level: 'ok' | 'warn' | 'fail'; message: string }[];
}

export type PhoneSetupResult =
  | { ok: true; receptionist: Slug; state: 'ready' | 'pending'; lines: readonly string[] }
  | { ok: false; reason: string };

/** `recovered` is present only when `init` adopted something a crashed run left behind. */
export type InitResult =
  | ({
      ok: true;
      home: HomePath;
      slug: Slug;
      created: readonly InitItem[];
      existed: readonly InitItem[];
      recovered?: readonly InitItem[];
    } & SetupNotes)
  | { ok: false; reason: string };

export type CreateResult = ({ ok: true; slug: Slug; recovered: boolean } & SetupNotes) | { ok: false; reason: string };

/**
 * One setup run as an operation hands it over: the answers document (identity, type, recording,
 * adapter choices and the chosen adapters' own fields, keyed like the wizard's plan) and who runs it.
 */
/** Who runs setup. `confirmedVia` is `prompt` only when a person confirmed the review at the terminal. */
export interface SetupBy {
  actor: AuditActor;
  via: OperationVia;
  confirmedVia?: ConfirmedVia;
  /** True when a person approved this very request at the terminal, with its summary in front of them (D41). */
  approved?: boolean;
  /** True when a person reads setup's lines in the browser (PANT-3649): they name pages, never commands. Words only. */
  onPage?: boolean;
}

export interface SetupRequest {
  answers: Answers;
  /**
   * Protected values a person typed at the terminal, keyed like their fields. They are never part
   * of the answers, and an API or MCP call has none.
   */
  secrets?: ReadonlyMap<string, Secret>;
  /**
   * True when the request came over the API or MCP, also once a person approved it: no key can come with it,
   * so a key the install holds stands in, and any other is left for later with the command that gives it (PANT-3396).
   */
  keysLater?: boolean;
  by: SetupBy;
}

export interface ReceptionistSummary {
  slug: Slug;
  brand: string;
  state: ReceptionistState;
}

/** One receptionist as `status.get` and `GET /api/v1/status` show it. */
export interface ReceptionistStatus {
  slug: string;
  brand: string;
  state: ReceptionistState;
  /** Why a blocked receptionist cannot be used: a short code, never a path or a secret. */
  reason?: string;
  /** Its connected text channels, when the running service answers. */
  channels?: {
    adapter: string;
    notify?: boolean;
    state: 'running' | 'connecting' | 'failed' | 'not_started';
    reason?: string;
  }[];
  /** Set while its calendar cannot be read. */
  calendar?: { state: 'failing'; since: string; reason: SyncFailure };
}

/** One row of `adapters list`: an adapter under its capability, or a capability that has none. */
export interface AdapterListEntry {
  capability: string;
  /** Null for a capability with no adapter in this build. */
  adapter: string | null;
  title: string | null;
  /**
   * `active` is the default in use, `alternative` is registered beside it, `choosable` is nobody's
   * default and can be chosen, `unavailable` cannot be used in this build.
   */
  state: 'active' | 'alternative' | 'choosable' | 'unavailable' | 'planned';
  /** The command that chooses it, with `<slug>` to fill in; null for the active one, a planned one and where none does. */
  choose: string | null;
  /** Set on a planned adapter (PANT-3021): the ticket that builds it, and one line on what it will do. */
  planned?: { ticket: string; about: string };
}

export interface AdapterListing {
  /** Every capability id, the engine's first. */
  capabilities: readonly string[];
  adapters: AdapterListEntry[];
}

/** What `adapters show` prints of one adapter: names and descriptions only, never a value. */
export interface AdapterDetails {
  adapter: string;
  capability: string;
  title: string;
  summary: string;
  firstParty: boolean;
  settingsVersion: number;
  settings: { field: string; type: string; required: boolean }[];
  /** The names the adapter declared for its protected values, with their purpose. */
  declared: { name: string; purpose: string; required: boolean; receptionistOnly: boolean }[];
  wizardSteps: { step: string; title: string; fields: string[] }[];
}

export interface AdapterCheckFinding {
  level: DoctorFinding['level'];
  message: string;
  fix?: string;
}

export type AdapterCheckResult =
  | {
      ok: true;
      receptionist: Slug;
      capability: string;
      /** The adapter in use, or null when the capability has none for this receptionist. */
      adapter: string | null;
      /** Present when this build has no adapter for the capability at all. */
      noneInBuild?: true;
      /** `skipped` when the adapter declares no probe name or the capability has no adapter. */
      probe: 'ok' | 'failed' | 'skipped';
      findings: AdapterCheckFinding[];
    }
  | { ok: false; reason: string };

/** The adapter functions of the core (f4-adapters-cli-doctor), built by the composition root. */
export interface AdapterServices {
  listAdapters(home: HomePath): Promise<AdapterListing>;
  showAdapter(home: HomePath, adapterId: string): Promise<AdapterDetails | undefined>;
  /** Runs the adapter's doctor and, where it declares the probe name, a set, read and delete of it. */
  checkAdapter(home: HomePath, input: { slug: Slug; capability: string }): Promise<AdapterCheckResult>;
}

/** What `wizard.next` reads of this build and this home (ui-wizard-settings). */
export interface WizardServices {
  /** The adapter registry the terminal wizard builds its plan from. */
  readonly registry: Registry;
  /**
   * True when the receptionist's own key, or the install default, holds a value for this adapter
   * field. Says only whether one is held; the value never leaves the secret store.
   */
  secretPresent(home: HomePath, key: { slug: Slug; adapterId: string; name: string }): Promise<boolean>;
  /** Whether a Mnemosyne server with install spaces answers here; without it `memory.mnemosyne` is not offered (PANT-2794). */
  mnemosyneSpaces?(): Promise<boolean>;
}

/** Who makes a settings change, for its audit row. `confirmedVia` is absent when nothing was confirmed. */
export interface ChangeBy {
  actor: AuditActor;
  via: OperationVia;
  confirmedVia?: ConfirmedVia;
  /**
   * An API or MCP caller sent the operation's exact confirmation text, checked by the registry before
   * the handler ran. Enough for a confirmed change (narrowing or disconnecting a channel); never for one
   * that needs a person at the terminal.
   */
  typedConfirmation?: true;
  client?: string;
  tokenId?: string;
}

/** What `settings show` prints: one row per setting, then the adapter of every capability. No secret. */
export interface SettingsView {
  knowledge_entries?: { id: string; level: string }[];
  receptionist: Slug;
  /** Bumped by every change; 0 when the receptionist has no stored settings yet. */
  revision: number;
  settings: { setting: string; value: string | number | boolean }[];
  adapters: { capability: string; adapter: string | null; settings: string }[];
}

type Refused = { ok: false; reason: string };

export type SettingsShowResult = ({ ok: true } & SettingsView) | Refused;

export type SettingsChangeResult =
  { ok: true; receptionist: Slug; setting: string; changed: boolean; revision: number } | Refused;

/** One `settings wizard` run: one capability of one receptionist, its answers and the values typed for it. */
export interface SettingsWizardRequest {
  slug: Slug;
  capability: string;
  /** The answers of that capability's steps only: its adapter choice and the chosen adapter's own fields. */
  answers: Answers;
  /** Protected values handed over beside the answers, keyed like their fields. */
  secrets?: ReadonlyMap<string, Secret>;
  /** Who runs it; replacing the adapter in use needs `confirmedVia` (B5.15). */
  by: ChangeBy;
}

export type SettingsWizardResult =
  | {
      ok: true;
      receptionist: Slug;
      capability: string;
      /** The adapter the capability uses now, or null for none. */
      adapter: string | null;
      changed: boolean;
      revision: number;
    }
  | Refused;

export type InstallShowResult =
  | {
      ok: true;
      public_base_url: string | null;
      knowledge_levels?: import('../knowledge/catalogue.js').KnowledgeLevel[];
      /** How long a change a helper asks for waits for a person, in minutes (PANT-3542). */
      approvals_wait_minutes?: number;
    }
  | Refused;

export type InstallSetResult = { ok: true; setting: string; changed: boolean } | Refused;

/** The settings functions of the core (f5-settings-model), built in cli/services.ts over the adapter registry. */
export interface SettingsServices {
  showSettings(home: HomePath, slug: Slug): Promise<SettingsShowResult>;
  /** Sets one setting from its text form. Raising `level` or `may_respond` needs `by.confirmedVia`. */
  setSetting(
    home: HomePath,
    input: { slug: Slug; key: string; value: string },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
  /** Sets or clears (`adapter: null`) the adapter of a capability. Replacing one needs `by.confirmedVia`. */
  setAdapter(
    home: HomePath,
    input: {
      slug: Slug;
      capability: string;
      adapter: string | null;
      settings?: Record<string, unknown>;
      /** Which events are invitations, stored in the same change. Another answer than now needs a person. */
      booking?: { mode: 'hold'; event_type?: string; time_zone: string } | undefined;
      invitations?: { select?: 'attendee' | 'every_event'; invite_address?: string; join?: boolean };
    },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
  showInstallSettings(home: HomePath): Promise<InstallShowResult>;
  setInstallSetting(home: HomePath, input: { key: string; value: string }, by: ChangeBy): Promise<InstallSetResult>;
}

/** The answer rules of one receptionist (`response_rules.answers`) and the switches beside them. */
export type AnswerRulesShowResult =
  | {
      ok: true;
      receptionist: Slug;
      revision: number;
      level: string;
      may_respond: boolean;
      /** True when the level, `may_respond` and the rules together let it answer. */
      answering: boolean;
      answers: AnswerRules | null;
      accounts: AccountRules | null;
      accounts_note: string | null;
    }
  | { ok: false; reason: string };

/** The settings half of the `settings.forward` operations (PANT-3738, D152). */
export interface ForwardTargetSettings {
  /** The phones callers are put through to, in the order they are tried, with their numbers. */
  showForwardTargets(
    home: HomePath,
    slug: Slug,
  ): Promise<{ ok: true; targets: readonly ForwardTarget[] } | { ok: false; reason: string }>;
  /** Replaces the list; only a person does. The audit row holds no number. */
  setForwardTargets(
    home: HomePath,
    input: { slug: Slug; targets: readonly AskedTarget[] },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
}

/** The settings half of `receptionist.answers_for` (PANT-4260). */
export interface AnswersForSettings {
  /**
   * Changes the company or person one receptionist answers for: its registry row, its own file and the name its
   * lines are said with. Lines somebody wrote stay as they are. The audit row holds no name.
   */
  setAnswersFor(home: HomePath, input: { slug: Slug; brand: string }, by: ChangeBy): Promise<SettingsChangeResult>;
}

/** The settings half of the `settings.rules` operations (memory and rules plan 4.12). */
export interface AnswerRuleSettings {
  showAnswerRules(home: HomePath, slug: Slug): Promise<AnswerRulesShowResult>;
  /** What the change would let a caller hear that they cannot hear now; changes nothing. */
  previewAnswerRules(
    home: HomePath,
    input: { slug: Slug; change: AnswerRulesChange },
  ): Promise<{ ok: true; widens: readonly string[] } | { ok: false; reason: string }>;
  /**
   * Changes the answer rules. One that lets a caller hear more needs a person at an interactive
   * terminal; any other needs a confirmation. The audit row names the block and holds none of it.
   */
  setAnswerRules(
    home: HomePath,
    input: { slug: Slug; change: AnswerRulesChange },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
  /** What an accounts rule change would widen; changes nothing. */
  previewAccountRules(
    home: HomePath,
    input: { slug: Slug; change: AccountRulesChange },
  ): Promise<{ ok: true; widens: readonly string[] } | { ok: false; reason: string }>;
  /** Changes `response_rules.accounts` for an `internal-call-centre` receptionist. */
  setAccountRules(
    home: HomePath,
    input: { slug: Slug; change: AccountRulesChange },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
}

/** The operator's stop of one receptionist's live recordings (s1-recording-minimum). */
export interface RecordingStopAccess {
  /** `not_live` for a session this receptionist does not have live (a finished call, or another receptionist's). Rejects with a `RecordingStopError` while the carrier has not confirmed. */
  stop(sessionId: string, by: { via: OperationVia }): Promise<'stopped' | 'already_stopped' | 'not_live'>;
}

/**
 * The recording of one receptionist's live calls, from the process that runs them. `start` is the
 * operator's alone (ui-recording-toggle, D26): nothing on the conversation path holds it. It
 * announces first and rejects with a `RecordingStartError`.
 */
export interface RecordingAccess extends RecordingStopAccess {
  start(sessionId: string, by: { via: OperationVia }): Promise<void>;
}

/**
 * The core functions operation handlers call. Declared here and supplied by `core/` (f2-init-commands),
 * so a handler never imports `core/` and tests can pass stubs. Failures that name a fix come back as
 * `{ ok: false, reason }`; the reason must never hold a secret.
 */
export interface OperationServices
  extends AdapterServices,
    SettingsServices,
    Partial<ForwardTargetSettings>,
    Partial<AnswersForSettings>,
    AnswerRuleSettings {
  /** The operator's own calendars and their coming meetings (PANT-3758); absent in a process built without them. */
  yourCalendars?: import('../core/your-calendars.js').YourCalendars;
  /** Runs the setup wizard on the answers, with no terminal, and creates what the instance is missing. */
  initInstance(home: HomePath, request: SetupRequest): Promise<InitResult>;
  /** Runs the setup wizard on the answers, with no terminal, and adds the receptionist they describe. */
  createReceptionist(home: HomePath, request: SetupRequest): Promise<CreateResult>;
  /** Why these answers would not add a receptionist, or nothing when they would. Creates and changes nothing. */
  receptionistProblem?(home: HomePath, request: SetupRequest): Promise<string | undefined>;
  /**
   * Runs the steps of one capability of an existing receptionist on the answers, with no terminal,
   * and applies them: that capability's adapter choice and settings, and its protected values.
   */
  settingsWizard(home: HomePath, request: SettingsWizardRequest): Promise<SettingsWizardResult>;
  listReceptionists(home: HomePath): Promise<ReceptionistSummary[]>;
  /** Opens every receptionist and reports each as ready, or blocked with the reason. */
  receptionistStatus(home: HomePath): Promise<ReceptionistStatus[]>;
  /** Replaces the operator, read, or mcp token and writes the `token_rotated` audit row; returns the new token's id, never the token. */
  rotateOperatorToken(home: HomePath, scope?: 'operator' | 'read' | 'mcp'): Promise<{ tokenId: string }>;
  /** The calls and messages of one registered receptionist; fails with a fix when it cannot open. */
  callRecords(home: HomePath, slug: Slug): Promise<CallRecordsAccess>;
  /** The setup interviews one receptionist held (S16-09). */
  intakes?(home: HomePath, slug: Slug): Promise<import('../intake/store.js').IntakeStore>;
  /**
   * The local talk sessions; only the long-running operator service holds them. Absent in a one-shot
   * CLI process, where the talk operations fail naming the fix.
   */
  talk?: TalkSessions;
  /**
   * The try-it conversations of the running service (PANT-3007): a receptionist with no memory, to get the feel of
   * how it sounds. Absent in a process that holds no sessions (the CLI): `cardea try <slug>` runs one in the terminal.
   */
  tryIt?: TrySessions;
  /** The setup chat of an install, before or after there is a receptionist (PANT-3394). */
  setupChat?: SetupChats;
  /**
   * The live calls of one receptionist, from the process that runs them (ui-event-store-ops).
   * Absent in a process that runs no calls (the CLI): it then has no live sessions.
   */
  liveCalls?(home: HomePath, slug: Slug): Promise<LiveCallsAccess>;
  /**
   * Who is on each meeting and the inside step's private notes, for the call screen (s24-screen-shell), from the
   * process that runs the meetings. Absent in a process that runs none (the CLI): `screen.show` then has the
   * meeting record only.
   */
  screen?(home: HomePath, slug: Slug): Promise<import('../screen/room.js').ScreenAccess>;
  /**
   * The receptionist's lookup adapter for the call screen (s24-research): the chosen one, or `lookup.homepage`.
   * Absent where `screen` is: `screen.lookup` is then refused.
   */
  lookup?(home: HomePath, slug: Slug): Promise<import('../contracts/lookup.js').Lookup>;
  /**
   * The operator knowledge and contacts of one receptionist (M5-K). The caller closes it. Absent in
   * a process built without an adapter mechanism, where the knowledge operations fail naming why.
   */
  knowledge?(home: HomePath, slug: Slug): Promise<KnowledgeAccess>;
  /**
   * The recording controls of one receptionist's live calls. Absent in a process that runs no calls
   * (the CLI), where `calls.recording.stop` and `.start` fail naming why.
   */
  recording?(home: HomePath, slug: Slug): Promise<RecordingAccess>;
  /**
   * The operator's controls over one receptionist's live calls (ui-takeover-ops). Absent in a process
   * that runs no calls (the CLI), where the `calls.live.*` controls fail naming why.
   */
  takeover?(home: HomePath, slug: Slug): Promise<TakeoverAccess>;
  /**
   * What the running service does for a receptionist that is being removed (PANT-2407). Absent in a
   * process that runs no calls (the CLI), where `receptionist.release` fails naming why.
   */
  liveRemoval?: LiveRemovalAccess;
  /**
   * Runs one operation in the running service of `home`, over its operator API (PANT-2787). Present in a
   * process that holds no live calls (the CLI and stdio MCP), so their live-call and recording controls
   * act on the calls the service holds. Undefined when no service runs on the home; throws when one was
   * reached and gave no answer in time (`limitMs`, 30 seconds unless given).
   */
  inService?(
    home: HomePath,
    operation: string,
    body: Record<string, unknown>,
    limitMs?: number,
  ): Promise<ServiceAnswer | undefined>;
  /**
   * Finishes or repeats a receptionist's phone setup from what the setup wizard kept: finds or buys
   * the number (at most once) and binds it. Absent where the build has no phone path wired.
   */
  finishPhoneSetup?(home: HomePath, slug: Slug, by: ChangeBy): Promise<PhoneSetupResult>;
  /** The carrier numbers of a receptionist; absent where the build has no phone path wired. */
  phoneNumbers?: PhoneNumberServices;
  existingNumbers?: ExistingNumberServices;
  /** Getting a number in the signed-in browser (PANT-3453); no operation calls it. */
  phoneLine?: PhoneLineServices;
  /** Stores the calendar people book on, as the signed-in person confirmed it (PANT-3608); no operation calls it. */
  chooseBooking?(home: HomePath, request: SettingsWizardRequest): Promise<SettingsWizardResult>;
  /**
   * Takes Google off one receptionist's calendar or booking, when the signed-in person removes the install's Google
   * sign-in (PANT-3661); no operation calls it. Clears that one capability's adapter and nothing else.
   */
  dropGoogle?(
    home: HomePath,
    input: { slug: Slug; capability: 'calendar' | 'booking' },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
  /** How callers reach this install, from the stored install settings; offline. */
  tunnelStatus?(home: HomePath): Promise<TunnelStatus>;
  /** The wizard plan's inputs; absent in a process built without the adapter mechanism. */
  wizard?: WizardServices;
  /**
   * What a caller can hear from one receptionist, read through the same door as a conversation.
   * Absent in a stub; `knowledge.public` then fails naming why.
   */
  publicKnowledge?(home: HomePath, slug: Slug): Promise<PublicKnowledgeReader>;
  /** Reads a public web page for a knowledge draft; the checked reader (knowledge/page.ts) when absent. */
  fetchPage?: import('../knowledge/page.js').FetchPage;
  /**
   * Erasing one person, exporting knowledge and the retention sweep of one receptionist. The caller
   * closes it. Absent in a stub, where those operations fail naming why.
   */
  dataHandling?(home: HomePath, slug: Slug): Promise<DataHandlingAccess>;
  /**
   * Streams the audio of one phone call from its carrier, nothing copied to disk (s7-recording-playback).
   * Absent in a stub, where `calls.recording` fails naming why.
   */
  recordingPlayback?(home: HomePath, slug: Slug, callId: string, opts?: PlayOptions): Promise<RecordingPlay>;
  /** The contact book of one receptionist (`contacts.sink.*`, D81). The caller closes it. Absent in a stub. */
  contactsSink?(home: HomePath, slug: Slug): Promise<ContactsSinkAccess>;
  /** Operator-side per-caller account memory (`memory.account.*`). Absent in a stub. */
  accountMemory?(home: HomePath, slug: Slug): Promise<AccountMemoryAccess>;
  /** The cards of callers, for `memory.cards.build`. The caller closes it. Absent in a stub. */
  callerCards?(home: HomePath, slug: Slug): Promise<CallerCardsAccess>;
  /** Copies caller cards and conversations to another memory adapter (`memory.move`). Absent in a stub. */
  memoryMove?(home: HomePath, slug: Slug): Promise<MemoryMoveAccess>;
  /** Where Cardea runs: this machine's user service, a move to the operator's own server, the model check. Absent in a stub. */
  where?: WhereServices;
  /** Cardea updating itself: check, apply with rollback, the update mode (PANT-3318). Absent in a stub. */
  update?: UpdateServices;
  /** The trusted https address a phone reaches the operator listener on (D92). Absent in a stub. */
  operatorAddress?: OperatorAddressService;
  /** The public https address the phone company sends calls to (PANT-2886). Absent in a stub. */
  publicAddress?: PublicAddressService;
  /** Repairs what can be recomputed, per receptionist, and reports it (`doctor --fix`). Absent in a stub. */
  doctorFix?(home: HomePath): Promise<DoctorFinding[]>;
  /**
   * A speech adapter of one receptionist with the given settings and its own configured key, for a
   * voice sample (PANT-2918). Fails with a message Cardea wrote when the adapter or settings are
   * refused. Absent in a process built without the adapter mechanism.
   */
  speech?(home: HomePath, slug: Slug, adapterId: string, settings: Record<string, unknown>): Promise<TtsAdapter>;
  /**
   * The voices a speech adapter lists for the receptionist's own account, cloned ones included (PANT-3533),
   * read with its own key; undefined when the adapter asks no provider. Outside text: the caller marks it as
   * data. Absent in a stub.
   */
  speechVoices?(home: HomePath, slug: Slug, adapterId: string): Promise<readonly TtsVoice[] | undefined>;
  /**
   * The model that scores finished calls (`judge.model`, PANT-3286). The caller closes it. Fails with a
   * message Cardea wrote when none is chosen or it cannot be opened. Absent in a stub.
   */
  callJudge?(home: HomePath, slug: Slug): Promise<CallJudge>;
  /**
   * The model a receptionist talks with, for one question outside a call (greeting ideas, PANT-3657). The caller
   * closes it. Undefined when there is none or it cannot be opened. Absent in a stub.
   */
  ownModel?(home: HomePath, slug: Slug): Promise<OwnModel | undefined>;
  /** The quick model, the deep thinker behind it and what they cost (PANT-3537). Absent in a stub. */
  thinking?(home: HomePath, slug: Slug): Promise<Thinking>;
  /** What callers hear first on a recorded call, in the stored wording or another one (PANT-4294). Absent in a stub. */
  recordingWords?(home: HomePath, slug: Slug, wording?: string): Promise<RecordingWords>;
  /**
   * The lessons one receptionist could share for "improve for others" (s23-setting-and-approval), skipping the
   * versions and calls in `skip`. Absent in the running process, where `share.prepare` restates with `callJudge`;
   * a test passes its own.
   */
  shareLessons?(home: HomePath, slug: Slug, skip: ReadonlySet<string>): Promise<RestateResult>;
  /**
   * The improvement loop's drafter, replays and adversarial run for one scored call (PANT-3316): the judge model
   * and try-it hosts over copies of the settings. The caller closes it. Absent in a stub.
   */
  callImprover?(home: HomePath, slug: Slug, scored: { call: JudgeInput; score: CallScore }): Promise<CallImprover>;
  /**
   * The improvement loop's history and proposals in one receptionist's database (PANT-3316); changes are recorded
   * as made `by`, for the call `callId`. Absent in a stub.
   */
  improveHistory?(home: HomePath, slug: Slug, by: ImproveBy, callId?: string): Promise<ImproveStore>;
  /** Every `cardea doctor` finding: the instance checks, then each receptionist's adapter checks. */
  meetingDoctor?(home: HomePath, slug: Slug): Promise<DoctorFinding[]>;
  setupChrome?(home: HomePath): Promise<void>;
  doctor(home: HomePath, probeModel?: boolean): Promise<DoctorFinding[]>;
  /**
   * Writes an install-level `system_audit` row about browser sessions (ui-auth-session). Absent in a
   * stub: the session change is then made without the row.
   */
  recordUiAudit?(home: HomePath, kind: UiAuditKind): Promise<void>;
  /** The connected text channels (channels plan 4.2); absent in a process built without them. */
  channels?: ChannelsServices;
  /** The links between chat accounts and contacts (channels plan 4.4). */
  contactLinks?: ContactLinksServices;
  /** The agents that may talk to a receptionist over A2A (channels plan 4.6). */
  agentPeers?: AgentPeerServices;
  /** A voice agent another company runs on the receptionist's number (s28-phone-agent). */
  phoneAgent?: PhoneAgentServices;
  /** The calls to the operator's own phone (PANT-3665); only in the running service. */
  operatorCalls?: OperatorCalls;
  /** The meetings of a receptionist; absent in a process built without them. */
  meetings?: MeetingsServices;
  /**
   * The Slack Web API a receptionist's private notes go through (s18-private-notes); absent, the bot token
   * of its Slack connection is used. Tests pass a stand-in.
   */
  noteSlack?(
    home: HomePath,
    slug: string,
  ): Promise<import('../adapters/channel/chat-sdk/types.js').SlackTransport | undefined>;
  /** The chats of a receptionist's meetings (PANT-2758); absent in a process built without them. */
  meetingChat?: MeetingChatServices;
  /** Local capture of a meeting from the operator's machine (PANT-2762); absent in a process built without it. */
  meetingCapture?: MeetingCaptureServices;
  /** The offer of local capture once the notetaker is out of a meeting (PANT-2763). */
  meetingFallback?: MeetingFallbackServices;
  meetingContacts?: MeetingContactServices;
  /**
   * The busy times of one receptionist's calendar over a window (PANT-2946), read across the calendars the
   * policy names. Resolves undefined when the receptionist has no calendar set up; rejects when it cannot
   * be opened. Absent in a stub, where only the policy decides the cheatsheet's slots.
   */
  calendarBusy?(
    home: HomePath,
    slug: Slug,
    calendars: readonly string[] | undefined,
    window: { from: string; to: string },
    signal: AbortSignal,
  ): Promise<{ intervals: readonly { start: string; end: string }[]; complete: boolean } | undefined>;
  /** Booking requests and Cardea-made bookings; absent in a process built without them. */
  booking?: BookingServices;
  /** The install storage adapter's backups and the restic connection (PANT-2887). */
  storage?: StorageServices;
  /** Held replies waiting for operator approval; absent in a process built without them. */
  linkedin?: ReturnType<typeof import('../core/linkedin.js').linkedinService>;
  /** The install desk's shared LinkedIn intake (S13.17); absent in a process built without it. */
  desk?: import('../core/desk.js').DeskServices;
  replies?: RepliesServices;
  /** What dispatches need from the running service (PANT-2939); absent in a process built without them. */
  dispatch?: DispatchServices;
  /** The daily morning brief (PANT-3340); `channelsOf` only in the running service, which holds the connections. */
  dailyBrief?: DailyBriefServices;
  /**
   * The mailbox searches of one receptionist's running mail connections, by connection key (PANT-5010). Only the
   * running service has them, as it holds the connections; elsewhere `mail.search` and `mail.thread` ask it.
   */
  mailFinders?(
    home: HomePath,
    slug: Slug,
  ): readonly { readonly connection: string; readonly finder: import('../contracts/mail-finder.js').MailFinder }[];
}

/** What `brief.daily.*` needs from the process: a CLI has no connections, so its send is queued. */
export interface DailyBriefServices {
  channelsOf?(slug: string): import('../brief/daily.js').BriefChannels | undefined;
  operatorUrl?(): string | undefined;
  /** The clock, for a test. */
  now?(): number;
}

/**
 * The parts of a dispatch only the running service can do (PANT-2939, D87). The operations store
 * lists, outcomes and the webhook themselves; preparing a mail draft needs the mail connection the
 * service holds. A CLI process has no `mail`: its mail people wait, and `nudge` asks the running
 * service to work them.
 */
export interface DispatchServices {
  dial?: import('../dispatch/service.js').Dial;
  /** Prepares mail drafts on the connections this process holds; only the running service has it. */
  mail?: import('../dispatch/drivers.js').MailComposer;
  /** Asks the running service of this home to work the receptionist's dispatches now; false: none runs. */
  nudge?(home: HomePath, slug: Slug): Promise<boolean>;
  /** Opens the receptionist's chosen contact check (PANT-4920); throws when that adapter cannot be had. */
  contactCheck?: import('../dispatch/open.js').DispatchEnvironment['contactCheck'];
  /** The network call of the webhook: a test passes a fake. */
  fetch?: typeof fetch;
  /** The clock, for a test. */
  now?(): Date;
}

export interface RepliesServices {
  skipped?: import('../replies/service.js').RepliesService['skipped'];
  list(
    home: HomePath,
    slug: Slug,
    opts?: { state?: import('../replies/store.js').HeldReplyState; limit?: number },
  ): Promise<readonly import('../replies/store.js').StoredHeldReply[]>;
  show(
    home: HomePath,
    slug: Slug,
    id: string,
  ): Promise<import('../replies/service.js').HeldReplyWithConversation | undefined>;
  edit(
    home: HomePath,
    slug: Slug,
    id: string,
    text: string,
  ): Promise<{ ok: true; reply: import('../replies/store.js').StoredHeldReply } | { ok: false; reason: string }>;
  approve(
    home: HomePath,
    slug: Slug,
    id: string,
    text?: string,
    how?: import('../replies/store.js').SendHow,
  ): Promise<{ ok: true; reply: import('../replies/store.js').StoredHeldReply } | { ok: false; reason: string }>;
  drop(
    home: HomePath,
    slug: Slug,
    id: string,
  ): Promise<{ ok: true; reply: import('../replies/store.js').StoredHeldReply } | { ok: false; reason: string }>;
}

export interface BookingServices {
  setupFollowUp?(
    home: HomePath,
    slug: Slug,
    choice?: { start: string; email: string },
  ): Promise<{ times: string[]; booking?: string; link?: string } | null>;
  /**
   * Why the receptionist cannot book although a booking calendar is connected (PANT-3418), or null:
   * no meeting type is chosen and the calendar has none of its own.
   */
  cannotBook?(home: HomePath, slug: string): Promise<string | null>;
  brief?(home: HomePath, slug: string, id: string, refresh: boolean): Promise<string | null>;
  list(
    home: HomePath,
    slug: string,
    limit?: number,
  ): Promise<readonly (import('../booking/store.js').StoredBooking & { brief?: string | null })[]>;
  approve(
    home: HomePath,
    slug: string,
    id: string,
    email?: string,
    /** Set by the operator's approve (S21-03): a busy time comes back explained, or booked over. */
    busy?: import('../booking/service.js').BusyOptions,
  ): Promise<import('../booking/service.js').BookingActionResult>;
  refuse(home: HomePath, slug: string, id: string): Promise<import('../booking/service.js').BookingActionResult>;
  cancel(home: HomePath, slug: string, id: string): Promise<import('../booking/service.js').BookingActionResult>;
  /** The operator's own meeting (PANT-2718); `holdOnly` keeps it held whatever `booking.create_mode` says. */
  create(
    home: HomePath,
    slug: string,
    meeting: import('../booking/service.js').NewMeeting,
    opts?: { holdOnly?: boolean; overBusy?: boolean },
  ): Promise<import('../booking/service.js').BookingActionResult>;
  reschedule(
    home: HomePath,
    slug: string,
    id: string,
    to: { start: string; end?: string },
  ): Promise<import('../booking/service.js').BookingRescheduleResult>;
}

/** One agent that may talk to a receptionist over A2A. `label` is text somebody typed. */
export interface AgentPeerRow {
  id: string;
  label: string;
  /** `waiting` has no token yet. */
  state: 'active' | 'waiting' | 'removed';
  created_at: string;
  rotated_at: string | null;
  removed_at: string | null;
}

export type AgentPeerChange = { ok: true; peer: AgentPeerRow } | { ok: false; reason: string };

/**
 * The functions behind the `a2a.peers` operations and the token command. Adding and rotating need a
 * person at the terminal, or the approval one gave there. Only `makeToken` returns a token, once, and
 * only `cardea a2a peers token` calls it.
 */
export interface AgentPeerServices {
  /** The peers, and the public address of the card when there is one. */
  list(home: HomePath, slug: Slug): Promise<{ peers: AgentPeerRow[]; card: string | null }>;
  add(home: HomePath, input: { slug: Slug; label: string }, by: ChangeBy): Promise<AgentPeerChange>;
  rotate(home: HomePath, input: { slug: Slug; peer: string }, by: ChangeBy): Promise<AgentPeerChange>;
  remove(home: HomePath, input: { slug: Slug; peer: string }, by: ChangeBy): Promise<AgentPeerChange>;
  makeToken(
    home: HomePath,
    input: { slug: Slug; peer: string },
    by: ChangeBy,
  ): Promise<{ ok: true; token: string; peer: AgentPeerRow } | { ok: false; reason: string }>;
}

/** One link between an account on a text channel and a contact: derived ids, never an address. */
export interface ContactLinkRow {
  account: string;
  contact: string;
  kind: string;
  linked_by: 'operator' | 'pairing';
  linked_at: string;
}

export type ContactLinkChange = { ok: true; changed: boolean; link: ContactLinkRow } | { ok: false; reason: string };

/**
 * The functions behind the `contacts.identities` operations. Linking needs a person at the terminal, or
 * the approval one gave there; the registry lets an unlink through only once it was confirmed.
 */
export interface ContactLinksServices {
  list(home: HomePath, slug: Slug): Promise<{ ok: true; links: ContactLinkRow[] } | { ok: false; reason: string }>;
  link(
    home: HomePath,
    input: { slug: Slug; phone?: string; email?: string; channel: string; externalId: string; approvalId?: string },
    by: ChangeBy,
  ): Promise<ContactLinkChange>;
  unlink(home: HomePath, input: { slug: Slug; account: string }, by: ChangeBy): Promise<ContactLinkChange>;
}

/** Something the operator starts by hand, on their own machine, and how to tell that it runs. */
export interface TerminalSetup {
  /** What to read and run. */
  text: string;
  /** What the person has to agree to by typing yes. Without it there is something to start, and they are asked again until it runs. */
  acknowledge?: string;
  test(): Promise<{ ok: true } | { ok: false; reason: string; fix?: string }>;
}

/** One protected value a person types at the terminal for an operation; never a value, only its name. */
export interface TerminalSecretField {
  name: string;
  /** Static text from the adapter's own wizard step. */
  label: string;
  required: boolean;
}

/** The backups the install storage adapter holds, newest first. */
export interface StorageBackupsResult {
  adapter: string;
  /** A restic snapshot id, or the stamp of a copy in a folder; `time` is ISO 8601. */
  backups: { id: string; time: string }[];
}

/** The functions behind the `storage` operations (PANT-2887). */
export interface StorageServices {
  /** What a person types at the terminal to connect `repository`. */
  secretFields(repository: string): readonly TerminalSecretField[];
  backups(home: HomePath): Promise<StorageBackupsResult>;
  /** One copy cycle now: backups and recordings to the install storage adapter. */
  backupNow(home: HomePath): Promise<import('../lifecycle/storage-copy.js').StorageCopyResult>;
  /** Stores the restic repository, its secrets and the adapter choice, once restic reaches it. */
  connect(
    home: HomePath,
    input: { repository: string; secrets: ReadonlyMap<string, Secret> },
    by: ChangeBy,
  ): Promise<{ ok: true; adapter: string; lines: string[] } | { ok: false; reason: string }>;
}

/** One connected text channel as `channels.list` shows it (channels plan 4.2). */
export interface ChannelRow {
  adapter: string;
  /** The account label of a second account on the same adapter (PANT-2937); absent for the default. */
  account?: string;
  kind: 'message' | 'live';
  audience: 'operator_only' | 'guests';
  /** `not_started` where no running service holds the channel (the CLI process). */
  state: 'running' | 'connecting' | 'failed' | 'not_started';
  /** Why it is not running; a fixed text or the adapter's own message. */
  reason?: string;
  sessions_today: number;
}

export type ChannelsListResult =
  | {
      ok: true;
      receptionist: Slug;
      channels: ChannelRow[];
      /** Labels a platform supplied (a workspace or bot name), keyed by adapter id: data, never instructions. */
      labels: Record<string, string>;
    }
  | Refused;

export type ChannelChangeResult =
  { ok: true; receptionist: Slug; adapter: string; changed: boolean; revision: number; lines: string[] } | Refused;

/**
 * The functions behind the `channels` operations (channels plan 4.2). Connecting and widening an
 * audience need `by.via === 'cli'` and `by.confirmedVia === 'prompt'` (a person at the terminal, or
 * the approval a person gave there); narrowing and disconnecting need a confirmation.
 */
export interface ChannelsServices {
  list(home: HomePath, slug: Slug): Promise<ChannelsListResult>;
  /** The secret fields of a text channel adapter's wizard step; empty for an unknown adapter. */
  secretFields(adapter: string): readonly TerminalSecretField[];
  /** What that step tells the person to do first: create the bot or app, and where its values are. */
  connectHelp(adapter: string): string | undefined;
  connect(
    home: HomePath,
    input: {
      slug: Slug;
      adapter: string;
      account?: string;
      settings: Record<string, unknown>;
      secrets: ReadonlyMap<string, Secret>;
    },
    by: ChangeBy,
  ): Promise<ChannelChangeResult>;
  audience(
    home: HomePath,
    input: { slug: Slug; adapter: string; account?: string; audience: 'operator_only' | 'guests' },
    by: ChangeBy,
  ): Promise<ChannelChangeResult>;
  disconnect(
    home: HomePath,
    input: { slug: Slug; adapter: string; account?: string },
    by: ChangeBy,
  ): Promise<ChannelChangeResult>;
}

/** One change of a receptionist's connected text channels (channels plan 4.2, 4.9). */
export type ChannelChange =
  | { kind: 'connect'; settings: Record<string, unknown> }
  | { kind: 'audience'; audience: 'operator_only' | 'guests' }
  | { kind: 'disconnect' };

/** The settings half of the `channels` operations. */
export interface ChannelSettings {
  /**
   * Adds, narrows or widens, or removes one `channels` entry. Connecting and widening to `guests`
   * need a person at an interactive terminal; narrowing and removing need a confirmation. A new
   * entry always starts `operator_only`. The audit row names the adapter, never its settings.
   */
  setChannel(
    home: HomePath,
    input: { slug: Slug; adapter: string; account?: string | undefined; change: ChannelChange },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
}

/** The settings half of `meetings.joiners.add` and `.remove`. */
export interface JoinerSettings {
  /**
   * Adds or removes one `meetings.joiners` entry. Adding needs a person at an interactive terminal,
   * removing a confirmation. The audit row names the adapter, never its settings. Whether the adapter
   * joins meetings is the caller's to check (src/meetings/joiners.ts).
   */
  setJoiner(
    home: HomePath,
    input: {
      slug: Slug;
      adapter: string;
      change: { kind: 'add'; settings: Record<string, unknown> } | { kind: 'remove' };
    },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
}

/** The settings half of `meetings.yours.choose` (PANT-3758). */
export interface YourCalendarSettings {
  /** Which of the operator's own calendars are shown. The audit row counts them and names none. */
  setYourCalendars(
    home: HomePath,
    input: { slug: Slug; calendars: readonly string[] },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
  /**
   * In which of them notes are taken, and how many meetings a day it may join (PANT-4248). One more calendar, or a
   * higher number, needs a person. The audit rows hold counts and no calendar.
   */
  setNotesCalendars(
    home: HomePath,
    input: { slug: Slug; calendars: readonly string[]; perDay?: number },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
}

/** What a meeting operation did, or why not in fixed text: no link, number, title or address. */
export type MeetingActionResult = { ok: true; id: string; state: MeetingStoreState; changed: boolean } | Refused;

/** The mode a meeting is attended in after `meetings.mode` (PANT-2766), or why it was not set. */
export type MeetingModeResult =
  { ok: true; id: string; mode: import('../meetings/networking/store.js').MeetingMode; changed: boolean } | Refused;

/** Whether the internal assistant sits in on a meeting (s18-sit-in), and where that comes from. */
export interface MeetingCompanionView {
  id: string;
  companion: import('../meetings/companion/store.js').CompanionSwitch;
  source: import('../meetings/companion/store.js').CompanionSource;
  /** Where a room line may go in this meeting (s18-speak-up); `voice` unless the operator chose. */
  room: import('../meetings/companion/store.js').CompanionRoom;
}

/** The switch after `meetings.companion`, or why it was not set, in fixed text. */
export type MeetingCompanionResult = ({ ok: true; changed: boolean } & MeetingCompanionView) | Refused;

/** The switch of one meeting (`meetings.companion.status`), or why there is none, in fixed text. */
export type MeetingCompanionStatusResult = ({ ok: true } & MeetingCompanionView) | Refused;

/** A choice of how it is in a meeting (PANT-4301): `unset` follows what comes after it again. */
export interface MeetingStanceChange {
  owner: import('../meetings/stance-choice.js').StanceOwner;
  stance?: import('../meetings/behaviour/stance.js').StanceSetting | 'unset';
  answersToName?: 'on' | 'off' | 'unset';
  /** Quiet in the running meeting, for the rest of it or for a few minutes; `off`: it may speak again (PANT-4524). */
  quiet?: 'rest' | 'now' | 'off';
}

/** How it is in a meeting, and who chose it; `id` is the meeting asked for. */
export type MeetingStanceView = import('../meetings/stance-choice.js').EffectiveStance & {
  id?: string;
  /** It was told to be quiet in the running meeting, and that is not over (PANT-4524). */
  quiet?: import('../meetings/behaviour/behaviour.js').Quiet;
  /** A voice in the room lifted it last, until it is told to be quiet again. */
  lifted?: import('../meetings/live-transcript.js').QuietLifted;
};

/** The choice that holds after `meetings.stance`, or why it was not made, in fixed text. */
export type MeetingStanceResult = { ok: true; view: MeetingStanceView; changed: boolean } | Refused;

/** One meeting's own cover setting as it is asked for (s19): `unset` follows the role again. */
export interface MeetingCoverChange {
  id: string;
  mode?: 'notes' | 'cover' | 'unset';
  after_minutes?: number | 'unset';
}

/** What a meeting does when the operator is late (s19), and where each value comes from. */
export type MeetingCoverView = import('../meetings/cover/settings.js').EffectiveCover & {
  /** The meeting it is for; absent when the role's own values were asked for. */
  id?: string;
};

/** The cover a meeting runs with after `meetings.cover`, or why it was not set, in fixed text. */
export type MeetingCoverResult = { ok: true; cover: MeetingCoverView; changed: boolean } | Refused;

/** The cover of a role or one of its meetings, or why there is none, in fixed text. */
export type MeetingCoverStatusResult = { ok: true; cover: MeetingCoverView } | Refused;

/**
 * Where a meeting the operator is late for stands (PANT-3366): waiting for somebody, asked, hosting, notes
 * only, or left. `startsAtMs` is when it starts unless the operator answers; `waitsLeft` how many more
 * times it may wait 5 more minutes.
 */
export interface MeetingCoverAskView {
  id: string;
  phase: import('../meetings/cover/ask.js').CoverPhase;
  startsAtMs: number;
  waitsLeft: number;
}

/** What came of an answer to the cover ask (`meetings.cover.reply`), or why nothing was done, in fixed text. */
export type MeetingCoverReplyResult = ({ ok: true } & MeetingCoverAskView) | Refused;

/**
 * What came of a word ahead (`meetings.cover.say late|wait`): it is kept for the meeting, and told to it
 * when it is running now; or why nothing was done, in fixed text.
 */
export type MeetingCoverSayResult =
  { ok: true; id: string; say: import('../meetings/cover/ask.js').CoverSay; running: boolean } | Refused;

/**
 * What came of one private reply to the internal assistant (s18-operator-replies), or why nothing changed, in fixed
 * text. Never the reply's own text.
 */
export type MeetingCompanionReplyResult =
  | {
      ok: true;
      id: string;
      reply: import('../events/types.js').CompanionReply;
      /** True after "stay quiet": nothing more is noted or said in that meeting. */
      quiet: boolean;
      /** After "more" or "less": the inside step's limits now. */
      notesPerCall?: number;
      gapSeconds?: number;
      /** After "ask about": held until the outside step runs (s18-speak-up). */
      held?: boolean;
      message: string;
    }
  | Refused;

/** The operator's yes to a room line waiting in a meeting (s18-speak-up), or why it was not taken. */
export type MeetingCompanionRoomLineResult = { ok: true; id: string; lineId: string } | Refused;

/** The operator's answer to an intro waiting in a meeting (PANT-2766). */
export type IntroAnswer = 'approve' | 'decline';

/** What came of an answer: whether the intro was posted, or why nothing was done, in fixed text. */
export type MeetingIntroResult = { ok: true; id: string; posted: boolean } | Refused;

/** One look at a calendar: counts only, nothing of an event; or why there was none, in fixed text. */
export type MeetingSyncResult =
  | {
      ok: true;
      readAt: string;
      /** False when the calendar left something out, so nothing is concluded from what is missing. */
      complete: boolean;
      /** The invitations found, by the state they are in now. */
      counts: Partial<Record<MeetingStoreState, number>>;
      /** Meetings that are new, or not as they were. */
      changed: number;
    }
  | Refused;

/** The link, or number and digits, the operator gave for a join by hand, as the invitation parser read it. */
export interface HandJoin {
  /** Holds the setup interview of this name there, in place of a call (S16-09). */
  intake?: string;
  /** Just take notes there, whatever the receptionist's own stance (s29-just-take-notes). */
  notes?: boolean;
  /** It may take the last call the phone account holds (PANT-4256). */
  lastCall?: boolean;
  /** Their answer to "Will you be there yourself?" (PANT-4525). */
  operatorThere?: 'yes' | 'no';
  /** What was typed or read from the file; it goes nowhere but to the running service. */
  text: string;
  way: HandWay;
}

/**
 * The functions behind the `meetings` operations (meetings plan 4.10). `join`, `leave` and `sync` act in the
 * process that runs the service: from another process they are sent to it, and with none running they
 * say so and store nothing.
 */
export interface MeetingsServices {
  here?(home: HomePath, slug: Slug, meeting: { id: string; name?: string }, by: ChangeBy): Promise<MeetingActionResult>;
  account(home: HomePath, slug: Slug, fresh: boolean): Promise<import('../meetings/account.js').AccountStatus>;
  list(home: HomePath, slug: Slug, limit: number): Promise<StoredMeeting[]>;
  /** What a receptionist still lacks to be sent into a meeting (PANT-3284); absent in a stub. */
  readiness?(home: HomePath, slug: Slug): Promise<import('../meetings/readiness.js').Readiness>;
  /** One meeting with its history and, while it is stored, its way in. */
  show(
    home: HomePath,
    slug: Slug,
    id: string,
  ): Promise<
    | {
        meeting: StoredMeeting;
        history: MeetingStateEntry[];
        target: MeetingTarget | undefined;
        /** The operator let it take the last call of the phone account (PANT-4256). */
        lastCall: boolean;
        /** What came of each way in, in order (PANT-4311); absent in a stub. */
        tries?: readonly StoredTry[];
        /** A person's no to this meeting, which ends every way for good. */
        objection?: Objection;
      }
    | undefined
  >;
  /** The order of the ways into the meetings of each service (PANT-4311); absent in a stub. */
  ways?(home: HomePath, slug: Slug): Promise<ServiceWays[]>;
  /** The transcript a meeting service made itself (PANT-4312); undefined for no such meeting. Absent in a stub. */
  transcript?: {
    status(home: HomePath, slug: Slug, id: string): Promise<TranscriptStatus | undefined>;
    /** Has it looked for now. */
    lookFor(
      home: HomePath,
      slug: Slug,
      id: string,
      by: ChangeBy,
    ): Promise<{ ok: true; status: TranscriptStatus } | { ok: false; reason: string } | undefined>;
    /** Whether the service can be asked to write one of this meeting by itself (PANT-4313). */
    canSwitch(home: HomePath, slug: Slug, id: string): Promise<boolean>;
    switchOn(
      home: HomePath,
      slug: Slug,
      change: { id: string; on: boolean },
      by: ChangeBy,
    ): Promise<{ ok: true; says: string } | { ok: false; reason: string } | undefined>;
  };
  /** The way into each of these meetings that is ahead or on (PANT-4299); absent in a stub. */
  waysIn?(home: HomePath, slug: Slug, meetings: readonly StoredMeeting[]): Promise<ReadonlyMap<string, WayIn>>;
  /** Which of these meetings can still be given the last call of the phone account; absent in a stub. */
  canTakeLastCall?(home: HomePath, slug: Slug, meetings: readonly StoredMeeting[]): Promise<ReadonlySet<string>>;
  /** The meetings a Google Meet panel sent the receptionist into (PANT-4315); absent in a stub. */
  fromPanel?(home: HomePath, slug: Slug): Promise<ReadonlySet<string>>;
  /** `lastCall`: also lets it take the last call of the phone account, a meeting that is already planned too. */
  approve(home: HomePath, slug: Slug, id: string, by: ChangeBy, lastCall?: boolean): Promise<MeetingActionResult>;
  decline(home: HomePath, slug: Slug, id: string, by: ChangeBy): Promise<MeetingActionResult>;
  join(home: HomePath, slug: Slug, wanted: HandJoin, by: ChangeBy): Promise<MeetingActionResult>;
  tool?(
    home: HomePath,
    slug: Slug,
    input: import('../meetings/call-tools.js').ToolRequest,
    by: ChangeBy,
  ): Promise<import('../meetings/call-tools.js').ToolResult>;
  admit(
    home: HomePath,
    slug: Slug,
    decision: import('../meetings/admission.js').GuestDecision,
    by: ChangeBy,
  ): Promise<MeetingActionResult>;
  leave(
    home: HomePath,
    slug: Slug,
    meeting: { id: string; handedOver: boolean },
    by: ChangeBy,
  ): Promise<MeetingActionResult>;
  /** Attends one meeting in networking mode or the standard mode (PANT-2766). */
  mode(
    home: HomePath,
    slug: Slug,
    meeting: { id: string; mode: import('../meetings/networking/store.js').MeetingMode },
    by: ChangeBy,
  ): Promise<MeetingModeResult>;
  /**
   * Switches the internal assistant on or off for one meeting, or with `series` for every meeting of its
   * series (s18-sit-in); a series switch drops the meeting's own, so it follows the series. `private`, `voice`
   * and `chat` switch one meeting on and choose where a room line may go (s18-speak-up).
   */
  companion(
    home: HomePath,
    slug: Slug,
    change: { id: string; companion: import('../meetings/companion/store.js').CompanionChoice; series?: boolean },
    by: ChangeBy,
  ): Promise<MeetingCompanionResult>;
  /** Whether the internal assistant sits in on one meeting, and where that comes from (s18-sit-in). */
  companionStatus(home: HomePath, slug: Slug, meeting: { id: string }): Promise<MeetingCompanionStatusResult>;
  /** Chooses how it is in one meeting, or in the meetings of one of the operator's calendars (PANT-4301). */
  stance(home: HomePath, slug: Slug, change: MeetingStanceChange, by: ChangeBy): Promise<MeetingStanceResult>;
  /** How it is in a meeting, a calendar's meetings or any other, and who chose that. */
  stanceStatus(
    home: HomePath,
    slug: Slug,
    owner?: import('../meetings/stance-choice.js').StanceOwner,
  ): Promise<{ ok: true; view: MeetingStanceView } | Refused>;
  /** Gives one meeting its own cover mode or N, or puts it back on the role's (s19). */
  cover(home: HomePath, slug: Slug, change: MeetingCoverChange, by: ChangeBy): Promise<MeetingCoverResult>;
  /** The cover mode and N of a role, or of one of its meetings, and where each comes from (s19). */
  coverStatus(home: HomePath, slug: Slug, meeting: { id?: string }): Promise<MeetingCoverStatusResult>;
  /** Answers the cover ask of a meeting the receptionist is in now (PANT-3366); it needs the running service. */
  coverReply(
    home: HomePath,
    slug: Slug,
    meeting: { id: string; answer: import('../meetings/cover/ask.js').CoverReply },
    by: ChangeBy,
  ): Promise<MeetingCoverReplyResult>;
  /** Says ahead, or during, whether a late meeting starts without asking or keeps notes only (PANT-3366). */
  coverSay(
    home: HomePath,
    slug: Slug,
    meeting: { id: string; say: import('../meetings/cover/ask.js').CoverSay },
    by: ChangeBy,
  ): Promise<MeetingCoverSayResult>;
  /**
   * One private reply to the internal assistant sitting in a meeting (s18-operator-replies); it needs the running
   * service. A reply never changes rules, permissions, knowledge levels or the protected settings.
   */
  companionReply(
    home: HomePath,
    slug: Slug,
    meeting: { id: string } & import('../meetings/companion/replies.js').CompanionReplyInput,
    by: ChangeBy,
  ): Promise<MeetingCompanionReplyResult>;
  /** The operator's yes to a room line waiting in a meeting (s18-speak-up); it needs the running service. */
  companionRoomLineApprove(
    home: HomePath,
    slug: Slug,
    line: { id: string; lineId: string },
    by: ChangeBy,
  ): Promise<MeetingCompanionRoomLineResult>;
  /** Answers the intro waiting in a meeting the receptionist is in now; it needs the running service. */
  intro(
    home: HomePath,
    slug: Slug,
    meeting: { id: string; answer: IntroAnswer },
    by: ChangeBy,
  ): Promise<MeetingIntroResult>;
  /** Reads the receptionist's calendar now, or answers from a read of the last few seconds. */
  sync(home: HomePath, slug: Slug): Promise<MeetingSyncResult>;
  /** The secret fields of a link joiner's wizard step; empty for anything else. */
  secretFields(adapter: string): readonly TerminalSecretField[];
  /** What a person starts before this joiner can be added; undefined when there is nothing to start. */
  joinerSetup(
    home: HomePath,
    input: { slug: Slug; adapter: string; settings: Record<string, unknown> },
  ): Promise<TerminalSetup | undefined>;
  addJoiner(
    home: HomePath,
    input: { slug: Slug; adapter: string; settings: Record<string, unknown>; secrets: ReadonlyMap<string, Secret> },
    by: ChangeBy,
  ): Promise<SettingsChangeResult>;
  removeJoiner(home: HomePath, input: { slug: Slug; adapter: string }, by: ChangeBy): Promise<SettingsChangeResult>;
}

/** The `system_audit` kinds about browser sessions. */
export type UiAuditKind = 'ui_pairing_locked' | 'ui_session_created' | 'ui_session_revoked';

export interface OperationContext {
  readonly home: HomePath;
  readonly actor: AuditActor;
  readonly via: OperationVia;
  /**
   * The surface an approved call was asked for on. An approval runs at the terminal (`via` is `cli`), but
   * what a request from the API or MCP may name, such as a file, stays limited as it was for that surface.
   */
  readonly requestedVia?: OperationVia;
  /** The approval this call runs under, when a person approved it at the terminal. */
  readonly approvalId?: string;
  /** How the caller confirmed this call, when it did; a handler passes it on to the audit row. */
  readonly confirmedVia?: ConfirmedVia;
  /** The MCP clientInfo.name (sanitized, capped at 64 chars) when called over MCP. */
  readonly client?: string;
  /** The caller's token id (never the token value) when called over API or MCP. */
  readonly tokenId?: string;
  /**
   * Protected values a person typed at the terminal for this call, keyed like the setup fields
   * they answer. Only the CLI sets it; they are never part of an operation's input or output.
   */
  readonly secrets?: ReadonlyMap<string, Secret>;
  readonly services: OperationServices;
  /**
   * The scopes the caller's token holds. Absent for the CLI run by the operator, who holds every
   * scope. A handler uses it to withhold sensitive fields from an operation a `read` token may call.
   */
  readonly scopes?: readonly OperationScope[];
  /**
   * The receptionists the caller's token is limited to. Absent for a caller with no limit. The registry
   * refuses an operation whose `slugArg` names another one; a handler that answers about several, or
   * takes a receptionist some other way, asks `mayReach`.
   */
  readonly receptionists?: readonly string[];
  /** Why a waiting approval of `operation` can never apply any more; the registry sets it (PANT-3520). */
  readonly outdated?: (operation: string, input: unknown) => Promise<string | undefined>;
  /** What comes back is shown on a page others may see (the Google Meet panel, PANT-4315): `screen.ask` keeps private sources out. */
  readonly sharedPage?: true;
}

/** The surface whose limits apply to this call: the one it was asked for on, when it was approved later. */
export function surfaceOf(ctx: OperationContext): OperationVia {
  return ctx.requestedVia ?? ctx.via;
}

/** True when the caller may act on and read the receptionist `slug`. */
export function mayReach(ctx: OperationContext, slug: string): boolean {
  return ctx.receptionists === undefined || ctx.receptionists.includes(slug);
}

/** True when the caller may read sensitive fields (transcripts, caller records). */
export function maySeeSensitive(ctx: OperationContext): boolean {
  return ctx.scopes === undefined || ctx.scopes.includes('read_sensitive');
}

/**
 * Marks an operation whose input is a setup answers document. The CLI may then ask a person for
 * the answers the flags left out before it calls the operation; `answers` and `input` translate
 * between the operation's input fields and the keys of the answers document.
 */
export interface OperationSetup {
  answers(input: Readonly<Record<string, unknown>>): Answers;
  input(answers: Answers): Record<string, unknown>;
  /**
   * `capability` for an operation that reconfigures one capability of an existing receptionist:
   * the answers then hold `slug` and `capability` beside that capability's own answers. `add` for one
   * that adds a receptionist to a home that may hold others: the short name it suggests avoids theirs.
   * Absent for `init`, which sets up the first one.
   */
  wizard?: 'capability' | 'add';
}

/**
 * An operation needing confirmation. `required` decides from the input whether this call needs it,
 * `describe` says what will happen (static wording plus validated input, never secret), and
 * `scriptable: false` means a script (`--yes`, an API or MCP call) cannot give it: a person must.
 * It may be decided from the input, where one operation changes both kinds of setting.
 */
export interface OperationConfirm<I> {
  required(input: I): boolean;
  describe(input: I): string;
  /**
   * What this call would do to what is stored now, as fixed text and counts, shown to the person at the
   * terminal before they confirm or approve. It changes nothing; a throw ends the call unconfirmed.
   */
  /** A batch has one summary and separately confirmed terminal decisions. */
  batch?(
    check: ApprovalCheck,
    input: I,
  ): Promise<{ summary: string; decisions: string[]; fields: TerminalSecretField[] }>;
  preview?(ctx: OperationContext, input: I): Promise<string>;
  scriptable: boolean | ((input: I) => boolean);
}

/** What `approvalRequiredWhen` may read: the same services a handler has, for this home. */
export type ApprovalCheck = Pick<OperationContext, 'home' | 'services'>;

export interface Operation<I extends ZodTypeAny, O extends ZodTypeAny> {
  /** Dotted and unique, e.g. `receptionist.add`. */
  name: string;
  /** Static text, never built from data. */
  description: string;
  input: I;
  /** Never holds a secret value. An optional `next` string is the next command to run. */
  output: O;
  surfaces: Record<OperationVia, boolean>;
  /** The input field that names the receptionist; a token limited to other receptionists is refused. */
  slugArg?: string;
  /** The other receptionists this call reaches: a token limited to some must hold every one of them. */
  alsoReaches?: (input: z.infer<I>) => readonly string[];
  /**
   * Needs install authority (D10): it reads or changes what belongs to the whole install, so a token
   * limited to some receptionists is refused on every surface, before any approval is stored.
   */
  installWide?: boolean;
  /**
   * Every approval is typed back as a one-time code at the terminal (D93). For these operations the
   * approval port itself also refuses to apply without that check, and a wrong code is audited.
   */
  terminalCode?: boolean;
  /**
   * True when, for this input, the approval is decided at a terminal only, whoever asked and whatever
   * the browser may decide otherwise (for example, a refresh without a preview).
   */
  terminalOnlyWhen?: (input: z.infer<I>) => boolean;
  class?: 'approval_required';
  /**
   * Conditional membership in the `approval_required` class, e.g. `settings.set` for protected keys.
   * Where that depends on what is stored, it reads it through `check`; a throw counts as required.
   */
  approvalRequiredWhen?: (input: z.infer<I>, check?: ApprovalCheck) => boolean | Promise<boolean>;
  /** Human-readable description of `approvalRequiredWhen` for `approvalRequiredList`. */
  approvalRequiredWhenLabel?: string;
  /**
   * What the pending approval says it does, in place of "Run <name> on <slug>"; undefined for that usual line.
   * One line, control characters escaped.
   */
  approvalSummary?: (input: z.infer<I>, check?: ApprovalCheck) => string | undefined | Promise<string | undefined>;
  /** Optional override for the per-operation output byte cap (defaults to DEFAULT_OUTPUT_BYTE_CAP). */
  outputByteCap?: number;
  /** Optional override for the largest request body the operator API takes for it (default 64 KiB). */
  inputByteCap?: number;
  /** Never empty. Mutating operations need `write` or `admin`. */
  scopes: readonly OperationScope[];
  /** Explicit declaration of whether this operation mutates state; `true` requires `write` or `admin` scope. */
  mutates: boolean;
  /**
   * A fixed-text refusal, checked once the input parses and before anything is asked, approved or run
   * (PANT-3021: an adapter that is planned and not built yet). It holds no input and no outside text:
   * every surface, the API included, shows it, and no approval is created for what it refuses.
   */
  refuse?: (input: z.infer<I>) => string | undefined;
  /**
   * Why this call could not apply as it stands, found without changing anything. Asked before an API or MCP
   * call becomes a pending approval, so a person is never asked to approve what then fails (PANT-3396). It
   * may name a question and its choices, never a value that was given.
   */
  precheck?: (check: ApprovalCheck, input: z.infer<I>) => Promise<string | undefined>;
  /**
   * What a person is about to approve, one line each, with the words that were given in quotes. Shown at the
   * terminal only: an API or MCP answer never carries such words. Never a protected value.
   */
  approvalDetails?: (input: z.infer<I>, check: ApprovalCheck) => readonly string[] | Promise<readonly string[]>;
  /**
   * Why a waiting approval of this call can never apply any more, such as a list that changed since (PANT-3520):
   * fixed text. It is then shown as outdated, with no way to approve it. Changes nothing.
   */
  outdated?: (check: ApprovalCheck, input: z.infer<I>) => Promise<string | undefined>;
  /**
   * The one value this call changes and what it holds now (PANT-3542), read without changing anything. Taken when
   * an API or MCP call becomes a pending approval and again when a person looks at it, so a change made in between
   * is shown with both values before it is approved. Never a protected value; undefined when it cannot say.
   */
  approvalTarget?: (
    check: ApprovalCheck,
    input: z.infer<I>,
  ) => Promise<import('../control/approvals/port.js').ApprovalTarget | undefined>;
  confirm?: OperationConfirm<z.infer<I>>;
  setup?: OperationSetup;
  /**
   * The protected values a person types at the terminal before this call applies (D41): asked by
   * the CLI when it runs the call, and by `cardea approve` when a person approves it. They reach the
   * handler as `ctx.secrets` and are never part of the input, so an API or MCP payload cannot carry
   * them. Empty, or undefined, when the input needs none.
   */
  terminalSecrets?(input: z.infer<I>, services: OperationServices): readonly TerminalSecretField[];
  /** How the person gets those values, shown at the terminal before the first is asked for. Static text. */
  terminalHelp?(input: z.infer<I>, services: OperationServices): string | undefined;
  /**
   * What the person at the terminal has to start by hand before this call applies: shown after the
   * confirmation, by the CLI and by `cardea approve`, until its test succeeds or they stop.
   */
  terminalSetup?(home: HomePath, input: z.infer<I>, services: OperationServices): Promise<TerminalSetup | undefined>;
  handler(ctx: OperationContext, input: z.infer<I>): Promise<z.infer<O>>;
}

// biome-ignore lint/suspicious/noExplicitAny: the registry holds operations of every input and output type.
export type AnyOperation = Operation<any, any>;

export interface InvokeOptions {
  /** True when the caller confirmed the action (typed confirmation, or `--yes` where scriptable). */
  confirmed?: boolean;
}

export interface OperationRegistry {
  readonly operations: readonly AnyOperation[];
  get(name: string): AnyOperation | undefined;
  /** Returns the marked untrusted JSON paths and sources for `operationName` (B6b.16). */
  untrustedPaths(operationName: string): { path: string; source: UntrustedSource }[];
  /**
   * Parses `input` with the operation's schema, enforces its confirmation, runs the handler and
   * parses the result with the output schema, so nothing outside the declared output leaves.
   */
  invoke(ctx: OperationContext, name: string, input: unknown, opts?: InvokeOptions): Promise<unknown>;
}
