// The settings service (R0.15): reads, seeds and changes the settings document of one receptionist
// in that receptionist's own file, and the install-level document in the registry. Every change is
// validated first, written in one transaction with a bump of `meta.settings_revision` and exactly
// one audit row, and nothing is written when a check fails.
//
// Three more things live here and are wired into the composition root by a later story: the chooser
// (for a slug, the adapters to resolve and the settings revision), the start check that blocks only
// the receptionist whose stored settings name an adapter this build does not have, and the answer
// rules inside `response_rules`, whose widening needs a person (D41).

import { userInfo } from 'node:os';
import type { Registry, ResolverChoice } from '@cardea/conversation';
import { isSupportedCountry } from 'libphonenumber-js';
import { HOST_CAPABILITY, plannedRefusal } from '../adapters/planned.js';
import { SECRETS_LOCAL_ID } from '../adapters/secrets-local.js';
import { signUpChoiceOf, useSignUpChoice } from '../adapters/sign-up-links.js';
import { claimFolder } from '../adapters/storage/fs-store.js';
import {
  ACCOUNTS_BLOCK,
  AccountRulesSchema,
  accountRulesOf,
  changedAccountRules,
  VERIFIED_FLOOR_NOTE,
  widenedAccounts,
} from '../answers/account-rules.js';
import { isAnswering } from '../answers/provider.js';
import { ANSWERS_BLOCK, answerRulesOf, changedAnswerRules, widenedAnswers } from '../answers/rules.js';
import { BOOKING_CAPABILITY } from '../capabilities.js';
import {
  AUTONOMY_MODES,
  type Autonomy,
  autonomyConnectionOf,
  autonomyRank,
  effectiveAutonomy,
  parseAutonomy,
  respondingOf,
  storedAutonomy,
} from '../channels/autonomy.js';
import { isChannel } from '../channels/kind.js';
import { tellsTheTruth } from '../character/automated-line.js';
import { type InstalledCharacter, readInstalledCharacter } from '../character/store.js';
import { MEETING_TRANSCRIPT_CAPABILITY } from '../contracts/meeting-transcript.js';
import { HANDOVER_RINGS, type HandoverRing, PUSH_KINDS } from '../contracts/push.js';
import { OFFER_KINDS, type OfferKind } from '../contracts/screening.js';
import { SECRETS_CAPABILITY } from '../core/adapters.js';
import type { HomePath } from '../home/resolve.js';
import {
  catalogue,
  grants,
  isOutsideLevel,
  type KnowledgeLevel,
  levelId,
  preservesLevels,
} from '../knowledge/catalogue.js';
import {
  ADAPTER_CHANGED,
  type AuditActor,
  type AuditRow,
  type AuditSurface,
  type ConfirmedVia,
  NO_ADAPTER,
  recordsValue,
  SETTINGS_CHANGED,
  writeAudit,
} from '../log/audit.js';
import { redact } from '../log/redact.js';
import { validRules } from '../meetings/call-tools.js';
import { joinsByLinkOnly } from '../meetings/joiners.js';
import type {
  AnswerRuleSettings,
  AnswersForSettings,
  ChangeBy,
  ChannelSettings,
  ForwardTargetSettings,
  JoinerSettings,
  SettingsChangeResult,
  SettingsServices,
  SettingsView,
  YourCalendarSettings,
} from '../operations/types.js';
import { plannedTargets } from '../phone/forward-plan.js';
import { LONG_WORDING, OWN_WORDING_MAX, parseWording, SHORT_WORDING, wordingKind } from '../recording/wording.js';
import { clipFileName } from '../room-sound/clips.js';
import {
  ANY_OWN_SOUND,
  parseRoomSoundChoice,
  parseRoomSoundKinds,
  parseRoomSoundLevel,
  ROOM_SOUND_CHOICES,
  ROOM_SOUND_KINDS,
  ROOM_SOUND_LEVEL,
  type RoomSoundChoice,
  type RoomSoundKind,
  type RoomSoundSettings,
} from '../room-sound/kinds.js';
import {
  DEFAULT_PERSON_ANSWER,
  defaultGreeting,
  type ForwardTarget,
  parseScreeningConfig,
  SCREENING_CAPS,
  teamGreeting,
  writtenGreeting,
} from '../screening/config.js';
import {
  RING_SECONDS,
  THROUGH_CHOICES,
  type ThroughChoice,
  UNANSWERED_CHOICES,
  type UnansweredChoice,
} from '../screening/through-choice.js';
import { isPersonal, spokenName } from '../store/answers-for.js';
import { MigrationError } from '../store/migrate.js';
import {
  describeOpenFailure,
  openReceptionistStore,
  type ReceptionistStore,
  ReceptionistStores,
} from '../store/receptionist-store.js';
import { parseSlug, type Slug } from '../store/slug.js';
import { type Store, StoreOpenError } from '../store/sqlite.js';
import { MOVED_AWAY, type SystemStore } from '../store/system-store.js';
import { approvalWaitMinutes } from './approval-wait.js';
import { channelProblem } from './channels.js';
import {
  CONTEXT_ASK_KEYS,
  CONTEXT_ASK_LINE_MAX,
  type ContextAskKey,
  type ContextAsks,
  contextAsksOf,
  parseContextAskLine,
} from './context-asks.js';
import {
  callerKey,
  DELIVERY_MODES,
  DELIVERY_SCORE,
  type DeliveryMode,
  HOUSE_RULES_LIST_MAX,
  houseRulesOf,
  QUESTIONS_FIRST,
  type StoredHouseRules,
  URGENT_HOURS,
  URGENT_HOURS_DEFAULT,
  URGENT_SIGN_MAX_CHARS,
  URGENT_SIGNS_MAX,
} from './house-rules.js';
import {
  AUTO_KINDS,
  type AutoKind,
  IMPROVE_BUDGET_MAX_CENTS,
  IMPROVE_MODES,
  type ImproveMode,
  improveOf,
} from './improve.js';
import { openInstalledRegistry, parseInstallSetting, readInstallDocument } from './install.js';
import {
  PERSONA_AUDIENCES,
  PERSONA_CAPS,
  type PersonaAudience,
  type PersonaBlock,
  type PersonaSettings,
  parseReferralRange,
  personaOf,
  REFERRAL_DIRECTIONS,
  type ReferralDirection,
  type ReferralRange,
  referralRangeText,
  splitTagged,
  taggedText,
} from './persona.js';
import { DEFAULT_TYPE, defaultSettings } from './presets.js';
import {
  type HumanReviewKind,
  isCoverOn,
  isHumanReviewOff,
  isKeepPeriod,
  isQuieter,
  isRepliesHoldKey,
  isRepliesHoldOff,
  protectedBlockOf,
  widensNotes,
} from './protected.js';
import {
  DEFAULT_RESEARCH,
  RESEARCH_DEPTHS,
  RESEARCH_IN_CALLS,
  type ResearchDepth,
  type ResearchInCalls,
  type ResearchSettings,
  researchOf,
  researchRaises,
} from './research.js';
import {
  fixedRulesFor,
  rulesHashOf,
  type SafetyBlock,
  SEGMENT_MAX_CHARS,
  SEGMENTS_MAX,
  SHIPPED_RULES_VERSIONS,
} from './safety.js';
import {
  ACCOUNT_LABEL,
  type AdapterChoice,
  AUTO_JOIN,
  BOOKING_CREATE_MODES,
  BOOKING_DAILY_LIMIT_MAX,
  BOOKING_DAYS_AHEAD_MAX,
  BOOKING_MODES,
  BOOKING_NOTICE_HOURS_MAX,
  type BookingCreateMode,
  type BookingMode,
  BRAIN_LIMITS,
  BRAIN_MODEL_MAX,
  BRAIN_MODEL_PATTERN,
  BRAIN_MODES,
  type BrainKey,
  type BrainMode,
  bookingOf,
  brainOf,
  CHANNELS_MAX,
  CHATTINESS,
  type ChannelEntry,
  type Chattiness,
  COMPANION_ASK_ABOUT,
  COMPANION_LINE_MAX,
  COMPANION_NOTE_GAP_SECONDS,
  COMPANION_NOTES_PER_CALL,
  COMPANION_PRIVATE_NOTE,
  COMPANION_ROOM_LINE_GAP_MINUTES,
  COMPANION_ROOM_LINES_PER_CALL,
  COMPANION_ROOM_PAUSE_SECONDS,
  COMPANION_ROOM_VOICE,
  COMPANION_SIT_IN,
  COMPANION_SPEND_CENTS,
  COVER_AFTER_MINUTES,
  COVER_MODES,
  COVER_OPERATOR_NAME_MAX,
  COVER_OPERATOR_NAMES_MAX,
  COVER_SPOKEN_NAME_MAX,
  chattinessSettingOf,
  connectionKey,
  coverSpokenName,
  DIAL_IN_COUNTRIES_MAX,
  defaultRepliesHold,
  describeIssues,
  earlyAnswerOf,
  effectiveRepliesHold,
  elevationOf,
  HANDOVER_WAIT_SECONDS,
  handoverRingOf,
  handoverWaitSecondsOf,
  INTRO_LINKS_MAX,
  INTRO_POST,
  INTRO_TEXT_MAX,
  type InvitationsChoice,
  isIntroLink,
  isWayOrder,
  JOIN_KINDS,
  JOINERS_MAX,
  judgeModelOf,
  LEVELS,
  MEETING_ADDRESS,
  MEETING_DISPLAY_NAME_MAX,
  MEETING_LISTEN,
  MEETING_NUMBERS,
  MEETING_OPENING_LINE_MAX,
  MEETING_SELECT,
  MEETING_SERVICES,
  MEETING_STANCE,
  MEETING_STT,
  MEETING_WITH_OPERATOR,
  type MeetingNumberKey,
  type MeetingService,
  type MeetingSettings,
  meetingNumberAllowed,
  meetingsOf,
  mentionFirstOf,
  NEW_RECORDINGS_DAYS,
  PRONUNCIATION_SPOKEN_MAX,
  PRONUNCIATION_TERM_MAX,
  PRONUNCIATIONS_MAX,
  type PronunciationMap,
  parseSettingsDocument,
  pronunciationsOf,
  pushKindOn,
  putThroughOf,
  RECALL_LIMITS,
  RECOMMENDED_ORDERS,
  REPLIES_EXPIRE_DAYS,
  RETENTION_DAYS_MAX,
  type RecallKey,
  type RetentionSettings,
  ROOM_PICTURE,
  RULE_BLOCK_NAME,
  recallOf,
  repliesExpireDaysOf,
  retentionOf,
  roomSoundOf,
  type ScriptedChoices,
  SELLER_HANDLINGS,
  SELLERS_KEEP_LIMIT,
  SELLERS_SIGN_MAX,
  SELLERS_SIGNS_MAX,
  SELLERS_STANDING_OFFER_MAX,
  type SellerHandling,
  type SettingsDocument,
  SettingsError,
  sellersOf,
  TEXT_LIMITS,
  type TextLimitKey,
  TRUSTED_ORGANISERS_MAX,
  TYPE_IDS,
  type TypeId,
  textLimitsOf,
  WAY_KINDS,
  WAY_ORDER_RULE,
  type WayKind,
  WHEN_NOT_READY,
} from './schema.js';
import { SCREEN_SPEND_CENTS, screenOf } from './screen.js';

const ADAPTER_ID = /^[a-z][a-z_]*\.[a-z0-9][a-z0-9_-]*$/;
const SETTING_KEY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,3}$/;

/** A settings field of an adapter whose name says it holds a credential is never shown. */
const CREDENTIAL_FIELD = /key|token|secret|pass|credential|authorization/i;

const REDACTED = '[redacted]';

const ANSWERS_SETTING = `response_rules.${ANSWERS_BLOCK}`;

/** The settings of one receptionist as stored, with the revision a running service compares. */
export interface StoredSettings {
  document: SettingsDocument;
  /** 0 until the first write. */
  revision: number;
  /** False for a receptionist that predates settings: `document` is then the default one. */
  stored: boolean;
}

/** Reads the settings of the receptionist `store` belongs to; throws a SettingsError when they are not valid. */
export async function readSettings(store: Store): Promise<StoredSettings> {
  const meta = await store.get<{ value: string }>("select value from meta where key = 'settings_revision'");
  const revision = Number(meta?.value ?? 0);
  const row = await store.get<{ document: string }>('select document from settings where singleton = 1');
  if (row === undefined) return { document: defaultSettings(), revision, stored: false };
  let raw: unknown;
  try {
    raw = JSON.parse(row.document);
  } catch {
    throw new SettingsError('the stored settings are not valid JSON; restore the receptionist from a backup');
  }
  return { document: parseSettingsDocument(raw), revision, stored: true };
}

/**
 * The connections a receptionist has stored and whether it may respond at all (PANT-2940): what
 * decides whether approving a held Gmail draft sends it.
 */
export async function storedMailConnections(store: Store) {
  const { document } = await readSettings(store);
  return { channels: document.channels ?? [], responding: respondingOf(document) };
}

/** Validates and stores `document` and bumps the revision. Call it inside a transaction. */
export async function writeSettings(tx: Store, document: SettingsDocument): Promise<number> {
  const valid = parseSettingsDocument(document);
  await tx.run(
    `insert into settings (singleton, document, updated_at) values (1, ?, ?)
     on conflict (singleton) do update set document = excluded.document, updated_at = excluded.updated_at`,
    [JSON.stringify(valid), new Date().toISOString()],
  );
  await tx.run("update meta set value = cast(cast(value as integer) + 1 as text) where key = 'settings_revision'");
  const meta = await tx.get<{ value: string }>("select value from meta where key = 'settings_revision'");
  return Number(meta?.value ?? 0);
}

/**
 * Keeps the name of the operator's own tile, tapped in a meeting (PANT-4524), for the next one. One that cannot be
 * kept, or no longer fits, counts for that meeting only. The names that are kept now.
 */
export async function keepOperatorName(
  tx: Store,
  receptionistId: string,
  name: string,
  by: ChangeBy,
): Promise<readonly string[]> {
  const { document } = await readSettings(tx);
  const names = meetingsOf(document).cover.operator_names;
  const kept = name.trim();
  if (
    names.some((one) => one.toLowerCase() === kept.toLowerCase()) ||
    names.length >= COVER_OPERATOR_NAMES_MAX ||
    kept.length < 1 ||
    kept.length > COVER_OPERATOR_NAME_MAX ||
    kept.includes(',') ||
    !SEGMENT.test(kept)
  )
    return names;
  const next = [...names, kept];
  await writeSettings(tx, withCover(document, { operator_names: next }));
  await writeAudit(tx, {
    kind: SETTINGS_CHANGED,
    receptionistId,
    actor: by.actor,
    surface: by.via,
    via: by.via,
    ...(by.client ? { client: by.client } : {}),
    ...(by.tokenId ? { tokenId: by.tokenId } : {}),
    key: 'meetings.cover.operator_names',
  });
  return next;
}

/** One protected meeting setting that setup changed, as its audit row says it: an address or line is never a value of one. */
interface InvitationChange {
  key:
    | 'meetings.auto_join'
    | 'meetings.hearing'
    | 'meetings.select'
    | 'meetings.invite_address'
    | 'meetings.opening_line'
    | 'meetings.record_audio';
  from?: string;
  to?: string;
}

/** The document with setup's answer to which events are invitations, and what that answer changed. */
function withInvitations(
  document: SettingsDocument,
  choice: InvitationsChoice | undefined,
): { document: SettingsDocument; changed: InvitationChange[] } {
  const now = meetingsOf(document);
  // A no turns joining off; a yes turns it back on only where it was off, so a narrower choice stands.
  const autoJoin =
    choice?.join === false ? 'off' : choice?.join === true && now.auto_join === 'off' ? 'anyone' : undefined;
  const newAutoJoin = autoJoin !== undefined && autoJoin !== now.auto_join;
  const newSelect = choice?.select !== undefined && choice.select !== now.select;
  const newAddress = choice?.invite_address !== undefined && choice.invite_address !== now.invite_address;
  const newHearing = choice?.hearing !== undefined && choice.hearing !== now.hearing;
  const newOpening = choice?.opening_line !== undefined && choice.opening_line !== now.opening_line;
  const newRecordAudio =
    choice?.record_audio !== undefined && (choice.record_audio !== now.record_audio || !now.record_audio_chosen);
  if (!newHearing && !newAutoJoin && !newSelect && !newAddress && !newOpening && !newRecordAudio)
    return { document, changed: [] };
  return {
    document: withMeetings(document, {
      ...(newHearing ? { hearing: choice.hearing } : {}),
      ...(newAutoJoin ? { auto_join: autoJoin } : {}),
      ...(newSelect ? { select: choice.select } : {}),
      ...(newAddress ? { invite_address: choice.invite_address } : {}),
      ...(newOpening ? { opening_line: choice.opening_line } : {}),
      ...(newRecordAudio ? { record_audio: choice.record_audio } : {}),
    }),
    changed: [
      ...(newHearing ? [{ key: 'meetings.hearing' as const, from: now.hearing, to: choice.hearing }] : []),
      ...(newAutoJoin ? [{ key: 'meetings.auto_join' as const, from: now.auto_join, to: autoJoin }] : []),
      ...(newSelect ? [{ key: 'meetings.select' as const, from: now.select, to: choice.select }] : []),
      ...(newAddress ? [{ key: 'meetings.invite_address' as const }] : []),
      ...(newOpening ? [{ key: 'meetings.opening_line' as const }] : []),
      ...(newRecordAudio
        ? [{ key: 'meetings.record_audio' as const, from: String(now.record_audio), to: String(choice.record_audio) }]
        : []),
    ],
  };
}

/** What setup chose on top of the type preset. It is stored with the seed, in the same transaction. */
export interface SeedChoices {
  scripted?: ScriptedChoices;
  brainModel?: string;
  /** "Quick only" (PANT-3537): no deep thinker. Left out, there is one when the company has a stronger model. */
  quickOnly?: true;
  /** The answer to the recording question. */
  recording?: { audio_default: boolean; announce: boolean; wording?: string };
  /** One entry per capability setup asked about: the adapter with its settings, or null for none. */
  adapters?: Readonly<Record<string, AdapterChoice | null>>;
  /** Which events of the calendar are invitations. The audit rows name the keys and hold no address. */
  booking?: { mode: 'hold'; event_type?: string; time_zone: string } | undefined;
  invitations?: InvitationsChoice;
  /**
   * Rule blocks stored under `response_rules`, by name (for example `screening`). Each carries its
   * own `version`. The audit row names the block and holds none of it.
   */
  rules?: Readonly<Record<string, Record<string, unknown>>>;
  /** The answer to the room sound question (D79); only what differs from the defaults is stored. */
  room_sound?: Partial<RoomSoundSettings>;
  /** How it sounds (PANT-3007): the `persona` keys and `chattiness` the wizard's sound step chose; left out, the defaults. */
  persona?: { fillers?: boolean; offers?: readonly { kind: OfferKind; text: string }[] };
  chattiness?: Chattiness;
  /** Asking for context first (PANT-2946): the `context_asks` lines the wizard's step wrote; left out, none. */
  contextAsks?: ContextAsks;
  /** What to do with sellers and would-be partners (PANT-3540); left out, they are heard out. */
  sellers?: { handling: SellerHandling };
  /**
   * The role the wizard set up (PANT-3336, D108): its audience and, unless it keeps the owner default (the
   * receptionist's own entries only), the knowledge levels it is granted. Both are protected (D41).
   */
  role?: {
    audience: PersonaAudience;
    knowledge?: readonly string[];
    /** The shipped way of working of a ready-made role (`assistants/role-ways.ts`). */
    way?: { purpose: string; playbook: string };
    /** Research in calls it hosts (PANT-3342): the role template's defaults; only what differs is written. */
    research?: ResearchSettings;
  };
  /** Who chose, for the audit rows of these values. */
  by?: { actor: AuditActor; surface?: AuditSurface; osUser?: string; confirmedVia?: ConfirmedVia };
}

export interface SeedInput {
  receptionistId: string;
  /** Being made now, and not one from before there were settings: it gets the recommended orders (PANT-4311). */
  isNew?: true;
  /** The receptionist's type; the default type when left out. */
  type?: TypeId;
  /** Test seam; production seeds the ten capability ids. */
  capabilities?: readonly string[];
  /** The setup wizard's choices (f6-apply-rollback); a plain create leaves them out. */
  choices?: SeedChoices;
}

const ownOrders = () =>
  Object.fromEntries(Object.entries(RECOMMENDED_ORDERS).map(([service, order]) => [service, [...order]]));

/** The preset document with setup's choices on top, and one audit row per choice that differs from the preset. */
export function withChoices(
  preset: SettingsDocument,
  receptionistId: string,
  choices: SeedChoices,
): { document: SettingsDocument; rows: AuditRow[] } {
  const by = {
    actor: choices.by?.actor ?? 'operator',
    receptionistId,
    ...(choices.by?.surface ? { surface: choices.by.surface } : {}),
    ...(choices.by?.osUser ? { osUser: choices.by.osUser } : {}),
    ...(choices.by?.confirmedVia ? { confirmedVia: choices.by.confirmedVia } : {}),
  } as const;
  const rows: AuditRow[] = [];
  let document = preset;
  if (choices.brainModel) {
    document = { ...document, brain: { model: choices.brainModel } };
    rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'brain.model' });
  }
  if (choices.quickOnly) {
    document = { ...document, brain: { ...document.brain, mode: 'quick' } };
    rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'brain.mode' });
  }
  if (choices.recording !== undefined) {
    // A new receptionist tells callers in the short words unless setup chose others; one set up before keeps the long.
    const wording = choices.recording.wording ?? SHORT_WORDING;
    document = { ...document, recording: { ...document.recording, ...choices.recording, wording } };
    rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'recording.wording', to: wordingKind(wording) });
    for (const field of ['audio_default', 'announce'] as const) {
      const from = preset.recording[field];
      const to = choices.recording[field];
      if (from === to) continue;
      rows.push({
        kind: SETTINGS_CHANGED,
        ...by,
        key: `recording.${field}`,
        from: auditValue(from),
        to: auditValue(to),
      });
    }
    // Asked about sound at all, it keeps the sound for a month; one set up before keeps what it had.
    if (retentionOf(document).recordings_days === null) {
      document = { ...document, retention: { ...retentionOf(document), recordings_days: NEW_RECORDINGS_DAYS } };
      rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'retention.recordings_days', to: String(NEW_RECORDINGS_DAYS) });
    }
  }
  for (const [capability, choice] of Object.entries(choices.adapters ?? {})) {
    if (capability === SECRETS_CAPABILITY) continue;
    const before = preset.adapters[capability] ?? null;
    if (JSON.stringify(before) === JSON.stringify(choice)) continue;
    document = { ...document, adapters: { ...document.adapters, [capability]: choice } };
    rows.push({
      kind: ADAPTER_CHANGED,
      ...by,
      capability,
      from: before?.id ?? NO_ADAPTER,
      to: choice?.id ?? NO_ADAPTER,
    });
  }
  if (choices.booking) {
    document = { ...document, booking: choices.booking };
    for (const key of Object.keys(choices.booking)) rows.push({ kind: SETTINGS_CHANGED, ...by, key: `booking.${key}` });
  }
  const invites = withInvitations(document, choices.invitations);
  document = invites.document;
  for (const changed of invites.changed) rows.push({ kind: SETTINGS_CHANGED, ...by, ...changed });
  const setup = choices.scripted;
  if (setup) {
    if (setup.meetings) {
      document = { ...document, meetings: { ...document.meetings, ...setup.meetings } };
      for (const key of Object.keys(setup.meetings))
        rows.push({ kind: SETTINGS_CHANGED, ...by, key: `meetings.${key}` });
    }
    if (setup.booking) {
      document = { ...document, booking: { ...document.booking, ...setup.booking } };
      for (const key of Object.keys(setup.booking)) rows.push({ kind: SETTINGS_CHANGED, ...by, key: `booking.${key}` });
    }
    if (setup.level !== undefined) {
      document = { ...document, level: setup.level };
      rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'level', from: preset.level, to: setup.level });
    }
    if (setup.may_respond !== undefined) {
      document = { ...document, response_rules: { ...document.response_rules, may_respond: setup.may_respond } };
      rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'response_rules.may_respond', to: String(setup.may_respond) });
    }
  }
  // How it sounds (PANT-3007): only what differs from the defaults is stored, each named in its own audit row.
  const persona = choices.persona ?? {};
  if (persona.fillers !== undefined || (persona.offers?.length ?? 0) > 0) {
    document = withPersona(document, {
      ...(persona.fillers === undefined ? {} : { fillers: persona.fillers }),
      ...((persona.offers?.length ?? 0) > 0 ? { offers: persona.offers?.map((offer) => ({ ...offer })) } : {}),
    });
    if (persona.fillers !== undefined) {
      rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'persona.fillers', to: auditValue(persona.fillers) });
    }
    if ((persona.offers?.length ?? 0) > 0) rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'persona.offers' });
  }
  if (choices.role !== undefined) {
    // Nothing stored reads as outside, so only an inside role is written.
    if (choices.role.audience !== 'outside') {
      document = withPersona(document, { audience: choices.role.audience });
      rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'persona.audience', to: choices.role.audience });
    }
    if (choices.role.way !== undefined) {
      const { purpose, playbook } = choices.role.way;
      document = withPersona(document, { purpose, playbook });
      for (const key of ['persona.purpose', 'persona.playbook']) rows.push({ kind: SETTINGS_CHANGED, ...by, key });
    }
    if (choices.role.knowledge !== undefined) {
      document = { ...document, knowledge: { ...document.knowledge, levels: [...choices.role.knowledge] } };
      // Level ids may be the operator's own, so the key is recorded alone.
      rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'knowledge.levels' });
    }
    // Only what differs from the defaults is written (PANT-3342).
    const research = choices.role.research;
    if (research !== undefined) {
      const changed = (Object.keys(DEFAULT_RESEARCH) as (keyof ResearchSettings)[]).filter(
        (key) => research[key] !== DEFAULT_RESEARCH[key],
      );
      if (changed.length > 0) {
        document = {
          ...document,
          research: { ...document.research, ...Object.fromEntries(changed.map((key) => [key, research[key]])) },
        };
        for (const key of changed)
          rows.push({ kind: SETTINGS_CHANGED, ...by, key: `research.${String(key)}`, to: String(research[key]) });
      }
    }
  }
  if (choices.chattiness !== undefined) {
    document = { ...document, chattiness: choices.chattiness };
    rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'chattiness', to: choices.chattiness });
  }
  // Each line is named in its own audit row; the row holds none of the operator's words.
  const asks = Object.entries(choices.contextAsks ?? {}).filter(([, line]) => line !== undefined && line !== '');
  if (asks.length > 0) {
    document = { ...document, context_asks: Object.fromEntries(asks) };
    for (const [key] of asks) rows.push({ kind: SETTINGS_CHANGED, ...by, key: `context_asks.${key}` });
  }
  for (const [name, block] of Object.entries(choices.rules ?? {})) {
    if (!RULE_BLOCK_NAME.test(name) || name === 'version' || name === 'may_respond') continue;
    document = { ...document, response_rules: { ...document.response_rules, [name]: block } };
    rows.push({ kind: SETTINGS_CHANGED, ...by, key: `response_rules.${name}` });
  }
  const handling = choices.sellers?.handling;
  const heardBefore = sellersOf(preset).handling;
  if (handling !== undefined && handling !== heardBefore) {
    document = { ...document, sellers: { ...document.sellers, handling } };
    rows.push({ kind: SETTINGS_CHANGED, ...by, key: 'sellers.handling' });
  }
  const defaults = roomSoundOf(preset);
  for (const field of ['choice', 'kinds', 'level_dbfs'] as const) {
    const chosen = choices.room_sound?.[field];
    if (chosen === undefined) continue;
    const text = (value: RoomSoundSettings[typeof field]) => (Array.isArray(value) ? value.join(',') : String(value));
    if (text(chosen) === text(defaults[field])) continue;
    document = { ...document, room_sound: { ...document.room_sound, [field]: chosen } };
    rows.push({
      kind: SETTINGS_CHANGED,
      ...by,
      key: `room_sound.${field}`,
      from: text(defaults[field]),
      to: text(chosen),
    });
  }
  return { document, rows };
}

/** Seeds inside a transaction that is already open. Returns false when settings are already stored. */
async function seedIn(tx: Store, init: SeedInput): Promise<boolean> {
  if ((await tx.get('select 1 as found from settings where singleton = 1')) !== undefined) return false;
  const preset = defaultSettings(init.type ?? DEFAULT_TYPE, init.capabilities);
  const document: SettingsDocument =
    init.isNew === true ? { ...preset, meetings: { ...preset.meetings, orders: ownOrders() } } : preset;
  const chosen = withChoices(document, init.receptionistId, init.choices ?? {});
  // One write and one revision: the preset and setup's choices are stored together.
  await writeSettings(tx, chosen.document);
  // One row per seeded group (B5.16). The preset chose these values, so the actor is the system.
  const seeded = { actor: 'system', receptionistId: init.receptionistId, seeded: true } as const;
  const rows: AuditRow[] = [
    { kind: SETTINGS_CHANGED, ...seeded, key: 'type', to: document.type },
    { kind: SETTINGS_CHANGED, ...seeded, key: 'level', to: document.level },
    { kind: SETTINGS_CHANGED, ...seeded, key: 'response_rules.may_respond', to: 'false' },
    { kind: SETTINGS_CHANGED, ...seeded, key: 'recording' },
    { kind: SETTINGS_CHANGED, ...seeded, key: 'safety' },
  ];
  for (const [capability, choice] of Object.entries(document.adapters)) {
    if (choice !== null) rows.push({ kind: ADAPTER_CHANGED, ...seeded, capability, from: NO_ADAPTER, to: choice.id });
  }
  for (const row of [...rows, ...chosen.rows]) await writeAudit(tx, row);
  return true;
}

/**
 * Gives a new receptionist the settings of its type (B5.1): level, type and rules from the preset,
 * `may_respond` false whatever the type, the preset's memory adapter and no other adapter. Writes
 * one audit row per seeded group, marked seeded. Changes nothing when settings are already stored.
 */
export function seedSettings(store: Store, init: SeedInput): Promise<boolean> {
  return store.transaction((tx) => seedIn(tx, init));
}

/** The OS account recorded with a change, reduced to the characters an audit row accepts. */
export function osUserName(): string {
  let name = '';
  try {
    name = userInfo().username;
  } catch {
    // No account entry for this uid (a bare container user).
  }
  return name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'unknown';
}

const INVALID = Symbol('invalid');

/** One key `settings set` accepts: how its text form is read, where it lives and when it needs a confirmation. */
interface Settable<T> {
  /** What the value may be; for some keys that depends on the stored document. */
  allowed: string | ((document: SettingsDocument) => string);
  parse(value: string, document: SettingsDocument): T | typeof INVALID;
  read(document: SettingsDocument): T;
  write(document: SettingsDocument, value: T): SettingsDocument;
  /** True when going from `from` to `to` gives the receptionist more freedom (B5.3). */
  raises?(from: T, to: T): boolean;
  /** The key and values the audit row records, when they are not the key and value set. */
  audited?: { key: string; value(document: SettingsDocument): string };
}

const oneOf =
  <T extends string>(values: readonly T[]) =>
  (value: string): T | typeof INVALID =>
    (values as readonly string[]).includes(value) ? (value as T) : INVALID;

const bool = (value: string): boolean | typeof INVALID =>
  value === 'true' ? true : value === 'false' ? false : INVALID;

/** The document with some `house_rules` keys replaced (PANT-3530). */
const withHouseRules = (document: SettingsDocument, change: Partial<StoredHouseRules>): SettingsDocument => ({
  ...document,
  house_rules: { ...document.house_rules, ...change },
});

type HouseRulesFlag = 'prices_from_knowledge' | 'ask_one_pager' | 'one_pager_auto_send' | 'partner_direction';

const houseRulesFlag = (name: HouseRulesFlag): Record<string, Settable<boolean>> => ({
  [`house_rules.${name}`]: {
    allowed: 'true or false',
    parse: bool,
    read: (document) => houseRulesOf(document)[name],
    write: (document, value) => withHouseRules(document, { [name]: value }),
  },
});

/** `house_rules.questions_first_<kind>` (PANT-4292): real questions before a put-through or a booking. */
const houseRulesQuestions = (
  name: 'questions_first_project' | 'questions_first_job' | 'questions_first_partner' | 'questions_first_other',
): Record<string, Settable<number>> => ({
  [`house_rules.${name}`]: {
    allowed: `a whole number from ${QUESTIONS_FIRST.min} (do not wait) to ${QUESTIONS_FIRST.max}`,
    parse: (value) => {
      const n = /^\d$/.test(value.trim()) ? Number(value.trim()) : Number.NaN;
      return n >= QUESTIONS_FIRST.min && n <= QUESTIONS_FIRST.max ? n : INVALID;
    },
    read: (document) => houseRulesOf(document)[name],
    write: (document, value) => withHouseRules(document, { [name]: value }),
  },
});

/** `house_rules.<list>.add` and `.remove`: a phone number in international form or an email address. */
const houseRulesCallerList = (
  name: 'always_through' | 'never_through',
): Record<string, Settable<readonly string[]>> => ({
  [`house_rules.${name}.add`]: {
    allowed: 'a phone number like +13035550100, or an email address',
    parse: (value, document) => {
      const key = callerKey(value);
      if (key === undefined) return INVALID;
      const current = houseRulesOf(document)[name];
      if (current.includes(key)) return current;
      return current.length >= HOUSE_RULES_LIST_MAX ? INVALID : [...current, key];
    },
    read: (document) => houseRulesOf(document)[name],
    write: (document, value) => withHouseRules(document, { [name]: [...value] }),
  },
  [`house_rules.${name}.remove`]: {
    allowed: 'a phone number or email address on the list',
    parse: (value, document) => {
      const key = callerKey(value) ?? value.trim();
      return houseRulesOf(document)[name].filter((entry) => entry !== key);
    },
    read: (document) => houseRulesOf(document)[name],
    write: (document, value) => withHouseRules(document, { [name]: [...value] }),
  },
});

/**
 * `autonomy.<connection>` (PANT-2940, D88): what one connected message channel may do on its own.
 * A move to a more autonomous mode is protected (D41): only a person confirming at the terminal makes it.
 */
const autonomySetting = (connection: string, slug: string): Settable<Autonomy> => {
  const entryOf = (document: SettingsDocument) => {
    const entry = (document.channels ?? []).find((c) => connectionKey(c) === connection);
    if (entry === undefined) throw new SettingsError(`${connection} is not connected to ${slug}`);
    // Only a mail connection reads its mode in this version; any other would keep a setting that does nothing.
    if (entry.id !== 'channel.gmail' && entry.id !== 'channel.imap')
      throw new SettingsError(`${connection} has no autonomy modes; Gmail connections do`);
    return entry;
  };
  return {
    allowed: AUTONOMY_MODES.join(', '),
    parse: (value) => parseAutonomy(value) ?? INVALID,
    read: (document) => storedAutonomy(entryOf(document)),
    write: (document, value) => {
      entryOf(document);
      return {
        ...document,
        channels: (document.channels ?? []).map((c) =>
          connectionKey(c) === connection ? { ...c, autonomy: value } : c,
        ),
      };
    },
    raises: (from, to) => autonomyRank(to) > autonomyRank(from),
    audited: { key: 'channels.autonomy', value: (document) => storedAutonomy(entryOf(document)) },
  };
};

const recordingFlag = (field: 'per_call_override' | 'announce'): Settable<boolean> => ({
  allowed: 'true or false',
  parse: bool,
  read: (document) => document.recording[field],
  write: (document, value) => ({ ...document, recording: { ...document.recording, [field]: value } }),
});

/** A retention period: a shorter one deletes data sooner, so it needs a confirmation. */
const retentionDays = (field: keyof RetentionSettings): Settable<number | null> => ({
  allowed: `a whole number of days from 1 to ${RETENTION_DAYS_MAX}, or keep`,
  parse: (value) => {
    if (value === 'keep') return null;
    const days = /^[1-9][0-9]{0,3}$/.test(value) ? Number(value) : Number.NaN;
    return days <= RETENTION_DAYS_MAX ? days : INVALID;
  },
  read: (document) => retentionOf(document)[field],
  write: (document, value) => ({
    ...document,
    retention: { ...retentionOf(document), ...document.retention, [field]: value },
  }),
  raises: (from, to) => to !== null && (from === null || to < from),
});

/** A change of the safety block: audited as the rules hash before and after, never the text. */
const safetyChange = (
  auditKey: 'rules_version' | 'operator_segments',
  change: Pick<Settable<SafetyBlock>, 'allowed' | 'parse'>,
): Settable<SafetyBlock> => ({
  ...change,
  read: (document) => document.safety,
  write: (document, value) => ({ ...document, safety: value }),
  audited: { key: `safety.${auditKey}`, value: (document) => rulesHashOf(document.safety) },
});

/** A text limit (channels plan 4.1): a whole number from 1 to the key's hard upper bound. */
const textLimit = (key: TextLimitKey): Settable<number> => ({
  allowed: `a whole number from 1 to ${TEXT_LIMITS[key].max}`,
  parse: (value) => {
    const n = /^[1-9][0-9]{0,2}$/.test(value) ? Number(value) : 0;
    return n >= 1 && n <= TEXT_LIMITS[key].max ? n : INVALID;
  },
  read: (document) => textLimitsOf(document)[key],
  write: (document, value) => ({ ...document, text: { ...document.text, [key]: value } }),
});

/** A number of the search through earlier conversations (m6-recall). */
const recallNumber = (key: RecallKey): Settable<number> => ({
  allowed: `a whole number from ${RECALL_LIMITS[key].min} to ${RECALL_LIMITS[key].max}`,
  parse: (value) => {
    const n = /^(0|[1-9][0-9]{0,3})$/.test(value) ? Number(value) : -1;
    return n >= RECALL_LIMITS[key].min && n <= RECALL_LIMITS[key].max ? n : INVALID;
  },
  read: (document) => recallOf(document)[key],
  write: (document, value) => ({ ...document, memory: { ...document.memory, [key]: value } }),
});

/** The model that talks, or `none` while no model provider is chosen. */
const talkModelOf = (document: SettingsDocument): string => {
  const model = (document.adapters.llm?.settings as { model?: unknown } | undefined)?.model;
  return typeof model === 'string' ? model : 'none';
};

/** A number of the background brain's budget (PANT-2904). */
const brainNumber = (key: BrainKey): Settable<number> => ({
  allowed: `a whole number from ${BRAIN_LIMITS[key].min} to ${BRAIN_LIMITS[key].max}`,
  parse: (value) => {
    const n = /^[1-9][0-9]{0,5}$/.test(value) ? Number(value) : -1;
    return n >= BRAIN_LIMITS[key].min && n <= BRAIN_LIMITS[key].max ? n : INVALID;
  },
  read: (document) => brainOf(document)[key],
  write: (document, value) => ({ ...document, brain: { ...document.brain, [key]: value } }),
});

/** The document with some improve keys changed; only what was set is stored (PANT-3316). */
const withImprove = (
  document: SettingsDocument,
  change: NonNullable<SettingsDocument['improve']>,
): SettingsDocument => ({ ...document, improve: { ...document.improve, ...change } });

/** `improve.auto.<kind>` (PANT-3316, D106): protected, so only a person at the terminal switches a kind to auto. */
const improveAuto = (kind: AutoKind): Settable<ImproveMode> => ({
  allowed: IMPROVE_MODES.join(', '),
  parse: oneOf(IMPROVE_MODES),
  read: (document) => improveOf(document).auto[kind],
  write: (document, value) => withImprove(document, { auto: { ...document.improve?.auto, [kind]: value } }),
  raises: (from, to) => from === 'ask' && to === 'auto',
});

/** The document with some meeting keys changed; only what was set is stored. */
const withMeetings = (
  document: SettingsDocument,
  change: NonNullable<SettingsDocument['meetings']>,
): SettingsDocument => ({ ...document, meetings: { ...document.meetings, ...change } });

/** The order of the ways into the meetings of one service (PANT-4311); `default` goes by `meetings.order` again. */
const wayOrder = (service: MeetingService): Settable<readonly WayKind[] | undefined> => ({
  allowed: `${WAY_ORDER_RULE}, separated by commas; or default`,
  parse: (value) => {
    if (value.trim() === 'default') return undefined;
    const kinds = listed(value).map(oneOf(WAY_KINDS));
    const known = kinds.filter((kind) => kind !== INVALID);
    return known.length === kinds.length && isWayOrder(known) ? known : INVALID;
  },
  read: (document) => meetingsOf(document).orders[service],
  write: (document, value) => {
    const { orders, ...rest } = document.meetings ?? {};
    const { [service]: _before, ...others } = orders ?? {};
    const next = value === undefined ? others : { ...others, [service]: [...value] };
    return { ...document, meetings: Object.keys(next).length === 0 ? rest : { ...rest, orders: next } };
  },
});

/** A meeting key that holds one address, or none. Its change is audited by the key alone. */
const meetingAddress = (key: 'invite_address' | 'operator_address'): Settable<string | null> => ({
  allowed: 'an email address, or none',
  parse: (value) => (value === 'none' ? null : address(value)),
  read: (document) => meetingsOf(document)[key] ?? null,
  write: (document, value) => {
    const { [key]: _before, ...rest } = document.meetings ?? {};
    return { ...document, meetings: value === null ? rest : { ...rest, [key]: value } };
  },
});

/** Calling a meeting's phone number (PANT-4256): whether it may at all, and whether for notes alone. */
const dialInFlag = (key: 'allowed' | 'notes'): Settable<boolean | undefined> => ({
  allowed: 'true or false',
  parse: bool,
  read: (document) => meetingsOf(document).dial_in[key],
  write: (document, value) => withMeetings(document, { dial_in: { ...document.meetings?.dial_in, [key]: value } }),
});

/** A meeting key that holds one of a closed set of words, or a flag. */
const meetingWord = <
  K extends
    | 'auto_join'
    | 'select'
    | 'hearing'
    | 'listen'
    | 'stance'
    | 'record_audio'
    | 'ai_clients_may_join'
    | 'say_title'
    | 'when_not_ready'
    | 'few_entries_ok'
    | 'answer_to_name'
    | 'with_operator'
    | 'greet_arrivals'
    | 'wait_for_people'
    | 'room_picture',
>(
  key: K,
  allowed: string,
  parse: (value: string) => MeetingSettings[K] | typeof INVALID,
): Settable<MeetingSettings[K]> => ({
  allowed,
  parse,
  read: (document) => meetingsOf(document)[key],
  write: (document, value) => withMeetings(document, { [key]: value }),
});

/** A meeting key that holds one line of text, or default/none to clear it. */
const meetingText = (key: 'opening_line' | 'display_name', max: number): Settable<string | null> => ({
  allowed: `1 to ${max} characters on one line, or default`,
  parse: (value) => {
    const trimmed = value.trim();
    if (trimmed === 'default' || trimmed === 'none') return null;
    return trimmed.length >= 1 && trimmed.length <= max && SEGMENT.test(trimmed) ? trimmed : INVALID;
  },
  read: (document) => meetingsOf(document)[key] ?? null,
  write: (document, value) => {
    const { [key]: _before, ...rest } = document.meetings ?? {};
    return { ...document, meetings: value === null ? rest : { ...rest, [key]: value } };
  },
});

/** Networking mode's intro (PANT-2766): one part of it changed, the rest kept. */
const withNetworking = (
  document: SettingsDocument,
  change: Partial<MeetingSettings['networking']>,
): SettingsDocument => {
  const { networking, ...rest } = document.meetings ?? {};
  const next = { ...networking, ...change };
  if (change.intro_text === undefined && 'intro_text' in change) delete next.intro_text;
  return { ...document, meetings: { ...rest, networking: { ...next, intro_links: [...(next.intro_links ?? [])] } } };
};

/** Cover for me (s19): one part of the role's cover changed, the rest kept; undefined drops it. */
const withCover = (document: SettingsDocument, change: Partial<MeetingSettings['cover']>): SettingsDocument => {
  const { cover, ...rest } = document.meetings ?? {};
  const next: Record<string, unknown> = { ...cover, ...change };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  return { ...document, meetings: { ...rest, cover: next as NonNullable<SettingsDocument['meetings']>['cover'] } };
};

/** The internal assistant sitting in (s18-sit-in): one part changed, the rest kept; undefined drops it. */
const withCompanion = (document: SettingsDocument, change: Partial<MeetingSettings['companion']>): SettingsDocument => {
  const { companion, ...rest } = document.meetings ?? {};
  const next: Record<string, unknown> = { ...companion, ...change };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  return {
    ...document,
    meetings: { ...rest, companion: next as NonNullable<SettingsDocument['meetings']>['companion'] },
  };
};

/** What is stored for a first line: the line, or for the default nothing, except on a team role, which offers help. */
const greetingFor = (document: SettingsDocument, line: string | null): { greeting?: string } => {
  if (line !== null) return { greeting: line };
  const { receptionistName } = screeningOf(document);
  return personaOf(document).audience === 'inside' && typeof receptionistName === 'string'
    ? { greeting: teamGreeting(receptionistName) }
    : {};
};

type StoredScreening = Readonly<Record<string, unknown>>;
/** The key the list of phones is audited and refused by (PANT-3738). */
const FORWARD_TARGETS_SETTING = 'handover.targets';

/** The phones callers are put through to, as stored; a list that does not read is no list. */
function storedTargets(document: SettingsDocument): readonly ForwardTarget[] {
  try {
    return parseScreeningConfig({
      receptionistName: 'stored',
      forwardTargets: (screeningOf(document) as { forwardTargets?: unknown }).forwardTargets ?? [],
    }).forwardTargets;
  } catch {
    return [];
  }
}

const screeningOf = (document: SettingsDocument): StoredScreening =>
  ((document.response_rules as Record<string, unknown>).screening as StoredScreening | undefined) ?? {};

/** The operator's own first words on a call; null for the default line. */
function openingOf(document: SettingsDocument): string | null {
  const { greeting, receptionistName } = screeningOf(document);
  if (typeof greeting !== 'string') return null;
  const name = typeof receptionistName === 'string' ? receptionistName : '';
  const written = writtenGreeting(greeting, name);
  return written === undefined || [defaultGreeting(name), teamGreeting(name)].includes(written) ? null : written;
}

/** The operator's own answer to "are you a person?"; null for the default. */
function personLineOf(document: SettingsDocument): string | null {
  const { personAnswer } = screeningOf(document);
  return typeof personAnswer === 'string' ? personAnswer : null;
}

/** One of the companion's own lines (s18-sit-in): operator text, or default for the built-in one. */
const companionLine = (key: 'announcement' | 'not_person_line'): Settable<string | null> => ({
  allowed: `1 to ${COMPANION_LINE_MAX} characters on one line, or default`,
  parse: (value) => {
    const trimmed = value.trim();
    if (trimmed === 'default' || trimmed === 'none') return null;
    return trimmed.length >= 1 && trimmed.length <= COMPANION_LINE_MAX && SEGMENT.test(trimmed) ? trimmed : INVALID;
  },
  read: (document) => meetingsOf(document).companion[key] ?? null,
  write: (document, value) => withCompanion(document, { [key]: value ?? undefined }),
});

/** One of the companion's choices (s18-sit-in, proposed D118). */
const companionChoice = <K extends 'room_voice' | 'ask_about' | 'sit_in' | 'private_note'>(
  key: K,
  values: readonly MeetingSettings['companion'][K][],
): Settable<MeetingSettings['companion'][K]> => ({
  allowed: values.join(' or '),
  parse: oneOf(values),
  read: (document) => meetingsOf(document).companion[key],
  write: (document, value) => withCompanion(document, { [key]: value }),
});

/** One of the inside step's limits (s18-notice, proposed D121): a whole number in its range. */
const companionNumber = (
  key:
    | 'notes_per_call'
    | 'note_gap_seconds'
    | 'spend_cents'
    | 'room_lines_per_call'
    | 'room_line_gap_minutes'
    | 'room_pause_seconds',
  range: { min: number; max: number },
): Settable<number> => ({
  allowed: `a whole number from ${range.min} to ${range.max}`,
  parse: (value) => {
    const n = /^(?:0|[1-9][0-9]{0,3})$/.test(value) ? Number(value) : -1;
    return n >= range.min && n <= range.max ? n : INVALID;
  },
  read: (document) => meetingsOf(document).companion[key],
  write: (document, value) => withCompanion(document, { [key]: value }),
});

/**
 * The internal role's own value for one of those limits (PANT-3493): a whole number in the same range, or `default`
 * to drop it so the meeting receptionist's value applies again.
 */
const companionRoleNumber = (
  key: 'role_max_notes' | 'role_gap_seconds' | 'role_spend_cents',
  range: { min: number; max: number },
): Settable<number | null> => ({
  allowed: `a whole number from ${range.min} to ${range.max}, or default (the meeting receptionist's value)`,
  parse: (value) => {
    if (value.trim() === 'default') return null;
    const n = /^(?:0|[1-9][0-9]{0,3})$/.test(value) ? Number(value) : -1;
    return n >= range.min && n <= range.max ? n : INVALID;
  },
  read: (document) => meetingsOf(document).companion[key] ?? null,
  write: (document, value) => withCompanion(document, { [key]: value ?? undefined }),
});

const introLinks = (document: SettingsDocument) => meetingsOf(document).networking.intro_links;

/** A meeting key that holds a whole number within its limits. */
const meetingNumber = (key: Exclude<MeetingNumberKey, 'keep_days' | 'guest_wait_minutes'>): Settable<number> => ({
  allowed: meetingNumberAllowed(key),
  parse: (value) => {
    const n = /^(0|[1-9][0-9]{0,3})$/.test(value) ? Number(value) : -1;
    return n >= MEETING_NUMBERS[key].min && n <= MEETING_NUMBERS[key].max ? n : INVALID;
  },
  read: (document) => {
    const meetings = meetingsOf(document);
    return key === 'dial_in.settle_seconds' ? meetings.dial_in.settle_seconds : meetings[key];
  },
  write: (document, value) =>
    key === 'dial_in.settle_seconds'
      ? withMeetings(document, { dial_in: { ...document.meetings?.dial_in, settle_seconds: value } })
      : withMeetings(document, { [key]: value }),
});

/** How long a past meeting is kept: `keep` until the operator sets a period, and a shorter one deletes sooner. */
const meetingKeepDays: Settable<number | null> = {
  allowed: `${meetingNumberAllowed('keep_days')}, or keep`,
  parse: (value) => {
    if (value === 'keep') return null;
    const days = /^[1-9][0-9]{0,3}$/.test(value) ? Number(value) : -1;
    return days >= MEETING_NUMBERS.keep_days.min && days <= MEETING_NUMBERS.keep_days.max ? days : INVALID;
  },
  read: (document) => meetingsOf(document).keep_days,
  write: (document, value) => {
    const { keep_days: _before, ...rest } = document.meetings ?? {};
    return { ...document, meetings: value === null ? rest : { ...rest, keep_days: value } };
  },
  raises: (from, to) => to !== null && (from === null || to < from),
};

/** How long a host waits for the first person (PANT-4933): `booked_end` until the invitation's end, or minutes. */
const meetingGuestWait: Settable<number | null> = {
  allowed: `${meetingNumberAllowed('guest_wait_minutes')}, or booked_end`,
  parse: (value) => {
    if (value === 'booked_end') return null;
    const minutes = /^[1-9][0-9]{0,3}$/.test(value) ? Number(value) : -1;
    const { min, max } = MEETING_NUMBERS.guest_wait_minutes;
    return minutes >= min && minutes <= max ? minutes : INVALID;
  },
  read: (document) => meetingsOf(document).guest_wait_minutes,
  write: (document, value) => {
    const { guest_wait_minutes: _before, ...rest } = document.meetings ?? {};
    return { ...document, meetings: value === null ? rest : { ...rest, guest_wait_minutes: value } };
  },
};

/** An email address as it is stored, or INVALID. */
const address = (value: string): string | typeof INVALID => {
  const lower = value.trim().toLowerCase();
  return lower.length <= 254 && MEETING_ADDRESS.test(lower) ? lower : INVALID;
};

/** The items of a comma-separated list. */
const listed = (value: string): string[] => value.split(',').map((item) => item.trim());

/** How the dial-in countries read: an empty list is the receptionist's own country, never any country. */
const countriesText = (document: SettingsDocument): string =>
  meetingsOf(document).dial_in.allowed_countries.join(',') || 'own';

/** A segment is one line of text: no line breaks or other control characters, not blank. */
const SEGMENT = /^[^\p{Cc}]+$/u;

/** The document with `patch` over its `persona` block; a field set to undefined is dropped. */
function withPersona(document: SettingsDocument, patch: Partial<PersonaBlock>): SettingsDocument {
  const next: Record<string, unknown> = { ...document.persona, ...patch };
  for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
  return { ...document, persona: next as PersonaBlock };
}

/** A one-line persona text: empty or `none` clears it. */
const personaText = (field: 'department' | 'purpose' | 'playbook', max: number): Settable<string> => ({
  allowed: `1 to ${max} characters on one line, or none to clear`,
  parse: (value) => {
    const trimmed = value.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'none') return '';
    return trimmed.length > max || /[\p{Cc}]/u.test(trimmed) ? INVALID : trimmed;
  },
  read: (document) => personaOf(document)[field] ?? '',
  write: (document, value) => withPersona(document, { [field]: value === '' ? undefined : value }),
});

/** One direction of the referral terms (PANT-3315): a range in whole percent; empty or `none` clears it. */
const referralTerm = (direction: ReferralDirection): Settable<ReferralRange | null> => ({
  allowed: `whole percent of the referred work from 0 to ${PERSONA_CAPS.referralPercent}, one figure or a range (10 or 10-15), or none to clear`,
  parse: (value) => {
    const trimmed = value.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'none') return null;
    return parseReferralRange(trimmed) ?? INVALID;
  },
  read: (document) => personaOf(document).referral[direction] ?? null,
  write: (document, value) => {
    const next: Partial<Record<ReferralDirection, ReferralRange>> = { ...personaOf(document).referral };
    if (value === null) delete next[direction];
    else next[direction] = { ...value };
    return withPersona(document, { referral: Object.keys(next).length === 0 ? undefined : next });
  },
});

/** One context-ask line (PANT-2946, G29): empty or `none` clears it. */
const contextAskLine = (key: ContextAskKey): Settable<string> => ({
  allowed: `one line of at most ${CONTEXT_ASK_LINE_MAX} characters, or none to clear`,
  parse: (value) => parseContextAskLine(value) ?? INVALID,
  read: (document) => contextAsksOf(document)[key] ?? '',
  write: (document, value) => {
    const next: Record<string, unknown> = { ...document.context_asks, [key]: value === '' ? undefined : value };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    return { ...document, context_asks: next };
  },
});

/** The context-ask lines as settings show lists them (PANT-2946). */
function contextAskRows(document: SettingsDocument): SettingsView['settings'] {
  const asks = contextAsksOf(document);
  return CONTEXT_ASK_KEYS.map((key) => ({ setting: `context_asks.${key}`, value: asks[key] ?? 'none' }));
}

/** The persona block as settings show lists it (PANT-3003). */
/** The granted levels an outside persona may not read (PANT-3315): every level a guest may not hear. */
function internalGrants(document: SettingsDocument, levels: readonly KnowledgeLevel[]): string[] {
  return (document.knowledge?.levels ?? []).filter((id) => {
    const level = levels.find((l) => l.id === id);
    return level !== undefined && !isOutsideLevel(level);
  });
}

function personaRows(document: SettingsDocument): SettingsView['settings'] {
  const p = personaOf(document);
  return [
    {
      setting: 'persona.offers',
      value:
        p.offers.length === 0
          ? 'default (built from what is on)'
          : p.offers.map((o) => taggedText(o.kind, o.text)).join('; '),
    },
    { setting: 'persona.fillers', value: p.fillers },
    {
      setting: 'persona.examples',
      value: p.examples.length === 0 ? 'none' : p.examples.map((e) => taggedText(e.level, e.text)).join('; '),
    },
    { setting: 'persona.department', value: p.department ?? 'none' },
    { setting: 'persona.purpose', value: p.purpose ?? 'none' },
    ...REFERRAL_DIRECTIONS.map((direction) => {
      const range = p.referral[direction];
      return {
        setting: `persona.referral.${direction}`,
        value: range === undefined ? 'none' : referralRangeText(range),
      };
    }),
    { setting: 'persona.playbook', value: p.playbook ?? 'none' },
    { setting: 'persona.audience', value: p.audience ?? 'none' },
  ];
}

/** `human_review.<kind>` (PANT-3807): on or off; off is the default and widens what goes out unasked. */
function humanReviewSettable(kind: HumanReviewKind): Record<string, Settable<boolean>> {
  return {
    [`human_review.${kind}`]: {
      allowed: 'on or off (or true or false)',
      parse: (value) => {
        const v = value.trim().toLowerCase();
        if (v === 'on' || v === 'true') return true;
        if (v === 'off' || v === 'false') return false;
        return INVALID;
      },
      read: (document) => document.human_review?.[kind] ?? false,
      write: (document, value) => ({ ...document, human_review: { ...document.human_review, [kind]: value } }),
      raises: (from, to) => from && !to,
    },
  };
}

// biome-ignore lint/suspicious/noExplicitAny: each entry is checked against its own value type where it is defined.
const SETTABLE: Readonly<Record<string, Settable<any>>> = Object.freeze({
  type: {
    allowed: TYPE_IDS.join(', '),
    parse: oneOf(TYPE_IDS),
    read: (document) => document.type,
    write: (document, value) => ({ ...document, type: value }),
  } satisfies Settable<TypeId>,
  level: {
    allowed: LEVELS.join(' or '),
    parse: oneOf(LEVELS),
    read: (document) => document.level,
    write: (document, value) => ({ ...document, level: value }),
    raises: (from, to) => from === 'basic' && to === 'responding',
  } satisfies Settable<(typeof LEVELS)[number]>,
  'response_rules.may_respond': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => document.response_rules.may_respond,
    write: (document, value) => ({ ...document, response_rules: { ...document.response_rules, may_respond: value } }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  'recording.audio_default': {
    allowed: 'true, false or unset (not chosen)',
    parse: (value) => (value === 'unset' ? null : bool(value)),
    read: (document) => document.recording.audio_default,
    write: (document, value) => ({ ...document, recording: { ...document.recording, audio_default: value } }),
  } satisfies Settable<boolean | null>,
  'recording.per_call_override': recordingFlag('per_call_override'),
  'recording.announce': recordingFlag('announce'),
  // How callers are told that the call is recorded (PANT-4294). Audited by its kind, never the sentence.
  'recording.wording': {
    allowed: `short, long, or your own sentence: at least three words, at most ${OWN_WORDING_MAX} characters on one line, never one that says the call is not recorded`,
    parse: (value) => parseWording(value) ?? INVALID,
    read: (document) => document.recording.wording ?? LONG_WORDING,
    write: (document, value) => ({ ...document, recording: { ...document.recording, wording: value } }),
    audited: { key: 'recording.wording', value: (document) => wordingKind(document.recording.wording) },
  } satisfies Settable<string>,
  'retention.transcripts_days': retentionDays('transcripts_days'),
  'retention.contacts_days': retentionDays('contacts_days'),
  'retention.recordings_days': retentionDays('recordings_days'),
  'retention.card_follows_transcripts': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => document.retention?.card_follows_transcripts ?? false,
    write: (document, value) => ({
      ...document,
      retention: { ...retentionOf(document), card_follows_transcripts: value },
    }),
    // It deletes what is remembered sooner.
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  'safety.rules_version': safetyChange('rules_version', {
    allowed: `${SHIPPED_RULES_VERSIONS.join(' or ')} (the rules versions this build ships)`,
    parse: (value, { safety }) => {
      const version = /^[1-9][0-9]{0,5}$/.test(value) ? Number(value) : Number.NaN;
      return SHIPPED_RULES_VERSIONS.includes(version) ? { ...safety, rules_version: version } : INVALID;
    },
  }),
  'safety.operator_segments.add': safetyChange('operator_segments', {
    allowed: ({ safety }) =>
      safety.operator_segments.length >= SEGMENTS_MAX
        ? `added to fewer than ${SEGMENTS_MAX} operator segments; remove one first`
        : 'a line of text',
    parse: (value, { safety }) => {
      const segment = value.trim();
      if (segment === '' || segment.length > SEGMENT_MAX_CHARS || !SEGMENT.test(segment)) return INVALID;
      if (safety.operator_segments.length >= SEGMENTS_MAX) return INVALID;
      return { ...safety, operator_segments: [...safety.operator_segments, segment] };
    },
  }),
  'safety.operator_segments.remove': safetyChange('operator_segments', {
    allowed: ({ safety }) =>
      safety.operator_segments.length === 0
        ? 'the number of an operator segment; there are none'
        : `the number of an operator segment, 1 to ${safety.operator_segments.length}`,
    parse: (value, { safety }) => {
      const at = /^[1-9][0-9]{0,2}$/.test(value) ? Number(value) : 0;
      if (at < 1 || at > safety.operator_segments.length) return INVALID;
      return { ...safety, operator_segments: safety.operator_segments.filter((_, i) => i !== at - 1) };
    },
  }),
  // Protected (settings/protected.ts): caller text then leaves the machine for a chat provider.
  'notices.include_summary': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => document.notices?.include_summary ?? false,
    write: (document, value) => ({ ...document, notices: { ...document.notices, include_summary: value } }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  'notices.include_brief': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => document.notices?.include_brief ?? false,
    write: (document, value) => ({ ...document, notices: { ...document.notices, include_brief: value } }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  // Turning it on lets a finished call or meeting send its contact to the contact book with no hold
  // (PANT-2881, D81): it needs a person at the terminal, like `response_rules.may_respond`.
  'contacts_sink.auto_send': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => document.contacts_sink?.auto_send ?? false,
    write: (document, value) => ({ ...document, contacts_sink: { auto_send: value } }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  'replies.hold': {
    allowed: 'on or off (or true or false)',
    parse: (value) => {
      const v = value.trim().toLowerCase();
      if (v === 'on' || v === 'true') return true;
      if (v === 'off' || v === 'false') return false;
      return INVALID;
    },
    read: (document) => document.replies?.hold ?? false,
    write: (document, value) => ({ ...document, replies: { ...document.replies, hold: value } }),
    raises: (from, to) => from && !to,
  } satisfies Settable<boolean>,
  // PANT-3807: with one on, that kind of message waits for an approval of its exact text in Human Review.
  // Turning one off is protected like `replies.hold` (isHumanReviewOff).
  ...humanReviewSettable('reply'),
  ...humanReviewSettable('new_message'),
  'replies.expire_days': {
    allowed: `a whole number from ${REPLIES_EXPIRE_DAYS.min} to ${REPLIES_EXPIRE_DAYS.max}`,
    parse: (value) => {
      if (!/^[1-9][0-9]{0,2}$/.test(value)) return INVALID;
      const n = Number(value);
      return n >= REPLIES_EXPIRE_DAYS.min && n <= REPLIES_EXPIRE_DAYS.max ? n : INVALID;
    },
    read: repliesExpireDaysOf,
    write: (document, value) => ({ ...document, replies: { ...document.replies, expire_days: value } }),
  } satisfies Settable<number>,
  // Protected: with it on, a person can link their own chat account to their own phone.
  'identity.self_pairing': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => document.identity?.self_pairing ?? false,
    write: (document, value) => ({ ...document, identity: { self_pairing: value } }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  // Push notifications to the operator's browsers (s12-push), one switch per kind; the body never holds caller text.
  ...Object.fromEntries(
    PUSH_KINDS.map((kind) => [
      `push.${kind}`,
      {
        allowed: 'true or false',
        parse: bool,
        read: (document: SettingsDocument) => pushKindOn(document, kind),
        write: (document: SettingsDocument, value: boolean) => ({
          ...document,
          push: { ...document.push, [kind]: value },
        }),
      } satisfies Settable<boolean>,
    ]),
  ),
  // Where a caller is put through (PANT-3653): the phone, a browser that takes notifications, or both in turn.
  'handover.ring': {
    allowed: HANDOVER_RINGS.join(', '),
    parse: oneOf(HANDOVER_RINGS),
    read: handoverRingOf,
    write: (document, value) => ({ ...document, handover: { ...document.handover, ring: value } }),
  } satisfies Settable<HandoverRing>,
  'handover.wait_seconds': {
    allowed: `a whole number from ${HANDOVER_WAIT_SECONDS.min} to ${HANDOVER_WAIT_SECONDS.max}`,
    parse: (value) => {
      if (!/^[1-9][0-9]{0,2}$/.test(value)) return INVALID;
      const n = Number(value);
      return n >= HANDOVER_WAIT_SECONDS.min && n <= HANDOVER_WAIT_SECONDS.max ? n : INVALID;
    },
    read: handoverWaitSecondsOf,
    write: (document, value) => ({ ...document, handover: { ...document.handover, wait_seconds: value } }),
  } satisfies Settable<number>,
  // Who reaches the operator, how long the phone rings and who is rung next (PANT-3738, D152).
  'handover.through': {
    allowed: THROUGH_CHOICES.join(', '),
    parse: oneOf(THROUGH_CHOICES),
    read: (document) => putThroughOf(document).through,
    write: (document, value) => ({ ...document, handover: { ...document.handover, through: value } }),
  } satisfies Settable<ThroughChoice>,
  'handover.ring_seconds': {
    allowed: `a whole number from ${RING_SECONDS.min} to ${RING_SECONDS.max}`,
    parse: (value) => {
      const n = /^[1-9][0-9]$/.test(value) ? Number(value) : 0;
      return n >= RING_SECONDS.min && n <= RING_SECONDS.max ? n : INVALID;
    },
    read: (document) => putThroughOf(document).ring_seconds,
    write: (document, value) => ({ ...document, handover: { ...document.handover, ring_seconds: value } }),
  } satisfies Settable<number>,
  'handover.unanswered': {
    allowed: UNANSWERED_CHOICES.join(', '),
    parse: oneOf(UNANSWERED_CHOICES),
    read: (document) => putThroughOf(document).unanswered,
    write: (document, value) => ({ ...document, handover: { ...document.handover, unanswered: value } }),
  } satisfies Settable<UnansweredChoice>,
  // An explicit grant replaces owner-only access.
  'knowledge.levels': {
    allowed: 'comma-separated knowledge level ids or none',
    parse: (value) => {
      const result = grants.safeParse(value === 'none' ? [] : value.split(',').map((id) => id.trim()));
      return result.success ? result.data : INVALID;
    },
    read: (document) => document.knowledge?.levels,
    write: (document, levels) => ({ ...document, knowledge: { ...document.knowledge, levels: levels ?? [] } }),
  } satisfies Settable<string[] | undefined>,
  'knowledge.elevation.passphrase': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => elevationOf(document).passphrase,
    write: (document, value) => ({
      ...document,
      knowledge: {
        ...document.knowledge,
        elevation: { ...elevationOf(document), passphrase: value },
      },
    }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  'knowledge.elevation.internal_call': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => elevationOf(document).internal_call,
    write: (document, value) => ({
      ...document,
      knowledge: {
        ...document.knowledge,
        elevation: { ...elevationOf(document), internal_call: value },
      },
    }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  // Protected: whoever calls from a shared number would then hear what the last caller wanted.
  'memory.mention_first': {
    allowed: 'true or false',
    parse: bool,
    read: mentionFirstOf,
    write: (document, value) => ({ ...document, memory: { ...document.memory, mention_first: value } }),
    raises: (from, to) => !from && to,
  } satisfies Settable<boolean>,
  'memory.recall_max_chars': recallNumber('recall_max_chars'),
  'memory.last_call_max_chars': recallNumber('last_call_max_chars'),
  'memory.recall_wait_ms': recallNumber('recall_wait_ms'),
  // Protected: the conversation then also goes to a second model, at its own cost (PANT-2904, D41).
  // The quick model that talks (PANT-3629), of the company already chosen; another company is `settings.adapter`.
  'talk.model': {
    allowed: `a model name of the receptionist's llm provider (at most ${BRAIN_MODEL_MAX} characters)`,
    parse: (value) => (value.length <= BRAIN_MODEL_MAX && BRAIN_MODEL_PATTERN.test(value) ? value : INVALID),
    read: talkModelOf,
    // Without a provider there is nothing to name a model of, so nothing changes.
    write: (document, value) => {
      const llm = document.adapters.llm;
      if (llm === undefined || llm === null) return document;
      return {
        ...document,
        adapters: { ...document.adapters, llm: { ...llm, settings: { ...llm.settings, model: value } } },
      };
    },
    raises: (from, to) => to !== from,
  } satisfies Settable<string>,
  'brain.mode': {
    allowed: `${BRAIN_MODES.join(', ')} or default`,
    parse: oneOf([...BRAIN_MODES, 'default'] as const),
    read: (document) => brainOf(document).mode ?? 'default',
    write: (document, value) => {
      const { mode: _mode, ...rest } = document.brain ?? {};
      return { ...document, brain: value === 'default' ? rest : { ...rest, mode: value } };
    },
    raises: (from, to) => to !== 'quick' && to !== from,
  } satisfies Settable<BrainMode | 'default'>,
  // `off` is the older way to say `brain.mode quick`; a name also turns the thinking on.
  'brain.model': {
    allowed: `default, off, a model name of the receptionist's llm provider, or llm.<adapter>/<model> (at most ${BRAIN_MODEL_MAX} characters)`,
    parse: (value) => {
      if (value === 'off' || value === 'default') return value;
      return value.length <= BRAIN_MODEL_MAX && BRAIN_MODEL_PATTERN.test(value) ? value : INVALID;
    },
    read: (document) => {
      const { mode, model } = brainOf(document);
      return mode === 'quick' ? 'off' : (model ?? 'default');
    },
    write: (document, value) => {
      const { mode: _mode, model: _model, ...rest } = document.brain ?? {};
      if (value === 'off') return { ...document, brain: { ...rest, mode: 'quick' } };
      if (value === 'default') return { ...document, brain: rest };
      return { ...document, brain: { ...rest, mode: 'layered', model: value } };
    },
    raises: (from, to) => to !== 'off' && to !== from,
  } satisfies Settable<string>,
  'brain.timeout_ms': brainNumber('timeout_ms'),
  'brain.max_thoughts': brainNumber('max_thoughts'),
  // The research brief in calls it hosts (PANT-3342). Protected: raising one widens what a guest hears (D41).
  'research.in_calls': {
    allowed: RESEARCH_IN_CALLS.join(', '),
    parse: oneOf(RESEARCH_IN_CALLS),
    read: (document) => researchOf(document).in_calls,
    write: (document, value) => ({ ...document, research: { ...document.research, in_calls: value } }),
    raises: researchRaises.in_calls,
  } satisfies Settable<ResearchInCalls>,
  'research.depth': {
    allowed: RESEARCH_DEPTHS.join(', '),
    parse: oneOf(RESEARCH_DEPTHS),
    read: (document) => researchOf(document).depth,
    write: (document, value) => ({ ...document, research: { ...document.research, depth: value } }),
    raises: researchRaises.depth,
  } satisfies Settable<ResearchDepth>,
  'research.drive': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => researchOf(document).drive,
    write: (document, value) => ({ ...document, research: { ...document.research, drive: value } }),
    raises: researchRaises.drive,
  } satisfies Settable<boolean>,
  // The call screen's spend per call (s24-points). Protected: it is what a call may cost (D41).
  'screen.spend_cents': {
    allowed: `a whole number from ${SCREEN_SPEND_CENTS.min} to ${SCREEN_SPEND_CENTS.max}`,
    parse: (value) => {
      const n = /^(?:0|[1-9][0-9]{0,3})$/.test(value) ? Number(value) : -1;
      return n >= SCREEN_SPEND_CENTS.min && n <= SCREEN_SPEND_CENTS.max ? n : INVALID;
    },
    read: (document) => screenOf(document).spend_cents,
    write: (document, value) => ({ ...document, screen: { ...document.screen, spend_cents: value } }),
  } satisfies Settable<number>,
  // Whether the screen's ask step still answers from the lines heard before a stop (s24-ask-cardea). Off: a stop
  // ends the ask step too.
  'screen.ask_after_stop': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => screenOf(document).ask_after_stop,
    write: (document, value) => ({ ...document, screen: { ...document.screen, ask_after_stop: value } }),
  } satisfies Settable<boolean>,
  // Every company host heard looked up without a press (s24-research). Protected: hosts leave the install (D41).
  'screen.lookup.auto': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => screenOf(document).lookup_auto,
    write: (document, value) => ({
      ...document,
      screen: { ...document.screen, lookup: { ...document.screen?.lookup, auto: value } },
    }),
  } satisfies Settable<boolean>,
  // Protected: a finished call then goes to another model, at its own cost (PANT-3286, D41).
  // The improvement loop (PANT-3316, D106): which kinds apply by themselves, the bar and the money limit of a run.
  ...Object.fromEntries(AUTO_KINDS.map((kind) => [`improve.auto.${kind}`, improveAuto(kind)])),
  'improve.bar': {
    allowed: 'a whole number from 1 to 100',
    parse: (value) => {
      const n = /^[1-9][0-9]{0,2}$/.test(value) ? Number(value) : -1;
      return n >= 1 && n <= 100 ? n : INVALID;
    },
    read: (document) => improveOf(document).bar,
    write: (document, value) => withImprove(document, { bar: value }),
  } satisfies Settable<number>,
  'improve.budget_cents': {
    allowed: `a whole number of cents from 0 to ${IMPROVE_BUDGET_MAX_CENTS}`,
    parse: (value) => {
      const n = /^(0|[1-9][0-9]{0,4})$/.test(value) ? Number(value) : -1;
      return n >= 0 && n <= IMPROVE_BUDGET_MAX_CENTS ? n : INVALID;
    },
    read: (document) => improveOf(document).budget_cents,
    write: (document, value) => withImprove(document, { budget_cents: value }),
  } satisfies Settable<number>,
  'judge.model': {
    allowed: `off, a model name of the receptionist's llm provider, or llm.<adapter>/<model> (at most ${BRAIN_MODEL_MAX} characters)`,
    parse: (value) => {
      if (value === 'off') return undefined;
      return value.length <= BRAIN_MODEL_MAX && BRAIN_MODEL_PATTERN.test(value) ? value : INVALID;
    },
    read: judgeModelOf,
    write: (document, value) => ({ ...document, judge: value === undefined ? {} : { model: value } }),
    raises: (from, to) => to !== undefined && to !== from,
  } satisfies Settable<string | undefined>,
  'text.idle_minutes': textLimit('idle_minutes'),
  'text.messages_per_minute': textLimit('messages_per_minute'),
  'text.sessions_per_contact_day': textLimit('sessions_per_contact_day'),
  'text.sessions_per_day': textLimit('sessions_per_day'),
  // The first words on a call (PANT-3609, D136): kept with the screening rules, where the phone reads them.
  'calls.opening_line': {
    allowed: `1 to ${SCREENING_CAPS.greeting} characters on one line, with {name} and {answers_for} filled in, or default`,
    parse: (value) => {
      const trimmed = value.trim();
      if (trimmed === '' || trimmed === 'default' || trimmed === 'none') return null;
      return trimmed.length <= SCREENING_CAPS.greeting && SEGMENT.test(trimmed) ? trimmed : INVALID;
    },
    read: openingOf,
    write: (document, value) => {
      const { greeting: _before, ...screening } = screeningOf(document);
      return {
        ...document,
        response_rules: {
          ...document.response_rules,
          screening: { ...screening, ...greetingFor(document, value) },
        },
      } as SettingsDocument;
    },
  } satisfies Settable<string | null>,
  // What it answers to a sincere "are you a person?" (PANT-3621), on calls and in meetings alike.
  'calls.person_answer': {
    allowed: `1 to ${SCREENING_CAPS.personAnswer} characters on one line that say it is not a person, with {name} and {answers_for} filled in, or default`,
    parse: (value) => {
      const trimmed = value.trim();
      if (trimmed === '' || trimmed === 'default' || trimmed === 'none' || trimmed === DEFAULT_PERSON_ANSWER)
        return null;
      return trimmed.length <= SCREENING_CAPS.personAnswer && SEGMENT.test(trimmed) && tellsTheTruth(trimmed)
        ? trimmed
        : INVALID;
    },
    read: personLineOf,
    write: (document, value) => {
      const { personAnswer: _before, ...screening } = screeningOf(document);
      return {
        ...document,
        response_rules: {
          ...document.response_rules,
          screening: { ...screening, ...(value === null ? {} : { personAnswer: value }) },
        },
      } as SettingsDocument;
    },
  } satisfies Settable<string | null>,
  'meetings.auto_join': meetingWord('auto_join', AUTO_JOIN.join(', '), oneOf(AUTO_JOIN)),
  'meetings.trusted_organisers.add': {
    allowed: (document) =>
      meetingsOf(document).trusted_organisers.length >= TRUSTED_ORGANISERS_MAX
        ? `added to fewer than ${TRUSTED_ORGANISERS_MAX} trusted organisers; remove one first`
        : 'an email address',
    parse: (value, document) => {
      const trusted = meetingsOf(document).trusted_organisers;
      const added = address(value);
      if (added === INVALID) return INVALID;
      if (trusted.includes(added)) return trusted;
      return trusted.length >= TRUSTED_ORGANISERS_MAX ? INVALID : [...trusted, added];
    },
    read: (document) => meetingsOf(document).trusted_organisers,
    write: (document, value) => withMeetings(document, { trusted_organisers: [...value] }),
  } satisfies Settable<readonly string[]>,
  'meetings.trusted_organisers.remove': {
    allowed: (document) =>
      meetingsOf(document).trusted_organisers.length === 0
        ? 'the address of a trusted organiser; there are none'
        : 'the address of a trusted organiser; run cardea settings show',
    parse: (value, document) => {
      const trusted = meetingsOf(document).trusted_organisers;
      const removed = address(value);
      return removed !== INVALID && trusted.includes(removed) ? trusted.filter((one) => one !== removed) : INVALID;
    },
    read: (document) => meetingsOf(document).trusted_organisers,
    write: (document, value) => withMeetings(document, { trusted_organisers: [...value] }),
  } satisfies Settable<readonly string[]>,
  'meetings.select': meetingWord('select', MEETING_SELECT.join(' or '), oneOf(MEETING_SELECT)),
  'meetings.invite_address': meetingAddress('invite_address'),
  'meetings.operator_address': meetingAddress('operator_address'),
  'meetings.order': {
    allowed: `one or more of ${JOIN_KINDS.join(', ')}, each at most once, separated by commas`,
    parse: (value) => {
      const kinds = listed(value).map(oneOf(JOIN_KINDS));
      const known = kinds.filter((kind) => kind !== INVALID);
      return known.length === kinds.length && new Set(known).size === known.length ? known : INVALID;
    },
    read: (document) => meetingsOf(document).order,
    write: (document, value) => withMeetings(document, { order: [...value] }),
  } satisfies Settable<MeetingSettings['order']>,
  'meetings.orders.google_meet': wayOrder('google_meet'),
  'meetings.orders.zoom': wayOrder('zoom'),
  'meetings.orders.teams': wayOrder('teams'),
  'meetings.orders.webex': wayOrder('webex'),
  'meetings.notes_services': {
    allowed: `one or more of ${MEETING_SERVICES.join(', ')}, separated by commas; none; or default`,
    parse: (value) => {
      if (value.trim() === 'default') return undefined;
      if (value.trim() === 'none') return [];
      const services = listed(value).map(oneOf(MEETING_SERVICES));
      const known = services.filter((service) => service !== INVALID);
      return known.length === services.length && known.length > 0 && new Set(known).size === known.length
        ? known
        : INVALID;
    },
    read: (document) => meetingsOf(document).notes_services,
    write: (document, value) => {
      const { notes_services: _before, ...rest } = document.meetings ?? {};
      return { ...document, meetings: value === undefined ? rest : { ...rest, notes_services: [...value] } };
    },
    audited: {
      key: 'meetings.notes_services',
      value: (document) => {
        const services = meetingsOf(document).notes_services;
        return services === undefined ? 'not_chosen' : services.join(',') || 'none';
      },
    },
  } satisfies Settable<MeetingSettings['notes_services']>,
  'meetings.record_audio': meetingWord('record_audio', 'true or false', bool),
  'meetings.hearing': meetingWord('hearing', MEETING_STT.join(' or '), oneOf(MEETING_STT)),
  'meetings.listen': meetingWord('listen', MEETING_LISTEN.join(' or '), oneOf(MEETING_LISTEN)),
  'meetings.tools': {
    allowed: 'comma-separated [host/|meeting/|screen/|@id/]tool=on|off, or default',
    parse: (value) => (validRules(value) ? value : INVALID),
    read: (document) => document.meetings?.tools ?? 'default',
    write: (document, value) => withMeetings(document, { tools: value }),
  } satisfies Settable<string>,
  'meetings.stance': meetingWord('stance', MEETING_STANCE.join(', '), oneOf(MEETING_STANCE)),
  'meetings.answer_to_name': meetingWord('answer_to_name', 'true or false', bool),
  'meetings.with_operator': meetingWord(
    'with_operator',
    MEETING_WITH_OPERATOR.join(', '),
    oneOf(MEETING_WITH_OPERATOR),
  ),
  'meetings.opening_line': meetingText('opening_line', MEETING_OPENING_LINE_MAX),
  'meetings.display_name': meetingText('display_name', MEETING_DISPLAY_NAME_MAX),
  'meetings.ai_clients_may_join': meetingWord('ai_clients_may_join', 'true or false', bool),
  // The opening names this meeting's own invitation title (PANT-3003): who hears it is the meeting.
  'meetings.say_title': meetingWord('say_title', 'true or false', bool),
  // The readiness check before a meeting (PANT-3284).
  'meetings.when_not_ready': meetingWord('when_not_ready', WHEN_NOT_READY.join(' or '), oneOf(WHEN_NOT_READY)),
  'meetings.few_entries_ok': meetingWord('few_entries_ok', 'true or false', bool),
  'meetings.greet_arrivals': meetingWord('greet_arrivals', 'true or false', bool),
  'meetings.wait_for_people': meetingWord('wait_for_people', 'true or false', bool),
  // A picture of the meeting room in the live view (PANT-3375): who sees it is the operator.
  'meetings.room_picture': meetingWord('room_picture', ROOM_PICTURE.join(' or '), oneOf(ROOM_PICTURE)),
  // Networking mode's intro (PANT-2766): operator text posted to a meeting chat, and whether it waits for the operator.
  'meetings.networking.intro_text': {
    allowed: `1 to ${INTRO_TEXT_MAX} characters on one line, or none`,
    parse: (value) => {
      const trimmed = value.trim();
      if (trimmed === 'none') return null;
      return trimmed.length >= 1 && trimmed.length <= INTRO_TEXT_MAX && SEGMENT.test(trimmed) ? trimmed : INVALID;
    },
    read: (document) => meetingsOf(document).networking.intro_text ?? null,
    write: (document, value) => withNetworking(document, { intro_text: value ?? undefined }),
  } satisfies Settable<string | null>,
  'meetings.networking.intro_links.add': {
    allowed: (document) =>
      introLinks(document).length >= INTRO_LINKS_MAX
        ? `added to fewer than ${INTRO_LINKS_MAX} intro links; remove one first`
        : 'an https link',
    parse: (value, document) => {
      const links = introLinks(document);
      const link = value.trim();
      if (!isIntroLink(link)) return INVALID;
      if (links.includes(link)) return links;
      return links.length >= INTRO_LINKS_MAX ? INVALID : [...links, link];
    },
    read: introLinks,
    write: (document, value) => withNetworking(document, { intro_links: [...value] }),
  } satisfies Settable<readonly string[]>,
  'meetings.networking.intro_links.remove': {
    allowed: (document) =>
      introLinks(document).length === 0
        ? 'one of the intro links; there are none'
        : 'one of the intro links; run cardea settings show',
    parse: (value, document) => {
      const links = introLinks(document);
      const link = value.trim();
      return links.includes(link) ? links.filter((one) => one !== link) : INVALID;
    },
    read: introLinks,
    write: (document, value) => withNetworking(document, { intro_links: [...value] }),
  } satisfies Settable<readonly string[]>,
  'meetings.networking.intro_post': {
    allowed: INTRO_POST.join(' or '),
    parse: oneOf(INTRO_POST),
    read: (document) => meetingsOf(document).networking.intro_post,
    write: (document, value) => withNetworking(document, { intro_post: value }),
  } satisfies Settable<MeetingSettings['networking']['intro_post']>,
  'meetings.networking.chat_invites': {
    allowed: 'true or false',
    parse: (value) => (value === 'true' ? true : value === 'false' ? false : INVALID),
    read: (document) => meetingsOf(document).networking.chat_invites,
    write: (document, value) => withNetworking(document, { chat_invites: value }),
  } satisfies Settable<boolean>,
  // Cover for me (s19): turning cover on is protected (D41, protected.ts); notes, N and the names are not.
  'meetings.cover.mode': {
    allowed: COVER_MODES.join(' or '),
    parse: oneOf(COVER_MODES),
    read: (document) => meetingsOf(document).cover.mode,
    write: (document, value) => withCover(document, { mode: value }),
  } satisfies Settable<MeetingSettings['cover']['mode']>,
  'meetings.cover.after_minutes': {
    allowed: `a whole number from ${COVER_AFTER_MINUTES.min} to ${COVER_AFTER_MINUTES.max}`,
    parse: (value) => {
      const n = /^[1-9][0-9]?$/.test(value) ? Number(value) : -1;
      return n >= COVER_AFTER_MINUTES.min && n <= COVER_AFTER_MINUTES.max ? n : INVALID;
    },
    read: (document) => meetingsOf(document).cover.after_minutes,
    write: (document, value) => withCover(document, { after_minutes: value }),
  } satisfies Settable<number>,
  'meetings.cover.operator_names': {
    allowed: `up to ${COVER_OPERATOR_NAMES_MAX} names separated by commas, each 1 to ${COVER_OPERATOR_NAME_MAX} characters, or none`,
    parse: (value) => {
      if (value.trim() === 'none') return [];
      const names = listed(value);
      const valid = names.every(
        (name) => name.length >= 1 && name.length <= COVER_OPERATOR_NAME_MAX && SEGMENT.test(name),
      );
      return valid && names.length <= COVER_OPERATOR_NAMES_MAX && new Set(names).size === names.length
        ? names
        : INVALID;
    },
    read: (document) => meetingsOf(document).cover.operator_names,
    write: (document, value) => withCover(document, { operator_names: [...value] }),
  } satisfies Settable<readonly string[]>,
  'meetings.cover.operator_spoken_name': {
    allowed: `1 to ${COVER_SPOKEN_NAME_MAX} characters on one line, or default (the first operator name)`,
    parse: (value) => {
      const trimmed = value.trim();
      if (trimmed === 'default' || trimmed === 'none') return null;
      return trimmed.length >= 1 && trimmed.length <= COVER_SPOKEN_NAME_MAX && SEGMENT.test(trimmed)
        ? trimmed
        : INVALID;
    },
    read: (document) => meetingsOf(document).cover.operator_spoken_name ?? null,
    write: (document, value) => withCover(document, { operator_spoken_name: value ?? undefined }),
  } satisfies Settable<string | null>,
  // The internal assistant sitting in (s18-sit-in, proposed D118): every key is protected (protected.ts).
  'meetings.companion.announcement': companionLine('announcement'),
  'meetings.companion.not_person_line': companionLine('not_person_line'),
  'meetings.companion.room_voice': companionChoice('room_voice', COMPANION_ROOM_VOICE),
  'meetings.companion.ask_about': companionChoice('ask_about', COMPANION_ASK_ABOUT),
  'meetings.companion.sit_in': companionChoice('sit_in', COMPANION_SIT_IN),
  'meetings.companion.private_note': companionChoice('private_note', COMPANION_PRIVATE_NOTE),
  'meetings.companion.notes_per_call': companionNumber('notes_per_call', COMPANION_NOTES_PER_CALL),
  'meetings.companion.note_gap_seconds': companionNumber('note_gap_seconds', COMPANION_NOTE_GAP_SECONDS),
  'meetings.companion.spend_cents': companionNumber('spend_cents', COMPANION_SPEND_CENTS),
  'meetings.companion.room_lines_per_call': companionNumber('room_lines_per_call', COMPANION_ROOM_LINES_PER_CALL),
  'meetings.companion.room_line_gap_minutes': companionNumber('room_line_gap_minutes', COMPANION_ROOM_LINE_GAP_MINUTES),
  'meetings.companion.room_pause_seconds': companionNumber('room_pause_seconds', COMPANION_ROOM_PAUSE_SECONDS),
  'meetings.companion.capture_feed': {
    allowed: 'true or false',
    parse: (value) => (value === 'true' ? true : value === 'false' ? false : INVALID),
    read: (document) => meetingsOf(document).companion.capture_feed,
    write: (document, value) => withCompanion(document, { capture_feed: value }),
  } satisfies Settable<boolean>,
  'meetings.companion.phone_calls': {
    allowed: 'true or false',
    parse: (value) => (value === 'true' ? true : value === 'false' ? false : INVALID),
    read: (document) => meetingsOf(document).companion.phone_calls,
    write: (document, value) => withCompanion(document, { phone_calls: value }),
  } satisfies Settable<boolean>,
  'meetings.companion.role_max_notes': companionRoleNumber('role_max_notes', COMPANION_NOTES_PER_CALL),
  'meetings.companion.role_gap_seconds': companionRoleNumber('role_gap_seconds', COMPANION_NOTE_GAP_SECONDS),
  'meetings.companion.role_spend_cents': companionRoleNumber('role_spend_cents', COMPANION_SPEND_CENTS),
  'meetings.dial_in.allowed': dialInFlag('allowed'),
  'meetings.dial_in.notes': dialInFlag('notes'),
  'meetings.dial_in.allowed_countries': {
    allowed: `own (the country of the receptionist's own number), or up to ${DIAL_IN_COUNTRIES_MAX} two-letter country codes separated by commas`,
    parse: (value) => {
      if (value === 'own') return [];
      const codes = listed(value.toUpperCase());
      const valid = codes.every((code) => isSupportedCountry(code)) && new Set(codes).size === codes.length;
      return valid && codes.length <= DIAL_IN_COUNTRIES_MAX ? codes : INVALID;
    },
    read: (document) => meetingsOf(document).dial_in.allowed_countries,
    write: (document, value) =>
      withMeetings(document, { dial_in: { ...document.meetings?.dial_in, allowed_countries: [...value] } }),
    audited: { key: 'meetings.dial_in.allowed_countries', value: countriesText },
  } satisfies Settable<readonly string[]>,
  ...Object.fromEntries(
    (Object.keys(MEETING_NUMBERS) as MeetingNumberKey[]).map((key) => [
      `meetings.${key}`,
      key === 'keep_days' ? meetingKeepDays : key === 'guest_wait_minutes' ? meetingGuestWait : meetingNumber(key),
    ]),
  ),
  'booking.mode': {
    allowed: BOOKING_MODES.join(', '),
    parse: oneOf(BOOKING_MODES),
    read: (document) => bookingOf(document).mode,
    write: (document, value) => ({ ...document, booking: { ...document.booking, mode: value } }),
  } satisfies Settable<BookingMode>,
  'booking.event_type': {
    allowed: 'an event type id (1 to 128 characters)',
    parse: (value) => {
      const trimmed = value.trim();
      return trimmed.length >= 1 && trimmed.length <= 128 ? trimmed : INVALID;
    },
    read: (document) => bookingOf(document).event_type ?? '',
    write: (document, value) => ({ ...document, booking: { ...document.booking, event_type: value } }),
  } satisfies Settable<string>,
  'booking.days_ahead': {
    allowed: `a whole number from 1 to ${BOOKING_DAYS_AHEAD_MAX}`,
    parse: (value) => {
      if (!/^\d+$/.test(value)) return INVALID;
      const n = Number(value);
      return Number.isSafeInteger(n) && n >= 1 && n <= BOOKING_DAYS_AHEAD_MAX ? n : INVALID;
    },
    read: (document) => bookingOf(document).days_ahead,
    write: (document, value) => ({ ...document, booking: { ...document.booking, days_ahead: value } }),
  } satisfies Settable<number>,
  'booking.daily_limit': {
    allowed: `a whole number from 1 to ${BOOKING_DAILY_LIMIT_MAX}`,
    parse: (value) => {
      if (!/^\d+$/.test(value)) return INVALID;
      const n = Number(value);
      return Number.isSafeInteger(n) && n >= 1 && n <= BOOKING_DAILY_LIMIT_MAX ? n : INVALID;
    },
    read: (document) => bookingOf(document).daily_limit,
    write: (document, value) => ({ ...document, booking: { ...document.booking, daily_limit: value } }),
  } satisfies Settable<number>,
  'booking.notice_hours': {
    allowed: `a whole number from 0 to ${BOOKING_NOTICE_HOURS_MAX}`,
    parse: (value) => {
      if (!/^\d+$/.test(value)) return INVALID;
      const n = Number(value);
      return Number.isSafeInteger(n) && n >= 0 && n <= BOOKING_NOTICE_HOURS_MAX ? n : INVALID;
    },
    read: (document) => bookingOf(document).notice_hours,
    write: (document, value) => ({ ...document, booking: { ...document.booking, notice_hours: value } }),
  } satisfies Settable<number>,
  'booking.time_zone': {
    allowed: 'an IANA time zone name (for example UTC or America/New_York)',
    parse: (value) => {
      const trimmed = value.trim();
      if (trimmed.length < 1 || trimmed.length > 80) return INVALID;
      try {
        Intl.DateTimeFormat(undefined, { timeZone: trimmed });
        return trimmed;
      } catch {
        return INVALID;
      }
    },
    read: (document) => bookingOf(document).time_zone,
    write: (document, value) => ({ ...document, booking: { ...document.booking, time_zone: value } }),
  } satisfies Settable<string>,
  'booking.hold_in_meetings': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => bookingOf(document).hold_in_meetings,
    write: (document, value) => ({ ...document, booking: { ...document.booking, hold_in_meetings: value } }),
  } satisfies Settable<boolean>,
  'booking.meet_link': {
    allowed: 'true or false',
    parse: bool,
    read: (document) => bookingOf(document).meet_link,
    write: (document, value) => ({ ...document, booking: { ...document.booking, meet_link: value } }),
  } satisfies Settable<boolean>,
  'booking.create_mode': {
    allowed: BOOKING_CREATE_MODES.join(', '),
    parse: oneOf(BOOKING_CREATE_MODES),
    read: (document) => bookingOf(document).create_mode,
    write: (document, value) => ({ ...document, booking: { ...document.booking, create_mode: value } }),
  } satisfies Settable<BookingCreateMode>,
  'booking.reschedule_mode': {
    allowed: BOOKING_CREATE_MODES.join(', '),
    parse: oneOf(BOOKING_CREATE_MODES),
    read: (document) => bookingOf(document).reschedule_mode,
    write: (document, value) => ({ ...document, booking: { ...document.booking, reschedule_mode: value } }),
  } satisfies Settable<BookingCreateMode>,
  'sellers.signs.add': {
    allowed: `a pitch sign of 1 to ${SELLERS_SIGN_MAX} characters on one line`,
    parse: (value, document) => {
      const trimmed = value.trim();
      if (trimmed.length < 1 || trimmed.length > SELLERS_SIGN_MAX || /[\p{Cc}]/u.test(trimmed)) return INVALID;
      const current = sellersOf(document).signs;
      if (current.includes(trimmed)) return current;
      return current.length >= SELLERS_SIGNS_MAX ? INVALID : [...current, trimmed];
    },
    read: (document) => sellersOf(document).signs,
    write: (document, value) => ({ ...document, sellers: { ...document.sellers, signs: [...value] } }),
  } satisfies Settable<readonly string[]>,
  'sellers.signs.remove': {
    allowed: 'an existing pitch sign',
    parse: (value, document) => {
      const trimmed = value.trim();
      if (trimmed.length < 1) return INVALID;
      const current = sellersOf(document).signs;
      return current.filter((s) => s !== trimmed);
    },
    read: (document) => sellersOf(document).signs,
    write: (document, value) => ({ ...document, sellers: { ...document.sellers, signs: [...value] } }),
  } satisfies Settable<readonly string[]>,
  'sellers.standing_offer': {
    allowed: `the operator's standing offer (at most ${SELLERS_STANDING_OFFER_MAX} characters, or empty/none to clear)`,
    parse: (value) => {
      const trimmed = value.trim();
      if (trimmed === '' || trimmed.toLowerCase() === 'none') return '';
      if (trimmed.length > SELLERS_STANDING_OFFER_MAX || /[\p{Cc}]/u.test(trimmed)) return INVALID;
      return trimmed;
    },
    read: (document) => sellersOf(document).standing_offer ?? '',
    write: (document, value) => {
      if (value === '') {
        const { standing_offer: _removed, ...rest } = document.sellers ?? {};
        return { ...document, sellers: rest };
      }
      return { ...document, sellers: { ...document.sellers, standing_offer: value } };
    },
  } satisfies Settable<string>,
  'sellers.keep_limit': {
    allowed: `a whole number from ${SELLERS_KEEP_LIMIT.min} to ${SELLERS_KEEP_LIMIT.max}`,
    parse: (value) => {
      if (!/^\d+$/.test(value)) return INVALID;
      const n = Number(value);
      return Number.isSafeInteger(n) && n >= SELLERS_KEEP_LIMIT.min && n <= SELLERS_KEEP_LIMIT.max ? n : INVALID;
    },
    read: (document) => sellersOf(document).keep_limit,
    write: (document, value) => ({ ...document, sellers: { ...document.sellers, keep_limit: value } }),
  } satisfies Settable<number>,
  // `send_through` lets a seller reach a forward target, so every value waits for a person (D41, PANT-3540).
  'sellers.handling': {
    allowed: SELLER_HANDLINGS.join(', '),
    parse: oneOf(SELLER_HANDLINGS),
    read: (document) => sellersOf(document).handling,
    write: (document, value) => ({ ...document, sellers: { ...document.sellers, handling: value } }),
  } satisfies Settable<SellerHandling>,
  // The operator's own rules for calls (PANT-3530). Defaults are filled in by houseRulesOf, never stored.
  ...houseRulesFlag('prices_from_knowledge'),
  ...houseRulesFlag('ask_one_pager'),
  ...houseRulesFlag('one_pager_auto_send'),
  ...houseRulesFlag('partner_direction'),
  ...houseRulesCallerList('always_through'),
  ...houseRulesCallerList('never_through'),
  'house_rules.urgent_signs.add': {
    allowed: `what an urgent caller says, 1 to ${URGENT_SIGN_MAX_CHARS} characters on one line`,
    parse: (value, document) => {
      const trimmed = value.trim();
      if (trimmed.length < 1 || trimmed.length > URGENT_SIGN_MAX_CHARS || /[\p{Cc}]/u.test(trimmed)) return INVALID;
      const current = houseRulesOf(document).urgent_signs;
      if (current.includes(trimmed)) return current;
      return current.length >= URGENT_SIGNS_MAX ? INVALID : [...current, trimmed];
    },
    read: (document) => houseRulesOf(document).urgent_signs,
    write: (document, value) => withHouseRules(document, { urgent_signs: [...value] }),
  } satisfies Settable<readonly string[]>,
  'house_rules.urgent_signs.remove': {
    allowed: 'an existing urgent sign',
    parse: (value, document) => houseRulesOf(document).urgent_signs.filter((s) => s !== value.trim()),
    read: (document) => houseRulesOf(document).urgent_signs,
    write: (document, value) => withHouseRules(document, { urgent_signs: [...value] }),
  } satisfies Settable<readonly string[]>,
  'house_rules.urgent_hours': {
    allowed: `hours like ${URGENT_HOURS_DEFAULT}, in the booking time zone`,
    parse: (value) => (URGENT_HOURS.test(value.trim()) ? value.trim() : INVALID),
    read: (document) => houseRulesOf(document).urgent_hours,
    write: (document, value) => withHouseRules(document, { urgent_hours: value }),
  } satisfies Settable<string>,
  ...houseRulesQuestions('questions_first_project'),
  ...houseRulesQuestions('questions_first_job'),
  ...houseRulesQuestions('questions_first_partner'),
  ...houseRulesQuestions('questions_first_other'),
  'house_rules.delivery': {
    allowed: DELIVERY_MODES.join(', '),
    parse: oneOf(DELIVERY_MODES),
    read: (document) => houseRulesOf(document).delivery,
    write: (document, value) => withHouseRules(document, { delivery: value }),
  } satisfies Settable<DeliveryMode>,
  'house_rules.delivery_score': {
    allowed: `a whole number from ${DELIVERY_SCORE.min} to ${DELIVERY_SCORE.max}`,
    parse: (value) => {
      if (!/^\d{1,3}$/.test(value.trim())) return INVALID;
      const n = Number(value.trim());
      return n >= DELIVERY_SCORE.min && n <= DELIVERY_SCORE.max ? n : INVALID;
    },
    read: (document) => houseRulesOf(document).delivery_score,
    write: (document, value) => withHouseRules(document, { delivery_score: value }),
  } satisfies Settable<number>,
  // Not protected: it only moves when the model is asked, and every call it makes counts in the turn's budget.
  'speech.early_answer': {
    allowed: 'true or false',
    parse: bool,
    read: earlyAnswerOf,
    write: (document, value) => ({ ...document, speech: { ...document.speech, early_answer: value } }),
  } satisfies Settable<boolean>,
  'speech.pronunciations.set': {
    allowed: (document) =>
      Object.keys(pronunciationsOf(document)).length >= PRONUNCIATIONS_MAX
        ? `a name=spoken pair (at most ${PRONUNCIATIONS_MAX} entries; remove one first)`
        : `a name=spoken pair (name 1-${PRONUNCIATION_TERM_MAX} chars, spoken 1-${PRONUNCIATION_SPOKEN_MAX} chars, one line)`,
    parse: (value, document) => {
      const sep = value.indexOf('=');
      if (sep < 1) return INVALID;
      const term = value.slice(0, sep).trim();
      const spoken = value.slice(sep + 1).trim();
      if (
        term.length < 1 ||
        term.length > PRONUNCIATION_TERM_MAX ||
        spoken.length < 1 ||
        spoken.length > PRONUNCIATION_SPOKEN_MAX ||
        !SEGMENT.test(term) ||
        !SEGMENT.test(spoken)
      ) {
        return INVALID;
      }
      const current = pronunciationsOf(document);
      if (!Object.hasOwn(current, term) && Object.keys(current).length >= PRONUNCIATIONS_MAX) return INVALID;
      return { ...current, [term]: spoken };
    },
    read: (document) => pronunciationsOf(document),
    write: (document, value) => ({ ...document, speech: { ...document.speech, pronunciations: { ...value } } }),
  } satisfies Settable<PronunciationMap>,
  'speech.pronunciations.remove': {
    allowed: 'the name of an existing pronunciation entry',
    parse: (value, document) => {
      const term = value.trim();
      if (term.length < 1) return INVALID;
      const current = pronunciationsOf(document);
      if (!Object.hasOwn(current, term)) return INVALID;
      const { [term]: _removed, ...rest } = current;
      return rest;
    },
    read: (document) => pronunciationsOf(document),
    write: (document, value) => ({ ...document, speech: { ...document.speech, pronunciations: { ...value } } }),
  } satisfies Settable<PronunciationMap>,
  'room_sound.choice': {
    allowed: ROOM_SOUND_CHOICES.join(', '),
    parse: (value) => parseRoomSoundChoice(value) ?? INVALID,
    read: (document) => roomSoundOf(document).choice,
    write: (document, value) => ({ ...document, room_sound: { ...document.room_sound, choice: value } }),
  } satisfies Settable<RoomSoundChoice>,
  'room_sound.kinds': {
    allowed: `the kinds random picks from, comma-separated: ${ROOM_SOUND_KINDS.join(', ')}`,
    parse: (value) => parseRoomSoundKinds(value) ?? INVALID,
    read: (document) => roomSoundOf(document).kinds.join(','),
    write: (document, value) => ({
      ...document,
      room_sound: { ...document.room_sound, kinds: value.split(',') as RoomSoundKind[] },
    }),
  } satisfies Settable<string>,
  'room_sound.level_dbfs': {
    allowed: `a whole number from ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max} (dBFS; lower is quieter)`,
    // A level that was allowed up to 0.1 is lowered to today's loudest, as a stored one is.
    parse: (value) => parseRoomSoundLevel(value)?.level ?? INVALID,
    read: (document) => roomSoundOf(document).level_dbfs,
    write: (document, value) => ({ ...document, room_sound: { ...document.room_sound, level_dbfs: value } }),
  } satisfies Settable<number>,
  'room_sound.own': {
    allowed: `${ANY_OWN_SOUND}, or the name of one of your own sounds`,
    parse: (value) => (value === ANY_OWN_SOUND ? value : /[a-z0-9_]/i.test(value) ? clipFileName(value) : INVALID),
    read: (document) => roomSoundOf(document).own ?? ANY_OWN_SOUND,
    write: (document, value) => {
      const { own: _before, ...rest } = document.room_sound ?? {};
      return { ...document, room_sound: value === ANY_OWN_SOUND ? rest : { ...rest, own: value } };
    },
  } satisfies Settable<string>,
  // Protected (PANT-2720): it changes the fixed rules text. Not set reads as null, so setting `normal` is stored and
  // then wins over the character's chattiness.
  chattiness: {
    allowed: CHATTINESS.join(', '),
    parse: oneOf(CHATTINESS),
    read: (document) => chattinessSettingOf(document) ?? null,
    write: (document, value) => ({ ...document, chattiness: value ?? undefined }),
  } satisfies Settable<Chattiness | null>,
  // How it answers "what can you do" (PANT-3003). Protected: each changes what callers hear (D41).
  'persona.offers.add': {
    allowed: `<kind>: <words>, kind one of ${OFFER_KINDS.join(', ')}, words 1 to ${PERSONA_CAPS.offer} characters on one line (at most ${PERSONA_CAPS.offers})`,
    parse: (value, document) => {
      const tagged = splitTagged(value, PERSONA_CAPS.offer);
      if (tagged === undefined || !(OFFER_KINDS as readonly string[]).includes(tagged.head)) return INVALID;
      const offer = { kind: tagged.head as OfferKind, text: tagged.text };
      const current = personaOf(document).offers;
      if (current.some((o) => o.kind === offer.kind && o.text === offer.text)) return current;
      return current.length >= PERSONA_CAPS.offers ? INVALID : [...current, offer];
    },
    read: (document) => personaOf(document).offers,
    write: (document, value) => withPersona(document, { offers: value.map((o) => ({ ...o })) }),
  } satisfies Settable<PersonaSettings['offers']>,
  'persona.offers.remove': {
    allowed: 'an offer as settings show lists it (<kind>: <words>), or its words',
    parse: (value, document) => {
      const wanted = value.trim();
      const current = personaOf(document).offers;
      const left = current.filter((o) => o.text !== wanted && taggedText(o.kind, o.text) !== wanted);
      return wanted === '' || left.length === current.length ? INVALID : left;
    },
    read: (document) => personaOf(document).offers,
    write: (document, value) => withPersona(document, { offers: value.map((o) => ({ ...o })) }),
  } satisfies Settable<PersonaSettings['offers']>,
  'persona.fillers': {
    allowed: 'true or false (spoken conversations only; a typed one never uses fillers)',
    parse: bool,
    read: (document) => personaOf(document).fillers,
    write: (document, value) => withPersona(document, { fillers: value }),
  } satisfies Settable<boolean>,
  'persona.examples.add': {
    allowed: `<knowledge level id>: <task>, the task 1 to ${PERSONA_CAPS.example} characters on one line (at most ${PERSONA_CAPS.examples})`,
    parse: (value, document) => {
      const tagged = splitTagged(value, PERSONA_CAPS.example);
      if (tagged === undefined || !levelId.safeParse(tagged.head).success) return INVALID;
      const example = { level: tagged.head, text: tagged.text };
      const current = personaOf(document).examples;
      if (current.some((e) => e.level === example.level && e.text === example.text)) return current;
      return current.length >= PERSONA_CAPS.examples ? INVALID : [...current, example];
    },
    read: (document) => personaOf(document).examples,
    write: (document, value) => withPersona(document, { examples: value.map((e) => ({ ...e })) }),
  } satisfies Settable<PersonaSettings['examples']>,
  'persona.examples.remove': {
    allowed: 'an example as settings show lists it (<level>: <task>), or its task',
    parse: (value, document) => {
      const wanted = value.trim();
      const current = personaOf(document).examples;
      const left = current.filter((e) => e.text !== wanted && taggedText(e.level, e.text) !== wanted);
      return wanted === '' || left.length === current.length ? INVALID : left;
    },
    read: (document) => personaOf(document).examples,
    write: (document, value) => withPersona(document, { examples: value.map((e) => ({ ...e })) }),
  } satisfies Settable<PersonaSettings['examples']>,
  'persona.department': personaText('department', PERSONA_CAPS.department),
  'persona.purpose': personaText('purpose', PERSONA_CAPS.purpose),
  // Referral terms, one key per direction so who pays whom is never shorthand (PANT-3315).
  ...Object.fromEntries(
    REFERRAL_DIRECTIONS.map((direction) => [`persona.referral.${direction}`, referralTerm(direction)]),
  ),
  'persona.playbook': personaText('playbook', PERSONA_CAPS.playbook),
  // Outside or inside (PANT-3315): an outside persona never reads an internal knowledge level (D58).
  'persona.audience': {
    allowed: `${PERSONA_AUDIENCES.join(' or ')}, or none to clear`,
    parse: (value) => {
      const trimmed = value.trim().toLowerCase();
      if (trimmed === '' || trimmed === 'none') return null;
      return (PERSONA_AUDIENCES as readonly string[]).includes(trimmed) ? (trimmed as PersonaAudience) : INVALID;
    },
    read: (document) => personaOf(document).audience ?? null,
    write: (document, value) => withPersona(document, { audience: value ?? undefined }),
  } satisfies Settable<PersonaAudience | null>,
  // The context-first ask lines (PANT-2946, S13.8, G29). Protected like the standing offer (D41).
  ...Object.fromEntries(CONTEXT_ASK_KEYS.map((key) => [`context_asks.${key}`, contextAskLine(key)])),
});

/** Every fixed key `settings set` takes; the guides for AI agents are checked against it (skills.test.ts). */
export const SETTING_KEYS: readonly string[] = Object.keys(SETTABLE);

function improveRows(document: SettingsDocument): SettingsView['settings'] {
  const improve = improveOf(document);
  const list = (values: readonly string[]) => (values.length === 0 ? 'none' : values.join(' | '));
  return [
    ...AUTO_KINDS.map((kind) => ({ setting: `improve.auto.${kind}`, value: improve.auto[kind] })),
    { setting: 'improve.bar', value: improve.bar },
    { setting: 'improve.budget_cents', value: improve.budget_cents },
    { setting: 'improve.question_order', value: list(improve.question_order) },
    { setting: 'improve.knowledge_drafts', value: improve.knowledge_drafts.length },
    { setting: 'improve.style_notes', value: list(improve.style_notes) },
  ];
}

function roomSoundRows(document: SettingsDocument): SettingsView['settings'] {
  const sound = roomSoundOf(document);
  return [
    { setting: 'room_sound.choice', value: sound.choice },
    { setting: 'room_sound.kinds', value: sound.kinds.join(',') },
    { setting: 'room_sound.level_dbfs', value: sound.level_dbfs },
    { setting: 'room_sound.own', value: sound.own ?? ANY_OWN_SOUND },
  ];
}

/** The chattiness a conversation runs with, and where it comes from when the receptionist sets none. */
function chattinessShown(document: SettingsDocument, character: InstalledCharacter | null): string {
  const own = chattinessSettingOf(document);
  if (own !== undefined) return own;
  const fromCharacter = character?.manifest.persona?.chattiness;
  return fromCharacter === undefined ? 'normal' : `${fromCharacter} (from the character)`;
}

function speechRows(document: SettingsDocument): SettingsView['settings'] {
  const entries = Object.entries(pronunciationsOf(document));
  return [
    { setting: 'speech.early_answer', value: earlyAnswerOf(document) },
    {
      setting: 'speech.pronunciations',
      value: entries.length === 0 ? 'none' : entries.map(([term, spoken]) => `${term}=${spoken}`).join('; '),
    },
  ];
}

function sellersRows(document: SettingsDocument): SettingsView['settings'] {
  const s = sellersOf(document);
  return [
    { setting: 'sellers.signs', value: s.signs.length === 0 ? 'none' : s.signs.join('; ') },
    { setting: 'sellers.standing_offer', value: s.standing_offer ?? 'none' },
    { setting: 'sellers.keep_limit', value: s.keep_limit },
    { setting: 'sellers.handling', value: s.handling },
  ];
}

function houseRulesRows(document: SettingsDocument): SettingsView['settings'] {
  const h = houseRulesOf(document);
  const list = (items: readonly string[]) => (items.length === 0 ? 'none' : items.join('; '));
  return [
    { setting: 'house_rules.prices_from_knowledge', value: h.prices_from_knowledge },
    { setting: 'house_rules.ask_one_pager', value: h.ask_one_pager },
    { setting: 'house_rules.one_pager_auto_send', value: h.one_pager_auto_send },
    { setting: 'house_rules.partner_direction', value: h.partner_direction },
    { setting: 'house_rules.always_through', value: list(h.always_through) },
    { setting: 'house_rules.never_through', value: list(h.never_through) },
    { setting: 'house_rules.urgent_signs', value: list(h.urgent_signs) },
    { setting: 'house_rules.urgent_hours', value: h.urgent_hours },
    { setting: 'house_rules.questions_first_project', value: h.questions_first_project },
    { setting: 'house_rules.questions_first_job', value: h.questions_first_job },
    { setting: 'house_rules.questions_first_partner', value: h.questions_first_partner },
    { setting: 'house_rules.questions_first_other', value: h.questions_first_other },
    { setting: 'house_rules.delivery', value: h.delivery },
    { setting: 'house_rules.delivery_score', value: h.delivery_score },
  ];
}

function bookingRows(document: SettingsDocument): SettingsView['settings'] {
  const b = bookingOf(document);
  return [
    { setting: 'booking.mode', value: b.mode },
    { setting: 'booking.event_type', value: b.event_type ?? 'none' },
    { setting: 'booking.days_ahead', value: b.days_ahead },
    { setting: 'booking.daily_limit', value: b.daily_limit },
    { setting: 'booking.notice_hours', value: b.notice_hours },
    { setting: 'booking.time_zone', value: b.time_zone },
    { setting: 'booking.hold_in_meetings', value: b.hold_in_meetings },
    { setting: 'booking.meet_link', value: b.meet_link },
    { setting: 'booking.create_mode', value: b.create_mode },
    { setting: 'booking.reschedule_mode', value: b.reschedule_mode },
  ];
}

/** The rows of the meetings block: every key, set or not. A joiner is shown by its id, never its settings. */
function meetingRows(document: SettingsDocument): SettingsView['settings'] {
  const { dial_in, ...meetings } = meetingsOf(document);
  const list = (values: readonly string[]) => (values.length === 0 ? 'none' : values.join(', '));
  return [
    { setting: 'meetings.auto_join', value: meetings.auto_join },
    { setting: 'meetings.trusted_organisers', value: list(meetings.trusted_organisers) },
    { setting: 'meetings.select', value: meetings.select },
    { setting: 'meetings.invite_address', value: meetings.invite_address ?? 'none' },
    { setting: 'meetings.operator_address', value: meetings.operator_address ?? 'none' },
    { setting: 'meetings.joiners', value: list(meetings.joiners.map((joiner) => joiner.id)) },
    // A number: an id is often the operator's own address, and `settings.show` needs only `read`.
    { setting: 'meetings.your_calendars', value: meetings.your_calendars.length || 'none' },
    { setting: 'meetings.notes_calendars', value: meetings.notes_calendars.length || 'none' },
    { setting: 'meetings.order', value: list(meetings.order) },
    ...MEETING_SERVICES.map((service) => ({
      setting: `meetings.orders.${service}`,
      value: meetings.orders[service] === undefined ? 'as meetings.order' : list(meetings.orders[service]),
    })),
    {
      setting: 'meetings.notes_services',
      value: meetings.notes_services === undefined ? 'not chosen' : list(meetings.notes_services),
    },
    { setting: 'meetings.record_audio', value: meetings.record_audio_chosen ? meetings.record_audio : 'not chosen' },
    { setting: 'meetings.hearing', value: meetings.hearing },
    { setting: 'meetings.listen', value: meetings.listen },
    { setting: 'meetings.tools', value: meetings.tools ?? 'default' },
    { setting: 'meetings.stance', value: meetings.stance },
    { setting: 'meetings.answer_to_name', value: meetings.answer_to_name },
    { setting: 'meetings.with_operator', value: meetings.with_operator },
    { setting: 'meetings.dial_in.allowed', value: dial_in.allowed ?? 'not chosen' },
    { setting: 'meetings.dial_in.notes', value: dial_in.notes },
    {
      setting: 'meetings.dial_in.allowed_countries',
      value: dial_in.allowed_countries.length === 0 ? 'own' : list(dial_in.allowed_countries),
    },
    ...(Object.keys(MEETING_NUMBERS) as MeetingNumberKey[]).map((key) => ({
      setting: `meetings.${key}`,
      value:
        key === 'dial_in.settle_seconds'
          ? dial_in.settle_seconds
          : (meetings[key] ?? (key === 'guest_wait_minutes' ? 'booked_end' : 'keep')),
    })),
    { setting: 'meetings.opening_line', value: meetings.opening_line ?? 'default' },
    { setting: 'meetings.display_name', value: meetings.display_name ?? 'default' },
    { setting: 'meetings.ai_clients_may_join', value: meetings.ai_clients_may_join },
    { setting: 'meetings.say_title', value: meetings.say_title },
    { setting: 'meetings.when_not_ready', value: meetings.when_not_ready },
    { setting: 'meetings.few_entries_ok', value: meetings.few_entries_ok },
    { setting: 'meetings.greet_arrivals', value: meetings.greet_arrivals },
    { setting: 'meetings.wait_for_people', value: meetings.wait_for_people },
    { setting: 'meetings.room_picture', value: meetings.room_picture },
    { setting: 'meetings.networking.intro_text', value: meetings.networking.intro_text ?? 'none' },
    { setting: 'meetings.networking.intro_links', value: list(meetings.networking.intro_links) },
    { setting: 'meetings.networking.intro_post', value: meetings.networking.intro_post },
    { setting: 'meetings.networking.chat_invites', value: meetings.networking.chat_invites },
    { setting: 'meetings.cover.mode', value: meetings.cover.mode },
    { setting: 'meetings.cover.after_minutes', value: meetings.cover.after_minutes },
    { setting: 'meetings.cover.operator_names', value: list(meetings.cover.operator_names) },
    { setting: 'meetings.cover.operator_spoken_name', value: coverSpokenName(meetings.cover) ?? 'none' },
    { setting: 'meetings.companion.announcement', value: meetings.companion.announcement ?? 'default' },
    { setting: 'meetings.companion.not_person_line', value: meetings.companion.not_person_line ?? 'default' },
    { setting: 'meetings.companion.room_voice', value: meetings.companion.room_voice },
    { setting: 'meetings.companion.ask_about', value: meetings.companion.ask_about },
    { setting: 'meetings.companion.sit_in', value: meetings.companion.sit_in },
    { setting: 'meetings.companion.private_note', value: meetings.companion.private_note },
    { setting: 'meetings.companion.notes_per_call', value: meetings.companion.notes_per_call },
    { setting: 'meetings.companion.note_gap_seconds', value: meetings.companion.note_gap_seconds },
    { setting: 'meetings.companion.spend_cents', value: meetings.companion.spend_cents },
    { setting: 'meetings.companion.room_lines_per_call', value: meetings.companion.room_lines_per_call },
    { setting: 'meetings.companion.room_line_gap_minutes', value: meetings.companion.room_line_gap_minutes },
    { setting: 'meetings.companion.room_pause_seconds', value: meetings.companion.room_pause_seconds },
    { setting: 'meetings.companion.capture_feed', value: meetings.companion.capture_feed },
    { setting: 'meetings.companion.phone_calls', value: meetings.companion.phone_calls },
    { setting: 'meetings.companion.role_max_notes', value: meetings.companion.role_max_notes ?? 'default' },
    {
      setting: 'meetings.companion.role_gap_seconds',
      value: meetings.companion.role_gap_seconds ?? 'default',
    },
    { setting: 'meetings.companion.role_spend_cents', value: meetings.companion.role_spend_cents ?? 'default' },
  ];
}

/** A value as its audit row holds it: one of the closed words, or a hash, the audit writer accepts. */
const auditValue = (value: unknown): string => (value === null || value === undefined ? 'not_chosen' : String(value));

/** Why the adapters of `document` cannot be used with this build's registry, or undefined. Never holds a value. */
export function settingsProblem(document: SettingsDocument, registry: Registry): string | undefined {
  for (const [capability, choice] of Object.entries(document.adapters)) {
    if (!registry.capabilities.includes(capability)) return `unknown capability ${capability}`;
    if (choice === null) continue;
    if (capability === HOST_CAPABILITY) return 'Choose a server for the install under Where it runs.';
    const adapter = registry.get(choice.id);
    if (adapter === undefined) return `unknown adapter ${choice.id}`;
    if (adapter.capability !== capability) return `${choice.id} is not a ${capability} adapter`;
    if (!adapter.settingsSchema.safeParse(choice.settings).success) return `invalid settings for ${choice.id}`;
  }
  return undefined;
}

function shownAdapterSettings(settings: Record<string, unknown>): string {
  const entries = Object.entries(redact(settings) as Record<string, unknown>);
  if (entries.length === 0) return '-';
  return entries
    .map(([field, value]) => {
      const text = CREDENTIAL_FIELD.test(field) ? REDACTED : typeof value === 'string' ? value : JSON.stringify(value);
      return `${field}=${text}`;
    })
    .join(', ');
}

/** The rows `settings show` prints. Built here so nothing outside src/settings reads a reserved block. */
function view(
  receptionist: Slug,
  stored: StoredSettings,
  registry: Registry,
  character: InstalledCharacter | null = null,
): SettingsView {
  const { document } = stored;
  const { version, may_respond, ...blocks } = document.response_rules;
  const settings: SettingsView['settings'] = [
    { setting: 'settings_version', value: document.settings_version },
    { setting: 'type', value: document.type },
    { setting: 'level', value: document.level },
    { setting: 'response_rules.version', value: version },
    { setting: 'response_rules.may_respond', value: may_respond },
    // A rule block belongs to a later feature and can hold forward targets: its name and version only.
    ...Object.entries(blocks).map(([name, block]) => ({
      setting: `response_rules.${name}`,
      value: `version ${(block as { version: number }).version}`,
    })),
    {
      setting: 'recording.audio_default',
      value: document.recording.audio_default === null ? 'not chosen' : document.recording.audio_default,
    },
    { setting: 'recording.per_call_override', value: document.recording.per_call_override },
    { setting: 'recording.announce', value: document.recording.announce },
    { setting: 'recording.wording', value: document.recording.wording ?? LONG_WORDING },
    ...Object.entries(retentionOf(document)).map(([field, days]) => ({
      setting: `retention.${field}`,
      value: days ?? 'keep',
    })),
    {
      setting: 'retention.card_follows_transcripts',
      value: document.retention?.card_follows_transcripts ?? false,
    },
    { setting: 'safety.rules_version', value: document.safety.rules_version },
    {
      setting: 'safety.rules_hash',
      value: fixedRulesFor(document.safety.rules_version) ? rulesHashOf(document.safety) : 'version not shipped',
    },
    ...(document.safety.operator_segments.length === 0
      ? [{ setting: 'safety.operator_segments', value: 'none' }]
      : document.safety.operator_segments.map((segment, i) => ({
          setting: `safety.operator_segments.${i + 1}`,
          value: segment,
        }))),
    { setting: 'notices.include_summary', value: document.notices?.include_summary ?? false },
    { setting: 'notices.include_brief', value: document.notices?.include_brief ?? false },
    { setting: 'identity.self_pairing', value: document.identity?.self_pairing ?? false },
    { setting: 'contacts_sink.auto_send', value: document.contacts_sink?.auto_send ?? false },
    ...PUSH_KINDS.map((kind) => ({ setting: `push.${kind}`, value: pushKindOn(document, kind) })),
    { setting: 'handover.ring', value: handoverRingOf(document) },
    { setting: 'handover.wait_seconds', value: handoverWaitSecondsOf(document) },
    { setting: 'handover.through', value: putThroughOf(document).through },
    { setting: 'handover.ring_seconds', value: putThroughOf(document).ring_seconds },
    { setting: 'handover.unanswered', value: putThroughOf(document).unanswered },
    {
      setting: 'knowledge.levels',
      value: document.knowledge?.levels === undefined ? 'owner default' : document.knowledge.levels.join(',') || 'none',
    },
    { setting: 'knowledge.elevation.passphrase', value: elevationOf(document).passphrase },
    { setting: 'knowledge.elevation.internal_call', value: elevationOf(document).internal_call },
    { setting: 'memory.mention_first', value: mentionFirstOf(document) },
    ...Object.entries(recallOf(document)).map(([key, value]) => ({ setting: `memory.${key}`, value })),
    { setting: 'talk.model', value: talkModelOf(document) },
    { setting: 'brain.mode', value: brainOf(document).mode ?? 'default' },
    { setting: 'brain.model', value: brainOf(document).model ?? 'default' },
    { setting: 'brain.timeout_ms', value: brainOf(document).timeout_ms },
    { setting: 'brain.max_thoughts', value: brainOf(document).max_thoughts },
    { setting: 'judge.model', value: judgeModelOf(document) ?? 'off' },
    ...Object.entries(researchOf(document)).map(([key, value]) => ({ setting: `research.${key}`, value })),
    { setting: 'screen.spend_cents', value: screenOf(document).spend_cents },
    { setting: 'screen.ask_after_stop', value: screenOf(document).ask_after_stop },
    { setting: 'screen.lookup.auto', value: screenOf(document).lookup_auto },
    ...improveRows(document),
    ...Object.entries(textLimitsOf(document)).map(([key, value]) => ({ setting: `text.${key}`, value })),
    // Each connected text channel: its adapter id and audience; its settings are shown by `channels list`.
    ...(document.channels ?? []).map((entry) => ({
      setting: `channels.${connectionKey(entry)}`,
      value: entry.audience,
    })),
    // What each connection may do on its own (PANT-2940), and what holds it at observe-only now.
    ...(document.channels ?? []).map((entry) => {
      const stored = storedAutonomy(entry);
      const now = effectiveAutonomy(entry, respondingOf(document));
      return {
        setting: `autonomy.${connectionKey(entry)}`,
        value:
          now.heldBy === undefined
            ? stored
            : `${stored} (observe_only until ${
                now.heldBy === 'operator_only'
                  ? 'the channel serves guests'
                  : 'level is responding and response_rules.may_respond is true'
              })`,
      };
    }),
    { setting: 'calls.opening_line', value: openingOf(document) ?? 'default' },
    { setting: 'calls.person_answer', value: personLineOf(document) ?? 'default' },
    ...meetingRows(document),
    ...bookingRows(document),
    ...sellersRows(document),
    ...houseRulesRows(document),
    ...speechRows(document),
    ...roomSoundRows(document),
    { setting: 'chattiness', value: chattinessShown(document, character) },
    ...personaRows(document),
    ...contextAskRows(document),
    { setting: 'character.name', value: character ? character.manifest.name : 'none' },
    ...(character
      ? [{ setting: 'character.source', value: `${character.source.adapter} (${character.source.source})` }]
      : []),
  ];
  const capabilities = [...new Set([...registry.capabilities, ...Object.keys(document.adapters)])];
  const adapters = capabilities.map((capability) => {
    if (capability === SECRETS_CAPABILITY) return { capability, adapter: SECRETS_LOCAL_ID, settings: 'fixed' };
    const choice = document.adapters[capability] ?? null;
    return choice === null
      ? { capability, adapter: null, settings: '-' }
      : { capability, adapter: choice.id, settings: shownAdapterSettings(choice.settings) };
  });
  return { receptionist, revision: stored.revision, settings, adapters };
}

/** Turns a failure the operator can fix into a reason; anything else is rethrown. */
async function guarded<T>(run: () => Promise<T>): Promise<T | { ok: false; reason: string }> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SettingsError) return { ok: false, reason: error.message };
    if (error instanceof StoreOpenError) return { ok: false, reason: error.reason };
    if (error instanceof MigrationError) return { ok: false, reason: error.message };
    throw error;
  }
}

/** Runs `run` on a registered receptionist's own file and closes it again. */
async function withReceptionist<T>(home: HomePath, slug: Slug, run: (store: ReceptionistStore) => Promise<T>) {
  const registry = await openInstalledRegistry(home);
  try {
    const store = await openReceptionistStore(home, slug, registry);
    try {
      return await run(store);
    } finally {
      await store.close();
    }
  } finally {
    await registry.close();
  }
}

/** The stored settings of one registered receptionist, or why they cannot be read. */
export function receptionistSettings(
  home: HomePath,
  slug: Slug,
): Promise<{ ok: true; settings: StoredSettings } | { ok: false; reason: string }> {
  return guarded(() =>
    withReceptionist(home, slug, async (store) => ({ ok: true as const, settings: await readSettings(store) })),
  );
}

/** A confirmed change: a person or --yes on the CLI, or the exact confirmation text over the API or MCP. */
const confirmedOn = (by: ChangeBy): boolean => by.confirmedVia !== undefined || by.typedConfirmation === true;

const needsConfirmation = (what: string): SettingsError =>
  new SettingsError(`${what} needs a confirmation from a person or --yes; nothing changed.`);

/** Names the settings an adapter refused, never their values. */
const refusedSettings = (adapterId: string, error: { issues: readonly { path: readonly PropertyKey[] }[] }): string => {
  const fields = [...new Set(error.issues.map((issue) => issue.path.join('.') || '(settings)'))];
  return `${adapterId} does not accept these settings; missing or not valid: ${fields.join(', ')}.`;
};

const needsAPerson = (key: string): SettingsError =>
  new SettingsError(`changing ${key} needs a person to confirm it in an interactive terminal; nothing changed.`);

const isPerson = (by: Pick<ChangeBy, 'via' | 'confirmedVia'>): boolean =>
  by.via === 'cli' && by.confirmedVia === 'prompt';

/** Whether this answer to which events are invitations may be stored by whoever runs the wizard; asked before anything is. */
export async function invitationsNeedAPerson(
  home: HomePath,
  slug: Slug,
  choice: InvitationsChoice | undefined,
  by: ChangeBy,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const read = await receptionistSettings(home, slug);
  if (!read.ok) return read;
  const [first] = withInvitations(read.settings.document, choice).changed;
  if (first === undefined || isPerson(by)) return { ok: true };
  // Said in full, so that an answers file run with --yes knows what to do next (PANT-3220).
  const next =
    by.via === 'cli'
      ? ` Run the same command without --yes and confirm at the prompt, or leave ${first.key} out of the answers to keep it as it is.`
      : '';
  return { ok: false, reason: `${needsAPerson(first.key).message}${next}` };
}

export interface SettingsCore {
  /** The adapter registry of this build, from the composition root. */
  registry: Registry;
  /** The OS account recorded with a change. Test seam; production reads it from the OS. */
  osUser?: () => string;
}

/** A change of one receptionist's document: what to store and the audit row, or rows, that record it. */
interface Change {
  setting: string;
  next: SettingsDocument;
  audit: (by: { receptionistId: string }) => AuditRow | AuditRow[];
  /** Written in the same transaction, for what the receptionist's file holds beside its settings. */
  also?: (tx: Store) => Promise<unknown>;
}

export interface SettingsService
  extends SettingsServices,
    ChannelSettings,
    JoinerSettings,
    YourCalendarSettings,
    AnswerRuleSettings,
    ForwardTargetSettings,
    AnswersForSettings {}

/** The functions behind the `settings` operations. */
export function createSettingsServices(core: SettingsCore): SettingsService {
  const { registry } = core;
  const osUser = core.osUser ?? osUserName;

  /** The typed columns that say who made a change. */
  const madeBy = (by: ChangeBy, confirmed: boolean) => ({
    actor: by.actor,
    surface: by.via,
    via: by.via,
    osUser: osUser(),
    ...(confirmed && by.confirmedVia ? { confirmedVia: by.confirmedVia } : {}),
    ...(by.client ? { client: by.client } : {}),
    ...(by.tokenId ? { tokenId: by.tokenId } : {}),
  });

  /** Applies one change in one transaction: seed if needed, validate, store, bump, audit. */
  const apply = (
    home: HomePath,
    slug: Slug,
    plan: (current: SettingsDocument) => Change | { setting: string; next: null },
  ): Promise<SettingsChangeResult> =>
    guarded(() =>
      withReceptionist(home, slug, (store) =>
        store.transaction(async (tx): Promise<SettingsChangeResult> => {
          // A receptionist that predates settings gets its defaults first, audited as seeded.
          await seedIn(tx, { receptionistId: store.receptionistId, capabilities: registry.capabilities });
          const current = await readSettings(tx);
          const change = plan(current.document);
          if (change.next === null) {
            return {
              ok: true,
              receptionist: slug,
              setting: change.setting,
              changed: false,
              revision: current.revision,
            };
          }
          // The whole document is checked against the schema here; the one adapter a change names
          // was checked against the registry by its plan. Nothing is written when either fails.
          if (change.setting === 'knowledge.levels' || change.setting === 'persona.audience') {
            const system = await openInstalledRegistry(home);
            try {
              const levels = catalogue((await system.installSettings()).knowledge_levels);
              if (change.next.knowledge?.levels?.some((id) => !levels.some((l) => l.id === id)))
                throw new SettingsError('Unknown knowledge level. Check settings install show.');
              // The reader keeps the wall whatever is granted; refusing here says so before anyone relies on it.
              const internal = personaOf(change.next).audience === 'outside' ? internalGrants(change.next, levels) : [];
              if (internal.length > 0)
                throw new SettingsError(
                  `An outside persona reads no internal knowledge level (${internal.join(', ')}). Withdraw those levels with cardea settings set ${slug} knowledge.levels, or make it an inside persona.`,
                );
            } finally {
              await system.close();
            }
          }
          const revision = await writeSettings(tx, change.next);
          await change.also?.(tx);
          for (const row of [change.audit({ receptionistId: store.receptionistId })].flat()) await writeAudit(tx, row);
          return { ok: true, receptionist: slug, setting: change.setting, changed: true, revision };
        }),
      ),
    );

  return {
    showSettings: (home, slug) =>
      guarded(() =>
        withReceptionist(home, slug, async (store) => ({
          ok: true as const,
          ...view(slug, await readSettings(store), registry, readInstalledCharacter(home, slug)),
          knowledge_entries: await store.all<{ id: string; level: string }>(`select substr(id,4) id,
          coalesce(json_extract(props_json,'$.level'),case visibility when 'public' then 'public' else 'private' end) level
          from kg_nodes where id glob 'kn-*' and kind in ('info','offer','faq','policy') and provenance='operator' order by id`),
        })),
      ),

    setSetting: (home, { slug, key, value }, by) =>
      apply(home, slug, (current) => {
        const channelHoldId =
          isRepliesHoldKey(key) && key !== 'replies.hold' ? key.slice('replies.hold.'.length) : undefined;
        const autonomyOf = autonomyConnectionOf(key);
        const settable: Settable<any> | undefined =
          autonomyOf !== undefined
            ? autonomySetting(autonomyOf, slug)
            : channelHoldId !== undefined
              ? {
                  allowed: 'on or off (or true or false)',
                  parse: (raw: string) => {
                    const v = raw.trim().toLowerCase();
                    if (v === 'on' || v === 'true') return true;
                    if (v === 'off' || v === 'false') return false;
                    return INVALID;
                  },
                  read: (document: SettingsDocument) => {
                    const entry = (document.channels ?? []).find((c) => c.id === channelHoldId);
                    if (entry === undefined) throw new SettingsError(`${channelHoldId} is not connected to ${slug}`);
                    return effectiveRepliesHold(entry, document);
                  },
                  write: (document: SettingsDocument, nextVal: boolean) => ({
                    ...document,
                    channels: (document.channels ?? []).map((c) =>
                      c.id === channelHoldId ? { ...c, replies_hold: nextVal } : c,
                    ),
                  }),
                  raises: (from: boolean, to: boolean) => from && !to,
                }
              : Object.hasOwn(SETTABLE, key)
                ? SETTABLE[key]
                : undefined;
        if (key === 'meetings.joiners') {
          throw new SettingsError(
            'meetings.joiners is not a setting to type: a joiner is added with its own questions and secrets, by the operation meetings.joiners.add',
          );
        }
        if (key === 'meetings.your_calendars') {
          throw new SettingsError(
            'meetings.your_calendars is not a setting to type: choose the calendars on the Meetings page, or with the operation meetings.yours.choose',
          );
        }
        if (key === 'meetings.notes_calendars') {
          throw new SettingsError(
            'meetings.notes_calendars is not a setting to type: switch "Take notes in my meetings" on the Meetings page, or with the operation meetings.yours.notes',
          );
        }
        if (settable === undefined) {
          // The key is echoed only when it has the shape of a key; anything else may be a value typed by mistake.
          const named = SETTING_KEY.test(key) ? key : 'that';
          throw new SettingsError(
            `${named} is not a setting that can be set; choose one of: ${Object.keys(SETTABLE).join(', ')}`,
          );
        }
        // A protected key is refused before its value is read: no script, API or MCP call changes it.
        const isProtected =
          (protectedBlockOf(key) !== undefined && !isQuieter(key, value)) ||
          isRepliesHoldOff(key, value) ||
          isHumanReviewOff(key, value) ||
          isCoverOn(key, value);
        if (isProtected && !(by.via === 'cli' && by.confirmedVia === 'prompt')) throw needsAPerson(key);
        const to: unknown = settable.parse(value, current);
        if (to === INVALID) {
          const allowed = typeof settable.allowed === 'function' ? settable.allowed(current) : settable.allowed;
          throw new SettingsError(`${key} must be ${allowed}`);
        }
        const from: unknown = settable.read(current);
        if (JSON.stringify(from) === JSON.stringify(to)) return { setting: key, next: null };
        const raised = settable.raises?.(from, to) === true;
        // Letting it respond, and a connection doing more on its own (PANT-2940), need a person at the terminal.
        if (
          raised &&
          (key === 'response_rules.may_respond' || key === 'contacts_sink.auto_send' || autonomyOf !== undefined) &&
          !(by.via === 'cli' && by.confirmedVia === 'prompt')
        ) {
          throw needsAPerson(key);
        }
        if (raised && by.confirmedVia === undefined)
          throw needsConfirmation(`${isKeepPeriod(key) ? 'shortening' : 'raising'} ${key}`);
        const next = settable.write(current, to);
        const { audited } = settable;
        const values = audited
          ? { from: audited.value(current), to: audited.value(next) }
          : recordsValue(key)
            ? { from: auditValue(from), to: auditValue(to) }
            : {};
        return {
          setting: key,
          next,
          audit: ({ receptionistId }) => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, raised || isProtected),
            key: audited?.key ?? key,
            ...values,
          }),
        };
      }),

    setAdapter: (home, { slug, capability, adapter: adapterId, settings, invitations, booking }, by) =>
      apply(home, slug, (current) => {
        const setting = `adapters.${capability}`;
        if (!registry.capabilities.includes(capability)) {
          throw new SettingsError(`that is not a capability; choose one of: ${registry.capabilities.join(', ')}`);
        }
        if (capability === SECRETS_CAPABILITY) {
          throw new SettingsError(`${SECRETS_CAPABILITY} is always ${SECRETS_LOCAL_ID}; no setting changes it`);
        }
        let next: AdapterChoice | null = null;
        if (adapterId !== null) {
          // Planned and not built yet: refused with its ticket, whatever the capability (PANT-3021).
          const planned = plannedRefusal(adapterId);
          if (planned !== undefined) throw new SettingsError(planned);
          if (capability === HOST_CAPABILITY)
            throw new SettingsError('Choose a server for the install under Where it runs.');
          const adapter = ADAPTER_ID.test(adapterId) ? registry.get(adapterId) : undefined;
          if (adapter === undefined || adapter.capability !== capability) {
            const named = ADAPTER_ID.test(adapterId) ? adapterId : 'that';
            throw new SettingsError(`${named} is not a ${capability} adapter; run cardea adapters list`);
          }
          if (joinsByLinkOnly(adapter.id)) {
            throw new SettingsError(
              `${adapter.id} only joins meetings; add it with cardea meetings joiners add ${slug} ${adapter.id}`,
            );
          }
          const parsed = adapter.settingsSchema.safeParse(settings ?? {});
          if (!parsed.success) {
            throw new SettingsError(`${refusedSettings(adapter.id, parsed.error)} The setup wizard asks for them.`);
          }
          next = { id: adapter.id, settings: parsed.data as Record<string, unknown> };
        }
        const before = current.adapters[capability] ?? null;
        const invites = withInvitations(current, invitations);
        const sameAdapter = JSON.stringify(before) === JSON.stringify(next);
        const bookingKeys = booking
          ? (Object.keys(booking) as (keyof typeof booking)[]).filter((key) => booking[key] !== bookingOf(current)[key])
          : [];
        if (booking && (!isPerson(by) || capability !== BOOKING_CAPABILITY)) throw needsAPerson('booking.event_type');
        if (sameAdapter && invites.changed.length === 0 && !bookingKeys.length) return { setting, next: null };
        const [first] = invites.changed;
        if (first !== undefined && !isPerson(by)) throw needsAPerson(first.key);
        // Replacing an adapter leaves its data behind (B5.15): a person or --yes must have agreed.
        const replaces = before !== null && before.id !== next?.id;
        if (replaces && by.confirmedVia === undefined) throw needsConfirmation(`changing the ${capability} adapter`);
        return {
          setting,
          next: {
            ...invites.document,
            ...(booking ? { booking: keptBooking(current.booking, booking, replaces) } : {}),
            adapters: { ...current.adapters, [capability]: next },
          },
          audit: ({ receptionistId }): AuditRow[] => [
            ...(sameAdapter
              ? []
              : [
                  {
                    kind: ADAPTER_CHANGED as typeof ADAPTER_CHANGED,
                    receptionistId,
                    ...madeBy(by, true),
                    capability,
                    from: before?.id ?? NO_ADAPTER,
                    to: next?.id ?? NO_ADAPTER,
                  },
                ]),
            ...bookingKeys.map((key) => ({
              kind: SETTINGS_CHANGED as typeof SETTINGS_CHANGED,
              receptionistId,
              ...madeBy(by, true),
              key: `booking.${key}`,
            })),
            ...invites.changed.map((changed) => ({
              kind: SETTINGS_CHANGED as typeof SETTINGS_CHANGED,
              receptionistId,
              ...madeBy(by, true),
              ...changed,
            })),
          ],
        };
      }),

    setChannel: (home, { slug, adapter: adapterId, account, change }, by) =>
      apply(home, slug, (current) => {
        const validAccount = account === undefined || ACCOUNT_LABEL.test(account);
        const key = connectionKey({ id: adapterId, account });
        const named = ADAPTER_ID.test(adapterId) && validAccount ? key : 'that';
        const setting = `channels.${named}`;
        const byPerson = by.via === 'cli' && by.confirmedVia === 'prompt';
        const channels: readonly ChannelEntry[] = current.channels ?? [];
        const index = channels.findIndex((entry) => connectionKey(entry) === key);
        const entry = index === -1 ? undefined : channels[index];
        const audited =
          (key: string, from: string, to: string, confirmed: boolean) =>
          ({ receptionistId }: { receptionistId: string }): AuditRow => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, confirmed),
            key,
            from,
            to,
          });

        if (change.kind === 'connect') {
          if (!byPerson) throw needsAPerson('channels');
          if (entry !== undefined) {
            throw new SettingsError(`${named} is already connected; disconnect it first to connect it again`);
          }
          if (channels.length >= CHANNELS_MAX) {
            throw new SettingsError(`a receptionist has at most ${CHANNELS_MAX} connected channels`);
          }
          if (!validAccount) throw new SettingsError('an account label is lower case letters and digits, like work');
          const added: ChannelEntry = {
            id: adapterId,
            ...(account === undefined ? {} : { account }),
            settings: change.settings,
            audience: 'operator_only',
            ...(defaultRepliesHold(adapterId) ? { replies_hold: true } : {}),
          };
          const problem = channelProblem(added, registry);
          if (problem !== undefined) {
            throw new SettingsError(
              registry.get(adapterId) === undefined
                ? `${named} is not a channel adapter; run cardea adapters list`
                : problem,
            );
          }
          const parsed = registry.get(adapterId)?.settingsSchema.parse(change.settings) as Record<string, unknown>;
          return {
            setting,
            next: { ...current, channels: [...channels, { ...added, settings: parsed }] },
            audit: audited('channels', NO_ADAPTER, key, true),
          };
        }

        if (entry === undefined) throw new SettingsError(`${named} is not connected to ${slug}`);

        if (change.kind === 'audience') {
          if (entry.audience === change.audience) return { setting: `${setting}.audience`, next: null };
          const widens = change.audience === 'guests';
          if (widens && !byPerson) throw needsAPerson('channels.audience');
          if (!widens && !confirmedOn(by)) throw needsConfirmation(`narrowing ${named} to operator_only`);
          const updated = channels.map((item, at) => (at === index ? { ...item, audience: change.audience } : item));
          return {
            setting: `${setting}.audience`,
            next: { ...current, channels: updated },
            audit: audited('channels.audience', entry.audience, change.audience, true),
          };
        }

        if (!confirmedOn(by)) throw needsConfirmation(`disconnecting ${named}`);
        return {
          setting,
          next: { ...current, channels: channels.filter((_, at) => at !== index) },
          audit: audited('channels', key, NO_ADAPTER, true),
        };
      }),

    setJoiner: (home, { slug, adapter: adapterId, change }, by) =>
      apply(home, slug, (current) => {
        const named = ADAPTER_ID.test(adapterId) ? adapterId : 'that';
        const setting = 'meetings.joiners';
        const joiners = meetingsOf(current).joiners;
        const held = joiners.some((joiner) => joiner.id === adapterId);
        const changed = (next: readonly AdapterChoice[], from: string, to: string): Change => ({
          setting,
          next: withMeetings(current, { joiners: [...next] }),
          audit: ({ receptionistId }) => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, true),
            key: setting,
            from,
            to,
          }),
        });
        if (change.kind === 'remove') {
          if (!held) throw new SettingsError(`${named} is not a meeting joiner of ${slug}`);
          if (!confirmedOn(by)) throw needsConfirmation(`removing ${named}`);
          return changed(
            joiners.filter((joiner) => joiner.id !== adapterId),
            adapterId,
            NO_ADAPTER,
          );
        }
        if (!(by.via === 'cli' && by.confirmedVia === 'prompt')) throw needsAPerson(setting);
        if (held) throw new SettingsError(`${named} is already a joiner of ${slug}; remove it first to add it again`);
        if (joiners.length >= JOINERS_MAX) {
          throw new SettingsError(`a receptionist has at most ${JOINERS_MAX} meeting joiners`);
        }
        const adapter = registry.get(adapterId);
        // One that joins, or one that fetches the meeting service's own transcript afterwards (PANT-4312).
        if (adapter === undefined || !(isChannel(adapter) || adapter.capability === MEETING_TRANSCRIPT_CAPABILITY)) {
          throw new SettingsError(`${named} is not a channel adapter; run cardea adapters list`);
        }
        const parsed = adapter.settingsSchema.safeParse(change.settings);
        if (!parsed.success) throw new SettingsError(refusedSettings(adapter.id, parsed.error));
        const added = { id: adapterId, settings: parsed.data as Record<string, unknown> };
        return changed([...joiners, added], NO_ADAPTER, adapterId);
      }),

    setYourCalendars: (home, { slug, calendars }, by) =>
      apply(home, slug, (current) => {
        const setting = 'meetings.your_calendars';
        const before = meetingsOf(current).your_calendars;
        if (before.length === calendars.length && calendars.every((id) => before.includes(id)))
          return { setting, next: null };
        if (!confirmedOn(by)) throw needsConfirmation('changing which of your calendars are shown');
        return {
          setting,
          next: withMeetings(current, { your_calendars: [...calendars] }),
          audit: ({ receptionistId }) => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, true),
            key: setting,
            from: String(before.length),
            to: String(calendars.length),
          }),
        };
      }),

    setNotesCalendars: (home, { slug, calendars, perDay }, by) =>
      apply(home, slug, (current) => {
        const setting = 'meetings.notes_calendars';
        const { notes_calendars: before, max_joins_per_day: perDayBefore } = meetingsOf(current);
        const numberKey = 'max_joins_per_day';
        const number = perDay ?? perDayBefore;
        const { min, max } = MEETING_NUMBERS[numberKey];
        if (!Number.isInteger(number) || number < min || number > max) {
          throw new SettingsError(`meetings.${numberKey} must be a whole number from ${min} to ${max}`);
        }
        const sameCalendars = before.length === calendars.length && calendars.every((id) => before.includes(id));
        if (sameCalendars && number === perDayBefore) return { setting, next: null };
        if (widensNotes({ calendars: before, perDay: perDayBefore }, { calendars, perDay: number }) && !isPerson(by)) {
          throw needsAPerson(setting);
        }
        if (!confirmedOn(by)) throw needsConfirmation('changing in which of your meetings notes are taken');
        return {
          setting,
          next: withMeetings(current, {
            notes_calendars: [...calendars],
            ...(number === perDayBefore ? {} : { [numberKey]: number }),
          }),
          audit: ({ receptionistId }) => {
            const row = (key: string, from: string, to: string): AuditRow => ({
              kind: SETTINGS_CHANGED,
              receptionistId,
              ...madeBy(by, true),
              key,
              from,
              to,
            });
            return [
              ...(sameCalendars ? [] : [row(setting, String(before.length), String(calendars.length))]),
              ...(number === perDayBefore ? [] : [row(`meetings.${numberKey}`, String(perDayBefore), String(number))]),
            ];
          },
        };
      }),

    showForwardTargets: (home, slug) =>
      guarded(() =>
        withReceptionist(home, slug, async (store) => ({
          ok: true as const,
          targets: storedTargets((await readSettings(store)).document),
        })),
      ),

    async setAnswersFor(home, { slug, brand }, by) {
      const setting = 'answers_for';
      if (!isPerson(by)) return { ok: false, reason: needsAPerson(setting).message };
      const registryRow = await openInstalledRegistry(home);
      try {
        const row = await registryRow.getReceptionist(slug);
        if (row === undefined) return { ok: false, reason: `There is no receptionist ${slug}.` };
        const name = spokenName(brand).slice(0, SCREENING_CAPS.receptionistName).trim();
        const result = await apply(home, slug, (current) => {
          if (row.brand === brand) return { setting, next: null };
          const { receptionistName: held, personal: _before, greeting, ...screening } = screeningOf(current);
          const before = typeof held === 'string' ? held : '';
          // The usual first line is kept as the usual one, under the new name; a written one stays as written.
          const usual =
            greeting === teamGreeting(before)
              ? { greeting: teamGreeting(name) }
              : typeof greeting !== 'string' || greeting === defaultGreeting(before)
                ? {}
                : { greeting };
          return {
            setting,
            next:
              held === undefined
                ? current
                : ({
                    ...current,
                    response_rules: {
                      ...current.response_rules,
                      screening: {
                        ...screening,
                        receptionistName: name,
                        ...(isPersonal(brand) ? { personal: true } : {}),
                        ...usual,
                      },
                    },
                  } as SettingsDocument),
            also: (tx) => tx.run('update profile set brand = ? where singleton = 1', [brand]),
            audit: ({ receptionistId }) => ({
              kind: SETTINGS_CHANGED,
              receptionistId,
              ...madeBy(by, true),
              key: setting,
            }),
          };
        });
        // Last: a crash before this leaves the old name here, and the same change then finishes the rest.
        if (result.ok && result.changed) await registryRow.setBrand(row.id, brand);
        return result;
      } finally {
        await registryRow.close();
      }
    },

    setForwardTargets: (home, { slug, targets }, by) =>
      apply(home, slug, (current) => {
        const before = storedTargets(current);
        const plan = plannedTargets(targets, before);
        if (!plan.ok) throw new SettingsError(plan.reason);
        if (JSON.stringify(before) === JSON.stringify(plan.targets))
          return { setting: FORWARD_TARGETS_SETTING, next: null };
        if (!isPerson(by)) throw needsAPerson(FORWARD_TARGETS_SETTING);
        const { forwardTargets: _before, ...screening } = screeningOf(current) as Record<string, unknown>;
        // Every check of the screening settings applies here too: labels without a number, valid numbers.
        const { forwardTargets } = parseScreeningConfig({
          receptionistName: screeningOf(current).receptionistName ?? slug,
          forwardTargets: plan.targets,
        });
        return {
          setting: FORWARD_TARGETS_SETTING,
          next: {
            ...current,
            response_rules: { ...current.response_rules, screening: { ...screening, forwardTargets } },
          } as SettingsDocument,
          // The row says that the list changed and never which numbers.
          audit: ({ receptionistId }) => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, true),
            key: FORWARD_TARGETS_SETTING,
          }),
        };
      }),

    showAnswerRules: (home, slug) =>
      guarded(() =>
        withReceptionist(home, slug, async (store) => {
          const { document, revision } = await readSettings(store);
          const { may_respond } = document.response_rules;
          const answers = answerRulesOf(document.response_rules) ?? null;
          const accounts = accountRulesOf(document.response_rules) ?? null;
          const accounts_note = accounts?.min_assurance === 'verified' ? VERIFIED_FLOOR_NOTE : null;
          return {
            ok: true as const,
            receptionist: slug,
            revision,
            level: document.level,
            may_respond,
            answering: document.type !== 'incoming-calls' && isAnswering(document),
            answers,
            accounts,
            accounts_note,
          };
        }),
      ),

    previewAnswerRules: (home, { slug, change }) =>
      guarded(() =>
        withReceptionist(home, slug, async (store) => {
          const { document } = await readSettings(store);
          if (document.type === 'incoming-calls') {
            throw new SettingsError(
              `incoming-calls receptionists cannot answer questions from knowledge; change the type first: cardea settings set ${slug} type full`,
            );
          }
          const before = answerRulesOf(document.response_rules);
          return { ok: true as const, widens: widenedAnswers(before, changedAnswerRules(before, change)) };
        }),
      ),

    setAnswerRules: (home, { slug, change }, by) =>
      apply(home, slug, (current) => {
        if (current.type === 'incoming-calls') {
          throw new SettingsError(
            `incoming-calls receptionists cannot answer questions from knowledge; change the type first: cardea settings set ${slug} type full`,
          );
        }
        const before = answerRulesOf(current.response_rules);
        const after = changedAnswerRules(before, change);
        if (JSON.stringify(before) === JSON.stringify(after)) return { setting: ANSWERS_SETTING, next: null };
        // Decided on what is stored now, inside the transaction, whatever the approval saw before.
        const widens = widenedAnswers(before, after).length > 0;
        if (widens && !(by.via === 'cli' && by.confirmedVia === 'prompt')) throw needsAPerson(ANSWERS_SETTING);
        if (!confirmedOn(by)) throw needsConfirmation(`changing ${ANSWERS_SETTING}`);
        return {
          setting: ANSWERS_SETTING,
          next: { ...current, response_rules: { ...current.response_rules, [ANSWERS_BLOCK]: after } },
          audit: ({ receptionistId }) => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, true),
            key: ANSWERS_SETTING,
          }),
        };
      }),

    previewAccountRules: (home, { slug, change }) =>
      guarded(() =>
        withReceptionist(home, slug, async (store) => {
          const { document } = await readSettings(store);
          if (document.type !== 'internal-call-centre') {
            throw new SettingsError(
              `only internal-call-centre receptionists use account rules; change the type first: cardea settings set ${slug} type internal-call-centre`,
            );
          }
          const before = accountRulesOf(document.response_rules);
          const after = changedAccountRules(before, change);
          const parsed = AccountRulesSchema.safeParse(after);
          if (!parsed.success) throw new SettingsError(describeIssues(parsed.error));
          return { ok: true as const, widens: widenedAccounts(before, parsed.data) };
        }),
      ),

    setAccountRules: (home, { slug, change }, by) =>
      apply(home, slug, (current) => {
        if (current.type !== 'internal-call-centre') {
          throw new SettingsError(
            `only internal-call-centre receptionists use account rules; change the type first: cardea settings set ${slug} type internal-call-centre`,
          );
        }
        const ACCOUNTS_SETTING = `response_rules.${ACCOUNTS_BLOCK}`;
        const before = accountRulesOf(current.response_rules);
        const after = changedAccountRules(before, change);
        const parsed = AccountRulesSchema.safeParse(after);
        if (!parsed.success) throw new SettingsError(describeIssues(parsed.error));
        if (JSON.stringify(before) === JSON.stringify(parsed.data)) return { setting: ACCOUNTS_SETTING, next: null };
        const widens = widenedAccounts(before, parsed.data).length > 0;
        if (widens && !(by.via === 'cli' && by.confirmedVia === 'prompt')) throw needsAPerson(ACCOUNTS_SETTING);
        if (!confirmedOn(by)) throw needsConfirmation(`changing ${ACCOUNTS_SETTING}`);
        return {
          setting: ACCOUNTS_SETTING,
          next: { ...current, response_rules: { ...current.response_rules, [ACCOUNTS_BLOCK]: parsed.data } },
          audit: ({ receptionistId }) => ({
            kind: SETTINGS_CHANGED,
            receptionistId,
            ...madeBy(by, true),
            key: ACCOUNTS_SETTING,
          }),
        };
      }),

    showInstallSettings: (home) =>
      guarded(async () => {
        const system = await openInstalledRegistry(home);
        try {
          const document = await readInstallDocument(system);
          const stored = await system.installSettings();
          return {
            ok: true as const,
            public_base_url: document.public_base_url ?? null,
            knowledge_levels: [...catalogue(stored.knowledge_levels)],
            approvals_wait_minutes: approvalWaitMinutes(stored['approvals.wait_minutes']),
          };
        } finally {
          await system.close();
        }
      }),

    setInstallSetting: (home, input, by) =>
      guarded(async () => {
        const { key, value } = parseInstallSetting(input.key, input.value);
        const system = await openInstalledRegistry(home);
        try {
          if (key === 'knowledge_levels') {
            if (by.via !== 'cli' || by.confirmedVia !== 'prompt') throw needsAPerson(key);
            if (!preservesLevels(catalogue((await system.installSettings()).knowledge_levels), catalogue(value)))
              throw new SettingsError('Existing levels can only be renamed.');
          }
          if (key === 'storage_folder') {
            try {
              claimFolder(value, system.instanceId);
            } catch {
              throw new SettingsError(
                'Storage folder unavailable or owned by another install. Choose a dedicated empty folder.',
              );
            }
          }
          const changed = await system.setInstallSetting(key, value, { surface: by.via, osUser: osUser() });
          // The guides this process shows use the new sign-up links at once (PANT-3528).
          if (key.startsWith('sign_up.')) useSignUpChoice(signUpChoiceOf(await system.installSettings()));
          return { ok: true as const, setting: key, changed };
        } finally {
          await system.close();
        }
      }),
  };
}

/** For a slug: the adapter of every capability and the settings revision. */
export interface ChosenAdapters {
  revision: number;
  adapters: Record<string, AdapterChoice | null>;
}

/**
 * The service-level chooser. It reads the receptionist's own file on every call, so a change made
 * by another process (the CLI) is seen by the next request, with a new revision (B5.5).
 */
export interface SettingsChooser {
  forReceptionist(slug: string): Promise<ChosenAdapters>;
  /** The shape the resolver takes as `choose`: null for a scope that is not a receptionist or has no adapter. */
  choose(scopeId: string, capability: string): Promise<ResolverChoice | null>;
  close(): Promise<void>;
}

export function createSettingsChooser(home: HomePath): SettingsChooser {
  let opened: Promise<{ system: SystemStore; stores: ReceptionistStores }> | undefined;
  const open = () => {
    opened ??= openInstalledRegistry(home).then((system) => ({ system, stores: new ReceptionistStores(home, system) }));
    opened.catch(() => {
      opened = undefined;
    });
    return opened;
  };

  const forReceptionist = async (slug: string): Promise<ChosenAdapters> => {
    const parsed = parseSlug(slug);
    if (!parsed.ok) throw new SettingsError(parsed.reason);
    const store = await (await open()).stores.get(parsed.slug);
    const { document, revision } = await readSettings(store);
    return { revision, adapters: document.adapters };
  };

  return {
    forReceptionist,
    async choose(scopeId, capability) {
      if (!parseSlug(scopeId).ok) return null;
      const { revision, adapters } = await forReceptionist(scopeId);
      const choice = adapters[capability] ?? null;
      return choice === null ? null : { adapterId: choice.id, settings: choice.settings, revision };
    },
    async close() {
      const current = opened;
      opened = undefined;
      if (current === undefined) return;
      const { system, stores } = await current;
      await stores.closeAll();
      await system.close();
    },
  };
}

export interface SettingsCheckResult {
  ready: Slug[];
  blocked: { slug: Slug; lastError: string }[];
}

/** The `last_error` prefix of a receptionist blocked by its stored settings. */
export const SETTINGS_INVALID = 'settings_invalid';

/**
 * The start check (B5.6): a receptionist whose stored settings are not valid, or name an adapter
 * this build does not have, is set to `blocked` with a path-free `last_error`; every other
 * receptionist is left as it is, and one blocked by an earlier check is set back to `ready`.
 */
export async function checkStoredSettings(home: HomePath, registry: Registry): Promise<SettingsCheckResult> {
  const system = await openInstalledRegistry(home);
  const stores = new ReceptionistStores(home, system);
  const result: SettingsCheckResult = { ready: [], blocked: [] };
  try {
    for (const row of await system.listReceptionists()) {
      // It moved to another install: checking its settings here must not change why it does not answer.
      if (row.lastError === MOVED_AWAY) continue;
      let problem: string | undefined;
      try {
        problem = settingsProblem((await readSettings(await stores.get(row.slug))).document, registry);
        if (problem !== undefined) problem = `${SETTINGS_INVALID}: ${problem}`;
      } catch (error) {
        problem = error instanceof SettingsError ? `${SETTINGS_INVALID}: document` : describeOpenFailure(error);
      }
      if (problem === undefined) {
        if (row.state === 'blocked' && row.lastError?.startsWith(SETTINGS_INVALID)) {
          await system.setReceptionistState(row.id, 'ready', null);
        }
        if (row.state === 'ready' || row.lastError?.startsWith(SETTINGS_INVALID)) result.ready.push(row.slug);
      } else {
        await system.setReceptionistState(row.id, 'blocked', problem);
        result.blocked.push({ slug: row.slug, lastError: problem });
      }
    }
  } finally {
    await stores.closeAll();
    await system.close();
  }
  return result;
}

/**
 * The booking settings after a booking adapter is chosen: the old adapter's event type is not kept for a new
 * adapter that names none (PANT-3418), so a Google calendar uses its own meeting type, not a Cal.com event id.
 */
function keptBooking<T extends { event_type?: string }>(
  current: T | undefined,
  booking: { event_type?: string },
  replaces: boolean,
): T {
  const merged = { ...current, ...booking } as T;
  if (!replaces || booking.event_type !== undefined) return merged;
  const { event_type: _dropped, ...rest } = merged;
  return rest as T;
}
