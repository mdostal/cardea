// Joining and leaving meetings in the running service (j3-meetings-store-policy-ops, j3-invite-auto-join,
// meetings plan 4.2, 4.10). A join by hand obeys the limits of the join policy: it is stored only when
// none stops it. An invitation is joined by the receptionist's own calendar loop (meetings-watch.ts).
// Either way the runner walks in with the receptionist's own joiners, and the conversation is held by
// the receptionist's own host, guard, memory and limits, like a phone call. What it writes about one
// meeting, the meeting's states and the conversation's record, goes through one connection.
//
// One receptionist's meetings only (D10): a meeting is left by the slug it was joined under.
import { type ConversationLimits, firstNumberLimits, type LlmAdapter, type Registry } from '@cardea/conversation';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import { type TranslationSettings, TranslationSettingsSchema } from '../adapters/translation/llm/descriptor.js';
import { meetingDuplex } from '../adapters/voice-runtime/gemini-live/meeting.js';
import type { GeminiLiveRuntime } from '../adapters/voice-runtime/gemini-live/runtime.js';
import { liveRuntimeKind } from '../adapters/voice-runtime/live-runtimes.js';
import { greetingForMeeting } from '../assistants/greeting-picks.js';
import { type MeetingAssistantFrom, pickMeetingAssistant } from '../assistants/meeting.js';
import { meetingNamesOf, pairedPresence } from '../assistants/presence.js';
import { googleAccountOf } from '../calendar/google-account.js';
import type { Unheard } from '../calls/gaps.js';
import { meetingSpeakingName } from '../character/meeting-name.js';
import { readInstalledCharacter } from '../character/store.js';
import type { ConversationHost } from '../contracts/channel.js';
import type { LeaveReason, MeetingPlatform } from '../contracts/meeting.js';
import { otherCalendarsOf } from '../contracts/other-calendars.js';
import { emitSafely, forwardReports, runtimeEventSink } from '../events/index.js';
import { untrustedText } from '../events/types.js';
import type { HomePath } from '../home/resolve.js';
import { levelSearchFor } from '../knowledge/public-knowledge.js';
import { MEETING_ACTION, newOpaqueId, writeAudit } from '../log/audit.js';
import { admission, bookedGuest, bookedRoom, type GuestDecision } from '../meetings/admission.js';
import { companyFromAddress, type MeetingAbout, speakableTitle } from '../meetings/behaviour/about.js';
import {
  createMeetingBehaviour,
  lastsAsLong,
  type MeetingBehaviour,
  type ToldInRoom,
} from '../meetings/behaviour/behaviour.js';
import { createOperatorVoice, isOperator, QUIET_NOW_MS } from '../meetings/behaviour/commands.js';
import { meetingLanguages } from '../meetings/behaviour/languages.js';
import { SILENT_MS } from '../meetings/behaviour/leave-rules.js';
import {
  backAgainLine,
  meetingAnnouncement,
  meetingLeavingLine,
  meetingTakeoverLines,
} from '../meetings/behaviour/lines.js';
import { plain } from '../meetings/behaviour/text.js';
import { permissions, type ToolRequest, type ToolResult } from '../meetings/call-tools.js';
import { machineTimeZone } from '../meetings/chat/time.js';
import type { PrivateNoteMode } from '../meetings/companion/delivery.js';
import { type InsideAssistant, insideAssistant } from '../meetings/companion/inside.js';
import { createInsideStep, type InsideStep, type KeptNote, noticeEvents } from '../meetings/companion/notice.js';
import { insideKnowledge, noticeLimitsFor, noticeSources } from '../meetings/companion/notice-sources.js';
import { createOutsideStep, outsideReader } from '../meetings/companion/outside.js';
import { collectCompanion } from '../meetings/companion/record.js';
import { type CompanionReplies, createCompanionReplies } from '../meetings/companion/replies.js';
import { createSpeakUp, type RoomLineEvent, type RoomLineVia, type SpeakUp } from '../meetings/companion/speak-up.js';
import { companionOf, createMeetingCompanionStore, roomOutputOf } from '../meetings/companion/store.js';
import { createCallWall, type InsideOutput, recordWallRefusal } from '../meetings/companion/wall.js';
import { type MeetingSource, meetingContact } from '../meetings/contact.js';
import type { CoverAsk, CoverReply, CoverSay } from '../meetings/cover/ask.js';
import { handBackMeeting } from '../meetings/cover/hand-back.js';
import { attachCoverAsk, waitingForOperator } from '../meetings/cover/live.js';
import { type OperatorPresence, operatorPresence } from '../meetings/cover/presence.js';
import { createMeetingCoverSayStore } from '../meetings/cover/say-store.js';
import { effectiveCover } from '../meetings/cover/settings.js';
import { createMeetingCoverStore } from '../meetings/cover/store.js';
import { coverSummary } from '../meetings/cover/summary.js';
import { deafNotice } from '../meetings/deaf.js';
import { type CallResearch, meetingResearch } from '../meetings/findings.js';
import {
  dialInCountries,
  dialInNotAllowed,
  type JoinerKinds,
  joinerChoices,
  meetingSpeech,
  notSetUp,
  openJoiners,
  transcriptChoices,
} from '../meetings/joiners.js';
import {
  beginRun,
  createLiveTranscript,
  endRun,
  type LiveTranscript,
  noteRunLeaving,
  noteRunListened,
  noteRunSentOn,
  noteRunToldSound,
  type RunPurpose,
  runQuiet,
} from '../meetings/live-transcript.js';
import { type AttachedIntro, attachIntroDrop } from '../meetings/networking/live.js';
import { createMeetingNetworkingStore } from '../meetings/networking/store.js';
import { noGuestNotice } from '../meetings/no-guest.js';
import { isForNotes } from '../meetings/notes-marks.js';
import { uncoveredText } from '../meetings/notes-told.js';
import {
  maybeOperator,
  noteOperatorAnswer,
  noteOperatorSeen,
  operatorAddresses,
  operatorOnTile,
} from '../meetings/operator-there.js';
import { organisedByAccount } from '../meetings/people.js';
import {
  allowLastCall,
  askedText,
  calledMeetings,
  clearCalls,
  forgetCall,
  lastCallAllowed,
  noLineText,
  noteCall,
  openCalls,
} from '../meetings/phone-line.js';
import { missingText } from '../meetings/readiness.js';
import { readMeetingResearch } from '../meetings/research.js';
import { joinRulesOf } from '../meetings/rules.js';
import {
  createMeetingRunner,
  type MeetingRun,
  type MeetingRunnerClock,
  meetingDisplayName,
  type OrderedJoiner,
} from '../meetings/runner.js';
import { sentByOperator } from '../meetings/sent-for.js';
import { dropMeetingSound, meetingSoundNote, stoppedMessage } from '../meetings/sound.js';
import {
  effectiveStance,
  readStanceChoice,
  type StanceChoice,
  type StanceRole,
  sentForNotes,
  writeStanceChoice,
} from '../meetings/stance-choice.js';
import { meetingPublisher } from '../meetings/state-events.js';
import { createMeetingStore, type MeetingStore, type MeetingTarget, type StoredMeeting } from '../meetings/store.js';
import type { MeetingStorePort, StoredMeetingRunState } from '../meetings/store-port.js';
import type { SyncOutcome } from '../meetings/sync.js';
import { planTranscript } from '../meetings/transcripts/plan.js';
import { goesOn, plannedEnd, type Resumed, storeUnfinished } from '../meetings/unfinished.js';
import { heldElsewhere, holdWays, noteTry } from '../meetings/way-claims.js';
import { type HandWay, withinPolicy } from '../meetings/ways.js';
import { RENEW_MS } from '../meetings/ways-live.js';
import type {
  ChangeBy,
  HandJoin,
  IntroAnswer,
  MeetingActionResult,
  MeetingCompanionReplyResult,
  MeetingCompanionRoomLineResult,
  MeetingCoverReplyResult,
  MeetingIntroResult,
} from '../operations/types.js';
import type { CallRecorder } from '../recording/host.js';
import { RecordingNotChosenError, recordingPolicyOf } from '../recording/index.js';
import { createMeetingRecorder } from '../recording/meeting-sound.js';
import { type AskStep, roomAskStep } from '../screen/ask.js';
import { lookupHost } from '../screen/lookup.js';
import { createScreenNoteStore } from '../screen/notes.js';
import { ownNotesToWall } from '../screen/notes-wall.js';
import { type KeptCandidate, type PointsStep, roomPointsStep } from '../screen/points.js';
import type { ScreenRoom } from '../screen/room.js';
import { renderGreeting } from '../screening/config.js';
import { installMaxConcurrentMeetings, installMeetingSeatMb, openInstalledRegistry } from '../settings/install.js';
import { personaOf } from '../settings/persona.js';
import { researchFor, researchOf } from '../settings/research.js';
import {
  bookingOf,
  coverSpokenName,
  MEETING_NUMBERS,
  type MeetingSettings,
  meetingsOf,
  type SettingsDocument,
} from '../settings/schema.js';
import { screenOf } from '../settings/screen.js';
import { type ScreeningSettingsDocument, settingsConfigSource } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import { spokenName } from '../store/answers-for.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import type { HomeRuntime } from './adapters.js';
import { joinFactsOf } from './calls-at-once.js';
import type { LiveSide } from './live-side.js';
import { lookupOf } from './lookup.js';
import { createReadyGate, type ReadReadiness, type ReadyGate } from './meeting-readiness.js';
import {
  assertJoinable,
  auditMeeting,
  LAST_CALL_TEXT,
  MeetingRefusal,
  storeQuiet,
  withReceptionistFile,
} from './meetings-access.js';
import { type MeetingWatch, openMeetingWatch } from './meetings-watch.js';
import { heldSecretsOf, openReceptionistRuntime, type ReceptionistRuntime } from './receptionist-runtime.js';
import { localRecordingsOf } from './recordings.js';
import { hostMemory, type MemoryProbe, SEAT_BUDGET, seatRefusal } from './seat-memory.js';

import { joinFollowUp } from './setup-follow-up.js';
export interface LiveMeetingsDeps {
  /**
   * Keeps the operator's name after "This is me" on the page (PANT-4524). Handed in, because nothing on this side of a
   * conversation writes settings.
   */
  keepName(tx: Store, receptionistId: string, name: string, by: ChangeBy): Promise<readonly string[]>;
  followUpSlugs?(): Promise<Slug[]>;
  home: HomePath;
  registry: Registry;
  /** The service's open home, opened on first use. */
  runtime(): HomeRuntime;
  live: LiveSide;
  kinds: JoinerKinds;
  /** Receives failures, never a link, a number or anything that was said. */
  warn(slug: string, error: unknown, message: string): void;
  clock?: MeetingRunnerClock;
  /** Override for install-wide concurrent meeting cap; defaults to reading install settings. */
  installMaxConcurrent?: () => Promise<number>;
  /** Reads the memory of the machine before a meeting in a browser is joined; `hostMemory` by default. */
  memory?: MemoryProbe;
  /** Whether a receptionist is ready for a meeting (PANT-3284); without it every join goes on unchecked. */
  readiness?: ReadReadiness;
  /** Tells the operator on their own channels (networking mode's intro ask, PANT-2766); one fixed line. */
  notify?(slug: Slug, text: string): Promise<void>;
  /** After a networking meeting: extracts held contact drafts from its chat and transcript (PANT-2759). */
  harvest?(slug: Slug, meetingId: string): Promise<void>;
  /** After any run: how it left may be a notetaker fallback signal, which offers local capture (PANT-2763). */
  fallback?(slug: Slug, meetingId: string): Promise<void>;
  /** Cover for me's ask (s19-ask-first): a push of kind `cover` whose body is the meeting id only (D77, D92). */
  push?(slug: Slug, meetingId: string): Promise<void>;
  /** The operator UI's link to a meeting's live view, for the ask's notice; undefined without an address. */
  coverLink?(slug: Slug, meetingId: string): string | undefined;
  /**
   * The meeting's agenda items, for the hand-back status line and catch-up (s19-hand-back); none until the brief
   * and agenda story fills them. Operator text: never read from the room.
   */
  coverAgenda?(slug: Slug, meetingId: string): readonly string[];
  /**
   * A private note the inside step kept (s18-private-notes), after it is on the operator's stream: to the verified
   * Slack DM and a push of kind `companion`, nowhere else. `mode` is `meetings.companion.private_note`.
   */
  privateNote?(slug: Slug, meetingId: string, note: KeptNote, mode: PrivateNoteMode): void;
  /**
   * A room line waiting for the operator's yes (s18-speak-up), after it is on the operator's stream: to the verified
   * Slack DM, with how to approve it, nowhere else. The line is the outside step's words.
   */
  roomLine?(slug: Slug, meetingId: string, line: { lineId: string; text: string }): void;
  /**
   * The call screen's room (s24-points): its gate, the meeting's wall and the one spend per call the points and ask
   * steps run under, the s18 notes the ask step reads, and where `screen.ask` finds the meeting's ask step
   * (s24-ask-cardea). Without it neither step runs; sitting in goes on all the same.
   */
  screen?: Pick<ScreenRoom, 'gate' | 'wall' | 'spend' | 'access' | 'attachAsk'>;
}

/** A join refused because the install is full: by its meeting limit, or by the memory a browser needs. */
class CapacityRefusal extends MeetingRefusal {}

export interface LiveMeetings {
  readonly home: HomePath;
  /**
   * Picks up what a service that stopped without warning left open in these receptionists' files (PANT-4247): the
   * words written so far become the meeting's call, each joiner is told to leave, and the meeting is closed as
   * `failed` and `lost`, or kept for `watch` to walk into again when it may (meetings/unfinished.ts).
   */
  start(slugs: readonly Slug[]): Promise<void>;
  /**
   * Reads these receptionists' calendars from now on and joins what is due, first the meetings an earlier run was
   * cut off from. Call it once calls can come in.
   */
  watch(slugs: readonly Slug[]): Promise<void>;
  /** Reads one receptionist's calendar now; `stopped` when this service does not watch it. */
  sync(slug: Slug): Promise<SyncOutcome>;
  join(slug: Slug, wanted: HandJoin, by: ChangeBy): Promise<MeetingActionResult>;
  tool?(slug: Slug, input: ToolRequest, by: ChangeBy): Promise<ToolResult>;
  admit(slug: Slug, decision: GuestDecision, by: ChangeBy): Promise<MeetingActionResult>;
  /** The operator is in the meeting themselves; `name`: this is their tile. */
  here?(slug: Slug, meeting: { id: string; name?: string }, by: ChangeBy): Promise<MeetingActionResult>;
  leave(slug: Slug, meeting: { id: string; handedOver: boolean }, by: ChangeBy): Promise<MeetingActionResult>;
  /** Answers the intro waiting in a meeting `slug` is in now (PANT-2766). */
  intro(slug: Slug, meeting: { id: string; answer: IntroAnswer }, by: ChangeBy): Promise<MeetingIntroResult>;
  /** Answers cover for me's ask in a meeting `slug` is in now (s19-ask-first); audited with who and from where. */
  coverReply(slug: Slug, meeting: { id: string; answer: CoverReply }, by: ChangeBy): Promise<MeetingCoverReplyResult>;
  /** Tells a running meeting's ask what the operator said; false when this service runs no such meeting. */
  coverSay(slug: Slug, meetingId: string, say: CoverSay): boolean;
  /** The operator chose how it is in a meeting: one that runs here follows at once, not at its next look. */
  follow?(slug: Slug, meetingId: string): void;
  /**
   * One private reply to the internal assistant in a meeting `slug` sits in (s18-operator-replies). Without an id
   * it goes to the one meeting `slug` sits in now: the verified Slack DM names none. Audited, never with its text.
   */
  companionReply(slug: Slug, reply: { id?: string; text: string }, by: ChangeBy): Promise<MeetingCompanionReplyResult>;
  /**
   * A reply-like Slack message from anybody but the verified operator, or outside the verified DM: nothing changes,
   * and the attempt is recorded in every meeting `slug` sits in now.
   */
  companionIgnored(slug: Slug, reason: 'other_user' | 'not_dm'): Promise<void>;
  /**
   * The operator's yes to a room line waiting in a meeting `slug` sits in (s18-speak-up): it may be said in the next
   * pause. Refused when no line of that id waits, or its minute is over. Audited with who and from where.
   */
  companionRoomLineApprove(
    slug: Slug,
    line: { id: string; lineId: string },
    by: ChangeBy,
  ): Promise<MeetingCompanionRoomLineResult>;
  /** The joiner of this id in a meeting of `slug`, for the public route it declares; undefined in no meeting. */
  joiner(slug: string, adapterId: string): unknown;
  /**
   * What local capture feeds when `meetings.companion.capture_feed` is on (s18-notice): the inside step already
   * running while the assistant sits in (`own` false), or one started for the capture (`own` true, the capture
   * stops it). Undefined with the setting off, no model, or the limits at 0.
   */
  insideFeed?(slug: Slug, meetingId: string): Promise<{ step: InsideStep; own: boolean } | undefined>;
  /** Leaves every meeting and resolves when each is recorded; no join starts after it was called. */
  close(): Promise<void>;
}

const processClock: MeetingRunnerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const MINUTE = 60_000;

/** A title on one line and of a size a notice can carry; the operator's own listing, said only to them. */
const oneLine = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
};

/**
 * A meeting's own limits (meetings plan 4.9, D42): a call's would end every meeting early. Only what is
 * said to the receptionist is a turn. The time in the meeting and the silence are ended by the leave rules
 * (behaviour/leave-rules.ts), each with its reason; the engine's own limits end them a little later, so a
 * conversation is bounded whoever holds it.
 */
export function meetingLimits(maxMinutes: number, toTheEnd = false): ConversationLimits {
  const maxTurns = maxMinutes * 2;
  return {
    ...firstNumberLimits,
    maxDurationMs: maxMinutes * MINUTE + MINUTE,
    maxTurns,
    // Notes are taken to the end, however quiet it gets (PANT-4249): the leave rules say when nobody is left.
    maxSilenceMs: toTheEnd ? maxMinutes * MINUTE + MINUTE : SILENT_MS + MINUTE,
    // The budget of a call grows with the turns there can be.
    maxCostUnits: Math.ceil((firstNumberLimits.maxCostUnits * maxTurns) / firstNumberLimits.maxTurns),
  };
}

/**
 * How long it may stay, in minutes. Only to take notes it stays to the end (PANT-4249): the hour nobody chose
 * would cut a long meeting off, so then the longest the setting allows counts. A limit the operator set holds.
 */
export const staysFor = (document: Pick<SettingsDocument, 'meetings'>, justNotes: boolean): number =>
  justNotes && document.meetings?.max_minutes === undefined
    ? MEETING_NUMBERS.max_minutes.max
    : meetingsOf(document).max_minutes;

/** How long the first guest is there before the operator, expected and not seen, is told (PANT-4525). */
const OPERATOR_LATE_MS = 5 * MINUTE;

/** How often a running meeting looks whether another choice was made for it (PANT-4301). */
const CHOICE_EVERY_MS = 2_000;

/**
 * It may be told to only listen while the meeting runs, and then stays to its end. The engine's limits are fixed as a
 * conversation begins, so its time and silence are the longest there are; how long it stays is the leave rules' to say.
 */
const roomToListen = (limits: ConversationLimits, intake: string | undefined): ConversationLimits => {
  if (intake !== undefined) return limits;
  const { maxDurationMs, maxSilenceMs } = meetingLimits(MEETING_NUMBERS.max_minutes.max, true);
  return { ...limits, maxDurationMs, maxSilenceMs };
};

/** Whether a stored meeting is one it only takes notes in, whoever chose that. */
const onlyNotes = async (db: Pick<Store, 'get'>, settings: StanceRole, id: string): Promise<boolean> =>
  (await effectiveStance(db, settings, { id, notes: await sentForNotes(db, id) })).stance === 'notes';

interface Live {
  agenda: readonly string[];
  presence?: OperatorPresence;
  guests: ReturnType<typeof admission>;
  slug: Slug;
  run: MeetingRun;
  store: ReceptionistStore;
  joiners: readonly OrderedJoiner[];
  /** The meeting may be joined in a browser, which takes a seat of memory. */
  seat: boolean;
  /** Only taking notes: when the meeting is over by its invitation, so the next one can begin (PANT-4249). */
  notesUntil(): number | undefined;
  /** Set once somebody asked to leave. */
  leaving: boolean;
  /** It stays as the operator's internal assistant (s18-sit-in): the next leave takes it out. */
  sitting?: boolean;
  /** The run is over, its record is written and everything opened for it is closed. */
  finished: Promise<void>;
  /** Reads at once how it should be in the meeting, after the operator chose. */
  follow(): void;
  /** The operator is there: whether that is new. */
  operatorSeen(): Promise<boolean>;
  isSeen(): boolean;
  /** The operator's own tile; false when not exactly one person there has that name. */
  isMe(name: string | undefined, by: ChangeBy): Promise<boolean>;
  /** Networking mode's intro drop, once a text way in is in the meeting. */
  intro?: AttachedIntro;
  /** Cover for me's ask, when the meeting covers for a late operator (s19-ask-first). */
  cover?: CoverAsk;
  /** The findings read for the meeting so far, one line each: the inside step's brief (s18-notice). */
  brief(): readonly string[];
  /** The inside step, once the assistant sits in with a model to read for it (s18-notice). */
  inside?: InsideStep;
  /** The operator's private replies, while the assistant sits in (s18-operator-replies). */
  replies?: CompanionReplies;
  /** Speaking up, while the assistant sits in and the role and the meeting allow a room line (s18-speak-up). */
  speakUp?: SpeakUp;
}

/** Why a receptionist did not go into a meeting that another one of the install is in. */
const otherInsideText = (other: string | undefined, title: string | undefined): string =>
  `I did not go into ${title === undefined ? 'a meeting' : `the meeting "${title}"`}: ${other ?? 'another receptionist'} is in it already, and two of your receptionists are never in one meeting. To send me instead, take ${other ?? 'that one'} out first and then send me there by hand.`;

/** It ran the meeting and a voice it could not name told it to be quiet (PANT-4524): the operator is told once. */
const quietText = (title: string | undefined, link: string | undefined): string =>
  `Somebody in ${title ? `the meeting "${title}"` : 'the meeting I was running'} told me to be quiet for ${QUIET_NOW_MS / MINUTE} minutes. To let me speak again sooner, open the live view${link === undefined ? ' in Cardea' : `: ${link}`}`;

/** The operator is expected in a meeting, does not stand in for nobody, and is not there (PANT-4525): told once. */
const lateText = (title: string | undefined, link: string | undefined): string =>
  `Somebody has been waiting for five minutes in ${title ? `the meeting "${title}"` : 'a meeting you are expected in'}, and I do not see you there. I said nothing about it. To have me take part or run it, open the live view${link === undefined ? ' in Cardea' : `: ${link}`}`;

const unreadableText = (other: string): string =>
  `I could not read the records of ${other}, so I do not know whether somebody there said no to a meeting I join. I go into my meetings all the same. To mend it, run cardea doctor.`;

/** What one meeting needs to be joined, opened from the receptionist's own file and settings. */
/** A sign-in that is gone is mended by a person; the next way was tried meanwhile. */
const SIGN_IN_LOST_TEXT =
  'I am not signed in to the meeting service any more, so I could not join your meeting that way. If another way in is set up, I tried it. To sign me in again, open Meetings in Cardea.';

/**
 * At the door, and at a locked one, for the operator at once (PANT-4299): the organiser is who can do something. Turned
 * away or left waiting, the offer to record here says so (fallback/types.ts).
 */
const doorText = (came: string, title: string | undefined): string | undefined => {
  const meeting = title ? `the meeting "${title}"` : 'your meeting';
  if (came === 'waiting')
    return `I am waiting to be let into ${meeting}, under my own name. Only its organiser can let me in: ask them to, if they do not see me.`;
  if (came === 'locked')
    return `I did not get into ${meeting}: it is locked. I do not try again. Its organiser has to unlock it; then send me there by hand.`;
  return undefined;
};

interface Opened {
  store: ReceptionistStore;
  meetings: MeetingStore;
  document: SettingsDocument;
  settings: MeetingSettings;
  assistant: string | undefined;
  /** How the meeting's assistant was set: named by the operator, or picked from the role's mix (PANT-3387). */
  assistantFrom: MeetingAssistantFrom | undefined;
  receptionistName: string;
  /** The name the meeting shows, as written: the assistant's, or `meetings.display_name` (PANT-3338). */
  displayName?: string;
  answersFor: string;
  salt: string;
  joiners: readonly OrderedJoiner[];
  /** Closes what was opened, the newest first; more can be added to it. */
  opened: (() => Promise<void>)[];
}

/** The meeting to walk into, and what its invitation says about it; a join by hand has no invitation. */
interface Entering {
  id: string;
  source: MeetingSource;
  target: HandWay;
  expected?: { scheduledEnd: number; otherAttendees?: number; operatorAttends: boolean };
  /** This meeting's own invitation, for what the opening may say about it (PANT-3003); never another one's. */
  invitation?: { agenda?: readonly string[]; title?: string; organiser?: string };
  /** The setup interview held there in place of a call (S16-09). */
  intake?: string;
  /** Just take notes, chosen for this meeting (s29-just-take-notes). */
  notes?: boolean;
  feedback?: string;
  /** Walked into again after the service was cut off (PANT-4247): the call it goes on with, and who had silenced it. */
  again?: Pick<Resumed, 'continues' | 'silenced' | 'listened' | 'heldCall' | 'toldSound' | 'quiet' | 'sentOn'>;
  /** What is left of a meeting joined by hand, in minutes; `meetings.max_minutes` otherwise. */
  maxMinutes?: number;
}

/**
 * What the opening may say about this meeting (PANT-3003, D38): its own invitation's title when it reads as a plain
 * title, the guest's company from the organiser's own domain when the organiser is not the operator's side, and the
 * operator's department and purpose. Undefined when there is none of these: the default purpose line is said.
 */
function meetingAbout(
  document: SettingsDocument,
  settings: MeetingSettings,
  invitation: Entering['invitation'],
): MeetingAbout | undefined {
  const { department, purpose } = personaOf(document);
  // The operator's side: the receptionist's invite address and the operator's own. A trusted organiser may be a
  // client, so their domain still names their company.
  const own = [settings.invite_address, settings.operator_address].filter(
    (address): address is string => address !== undefined,
  );
  const title = settings.say_title ? speakableTitle(invitation?.title) : undefined;
  const company = companyFromAddress(invitation?.organiser, own);
  const about: MeetingAbout = {
    ...(title === undefined ? {} : { title }),
    ...(company === undefined ? {} : { company }),
    ...(department === undefined ? {} : { department }),
    ...(purpose === undefined ? {} : { purpose }),
  };
  return Object.keys(about).length === 0 ? undefined : about;
}

/** The translation settings, when a translation adapter is chosen and its settings read (PANT-3314). */
const translationOf = (document: SettingsDocument): TranslationSettings | undefined => {
  const parsed = TranslationSettingsSchema.safeParse(document.adapters.translation?.settings ?? {});
  return document.adapters.translation && parsed.success ? parsed.data : undefined;
};

const sourceOf = ({ link, dialIn }: HandWay): MeetingSource => {
  if (link !== undefined) return { manual: { link } };
  if (dialIn !== undefined) return { manual: dialIn };
  throw new MeetingRefusal('There is no link and no number to join with.');
};

export function createLiveMeetings(input: LiveMeetingsDeps): LiveMeetings {
  const runs = new Map<string, Live>();
  // PANT-3368 reads this snapshot at hand-back, even if the calendar has since changed.
  const deps = {
    coverAgenda(slug: Slug, id: string) {
      const current = runs.get(id);
      return current?.slug === slug ? current.agenda : [];
    },
    ...input,
  };
  const { home, registry, live } = deps;
  const clock = deps.clock ?? processClock;
  const starting = new Set<Promise<unknown>>();
  /** The meetings an earlier run was cut off from, until `watch` walks into them again. */
  const cutOff = new Map<Slug, Resumed[]>();
  const watches = new Map<Slug, MeetingWatch>();
  let closing: Promise<void> | undefined;

  /** The stored install settings; none, so every default, when the registry cannot be read. */
  const installSettings = async (): Promise<Readonly<Record<string, string>>> => {
    try {
      const registry = await openInstalledRegistry(home);
      try {
        return await registry.installSettings();
      } finally {
        await registry.close();
      }
    } catch {
      return {};
    }
  };

  const gates = new Map<Slug, ReadyGate>();
  /** One receptionist's readiness check, which remembers what its operator was told. */
  const gateOf = (slug: Slug): ReadyGate | undefined => {
    const { readiness, notify } = deps;
    if (readiness === undefined) return undefined;
    let gate = gates.get(slug);
    if (gate === undefined) {
      gate = createReadyGate({
        slug,
        readiness: () => readiness(home, slug),
        notify: notify === undefined ? undefined : (text) => notify(slug, text),
        clock,
        warn: (error, message) => deps.warn(slug, error, message),
      });
      gates.set(slug, gate);
    }
    return gate;
  };

  const assertInstallCapacity = async (): Promise<void> => {
    const cap = await (
      deps.installMaxConcurrent ?? (async () => installMaxConcurrentMeetings(await installSettings()))
    )();
    if (runs.size >= cap) {
      throw new CapacityRefusal(
        `The meeting cannot be joined: the install is already at its concurrent meeting limit (${cap}; install setting max_concurrent_meetings).`,
      );
    }
  };

  /** A meeting that may be joined in a browser runs a Chrome of its own (PANT-2888). */
  const takesSeat = (joiners: readonly OrderedJoiner[]): boolean =>
    joiners.some(({ id }) => deps.kinds(id) === 'browser');
  /** Seats claimed by joins still on their way in, so that two at once cannot both take the last one. */
  let claimed = 0;

  /**
   * Holds a join that would run the machine out of memory, before anything is stored or started; returns
   * what gives the claimed seat back once the meeting is counted in `runs`, or has failed.
   */
  const claimSeat = async (joiners: readonly OrderedJoiner[]): Promise<() => void> => {
    if (!takesSeat(joiners)) return () => {};
    const budget = { ...SEAT_BUDGET, seatMb: installMeetingSeatMb(await installSettings()) };
    const taken = [...runs.values()].filter((one) => one.seat).length + claimed;
    const refusal = seatRefusal((deps.memory ?? hostMemory)(), taken, budget);
    if (refusal !== undefined) throw new CapacityRefusal(refusal);
    claimed += 1;
    let given = false;
    return () => {
      if (!given) claimed -= 1;
      given = true;
    };
  };

  const openedJoiners = (
    slug: Slug,
    runtime: HomeRuntime,
    document: SettingsDocument,
    warn: (error: unknown, message: string) => void,
    platform?: MeetingPlatform,
  ) =>
    openJoiners(joinerChoices(document, deps.kinds, platform), {
      async create({ id, settings: chosen }) {
        const adapter = registry.get(id);
        if (adapter === undefined) throw new Error(`${id} is not in this build`);
        return adapter.create(await runtime.access.scopeFor(slug, adapter), adapter.settingsSchema.parse(chosen));
      },
      async phone() {
        const phone = await runtime.resolver.get(slug, 'channel');
        if (!phone.ok) throw new Error(phone.reason);
        return phone.instance;
      },
      warn,
    });

  /** Closes what a meeting opened, the newest first. */
  const closeAll = async (slug: Slug, opened: (() => Promise<void>)[]): Promise<void> => {
    for (const close of opened.splice(0).reverse()) {
      await close().catch((error: unknown) => deps.warn(slug, error, 'something opened for a meeting failed to close'));
    }
  };

  /** Opens what a meeting needs, or refuses with everything closed again. */
  const openFor = async (slug: Slug, platform: MeetingPlatform, invitationId?: string): Promise<Opened> => {
    const runtime = deps.runtime();
    const row = await runtime.access.receptionist(slug);
    if (row === undefined) throw new MeetingRefusal(`No receptionist ${slug}; see cardea receptionist list.`);
    if (row.state !== 'ready') throw new MeetingRefusal(`${slug} is ${row.state}; run cardea doctor.`);

    const warn = (error: unknown, message: string) => deps.warn(slug, error, message);
    const opened: Opened['opened'] = [];
    try {
      const file = await openReceptionistFile(home, slug);
      opened.push(file.close);
      const { store } = file;
      const { document } = await readSettings(store);
      const settings = meetingsOf(document);
      // A join may cost money, so a receptionist that could not say a word in the meeting does not start one.
      if ((await recordingPolicyOf(store)()).audioDefault === null) {
        throw new MeetingRefusal(new RecordingNotChosenError(slug).message);
      }
      if ((await runtime.choose(slug, 'llm')) === null) {
        throw new MeetingRefusal(`${slug} has no model yet; run the setup wizard for it, or cardea doctor.`);
      }
      const { receptionistName: ownName } = await settingsConfigSource({
        readSettings: async () => document as unknown as ScreeningSettingsDocument,
      })
        .load()
        .catch(() => {
          throw new MeetingRefusal(`${slug} has no usable screening rules; run the setup wizard for it.`);
        });
      // In a meeting the receptionist goes by its character's name when it has one (PANT-2801). A role paired
      // with an assistant goes by the assistant's name and shows the assistant's meeting name (PANT-3338).
      // A mixed role picked the meeting's assistant when it was booked (PANT-3387); a meeting stored before the
      // role had a mix gets its pick now, once, and keeps it.
      const pick = invitationId === undefined ? undefined : await pickMeetingAssistant(home, slug, store, invitationId);
      const assistant = pick?.assistant;
      const paired = await pairedPresence(home, slug, assistant);
      const { receptionistName, displayName } = meetingNamesOf(paired, () => ({
        receptionistName: meetingSpeakingName(ownName, readInstalledCharacter(home, slug), {
          answersFor: spokenName(row.brand),
          displayName: settings.display_name,
        }),
        displayName: settings.display_name,
      }));
      const salt = await ensureContactSalt(store);
      const joiners = await openedJoiners(slug, runtime, document, warn, platform);
      opened.push(joiners.close);
      return {
        store,
        meetings: createMeetingStore(store, () => clock.now()),
        document,
        settings,
        assistant,
        assistantFrom: pick?.from,
        receptionistName,
        ...(displayName === undefined ? {} : { displayName }),
        answersFor: spokenName(row.brand),
        salt,
        joiners: joiners.joiners,
        opened,
      };
    } catch (error) {
      await closeAll(slug, opened);
      throw error;
    }
  };

  const begin = async (
    slug: Slug,
    { way: given, intake, notes, lastCall, operatorThere }: HandJoin,
    by: ChangeBy,
    feedback?: string,
  ): Promise<MeetingActionResult> => {
    await assertInstallCapacity();
    const from = await openFor(slug, given.platform);
    const { store, meetings, document, settings, joiners, opened } = from;
    let giveBack = () => {};
    try {
      giveBack = await claimSeat(joiners);
      const ready = await gateOf(slug)?.now();
      if (ready !== undefined && ready.missing.length > 0 && ready.whenNotReady === 'hold') {
        throw new MeetingRefusal(
          `${slug} is not ready, and meetings.when_not_ready is hold: ${missingText(ready)} Run cardea doctor to see how to add what is missing.`,
        );
      }
      const startsAt = clock.now();
      const endsAt = startsAt + settings.max_minutes * MINUTE;
      const ways = {
        link: joiners.some(({ id }) => deps.kinds(id) !== 'dial_in'),
        dialIn: joiners.some(({ id }) => deps.kinds(id) === 'dial_in'),
        ...(transcriptChoices(document, deps.kinds, given.platform).length > 0 ? { afterwards: true } : {}),
        ...(dialInNotAllowed(document, deps.kinds, given.platform) ? { dialInOff: true } : {}),
      };
      // Only what the number policy allows is stored and handed to a joiner.
      const { platform, link, dialIn } = withinPolicy(given, dialInCountries(document));
      const way: HandWay = {
        platform,
        ...(link === undefined ? {} : { link }),
        ...(dialIn === undefined ? {} : { dialIn }),
      };
      // Said before anything is dialled: on an account of one call, nobody could ring while it is in there.
      const rules = joinRulesOf(document, deps.kinds, await joinFactsOf(home, document));
      if (lastCall !== true && rules.takesLastCall(way)) {
        throw new MeetingRefusal(`The meeting was not called: ${LAST_CALL_TEXT}`);
      }
      const { id } = await meetings.put(
        {
          origin: 'operator',
          eventUid: `manual:${newOpaqueId()}`,
          originalStart: new Date(startsAt).toISOString(),
          sequence: 0,
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
          platform,
          target: way,
        },
        (day) => {
          assertJoinable({ startsAt, endsAt, way: given }, document, ways, day, startsAt);
          return { act: 'join', reason: 'operator' };
        },
        async (tx, meetingId) => {
          if (lastCall === true) await allowLastCall(tx, meetingId, startsAt);
          if (operatorThere !== undefined) await noteOperatorAnswer(tx, meetingId, operatorThere);
          await auditMeeting(tx, store.receptionistId, 'join', meetingId, by);
        },
      );
      // A mixed role picks for a join by hand too (PANT-3387): nobody booked it, so the pick is by weight.
      const pick = await pickMeetingAssistant(home, slug, store, id);
      const paired = pick === undefined ? undefined : await pairedPresence(home, slug, pick.assistant);
      const names = meetingNamesOf(paired, () => ({
        receptionistName: from.receptionistName,
        displayName: from.displayName,
      }));
      const { displayName: _own, ...unnamed } = from;
      const picked: Opened =
        pick === undefined
          ? from
          : {
              ...unnamed,
              assistant: pick.assistant,
              assistantFrom: pick.from,
              receptionistName: names.receptionistName,
              ...(names.displayName === undefined ? {} : { displayName: names.displayName }),
            };
      return {
        ok: true,
        id,
        state: await enter(slug, picked, {
          id,
          source: sourceOf(way),
          target: way,
          ...(intake === undefined ? {} : { intake }),
          ...(notes === true ? { notes } : {}),
          ...(feedback ? { feedback } : {}),
        }),
        changed: true,
      };
    } catch (error) {
      await closeAll(slug, opened);
      throw error;
    } finally {
      giveBack();
    }
  };

  /** The receptionists whose file could not be read when a no was looked for: the operator is told once of each. */
  const unreadable = new Set<string>();

  /** Walks into a stored meeting; resolves with its first state, and the run goes on. */
  const enter = async (
    slug: Slug,
    {
      store,
      meetings,
      document,
      settings,
      assistant,
      assistantFrom,
      receptionistName,
      displayName,
      answersFor,
      salt,
      joiners,
      opened,
    }: Opened,
    { id, source, target, expected, invitation, intake, notes, feedback, again, maxMinutes }: Entering,
  ): Promise<StoredMeetingRunState> => {
    const runtime = deps.runtime();
    const warn = (error: unknown, message: string) => deps.warn(slug, error, message);

    // Which joiner the runner is using, and why it leaves: the conversation's record has both.
    let joinerId = joiners[0]?.id ?? 'channel.meeting';
    let leaveReason: LeaveReason = 'outcome';
    let inside = false;
    /** Another Cardea is in this meeting in its place: nothing is written about it here any more. */
    let disowned = false;
    let entered: (state: StoredMeetingRunState) => void = () => {};
    const first = new Promise<StoredMeetingRunState>((resolve) => {
      entered = resolve;
    });
    const port: MeetingStorePort = {
      async record(state) {
        if (state.joinerId !== undefined && state.joinerId !== joinerId) speech = undefined;
        joinerId = state.joinerId ?? joinerId;
        inside ||= state.state === 'in_meeting';
        if (state.state === 'joining' && state.reason === 'lost') transcript.dropped();
        if (state.state === 'in_meeting') {
          leaveReason = 'outcome';
          noteLeaving(null);
        }
        try {
          if (!disowned) await meetings.record(state);
        } catch (error) {
          warn(error, 'a state of a meeting could not be stored');
        } finally {
          entered(state.state);
        }
      },
    };
    // Its words are written while it runs (PANT-4247), so a service that is killed loses none of them.
    const transcript = createLiveTranscript({
      store,
      meetingId: id,
      clock,
      keep: intake === undefined,
      ...again,
      now: () => clock.now(),
      warn,
    });
    opened.push(async () => transcript.close());
    /** Written before it is gone, so a start after this never goes back to where somebody wanted it out. */
    const noteLeaving = (reason: LeaveReason | null) => {
      if (disowned) return;
      void noteRunLeaving(store, id, reason, new Date(clock.now()).toISOString()).catch((error: unknown) =>
        warn(error, 'why a meeting is being left could not be written'),
      );
    };
    // The operator hears at once that somebody asked for nothing more to be kept, and in which words (PANT-4250).
    let lastSaid = '';
    const heardStop: LiveTranscript = {
      ...transcript,
      turn(sessionId, turn) {
        if (turn.role === 'party') lastSaid = turn.text;
        transcript.turn(sessionId, turn);
      },
      stopped(sessionId, atTurn, by) {
        transcript.stopped(sessionId, atTurn, by);
        // The sound from before a dropped connection or a restart goes too, whether or not this part has any yet.
        void dropMeetingSound(store, localRecordingsOf(home, slug), id).catch((error: unknown) =>
          warn(error, 'the sound of a meeting in which recording was stopped could not be deleted'),
        );
        if (by !== 'caller') return;
        void deps
          .notify?.(slug, stoppedMessage(lastSaid, keepsSound))
          .catch((error: unknown) => warn(error, 'the operator could not be told that recording was stopped'));
      },
    };
    // An interview may hear a password before code takes it out of the text: its sound is never kept.
    const keepsSound = intake === undefined && settings.record_audio;
    /** It said goodbye and is about to be gone: the sound goes on as silence, so the times stay right (PANT-4301). */
    let soundOver = (): boolean => false;
    const recorders = new Map<string, CallRecorder | undefined>();
    /** The way in's own recorder, or Cardea's over the sound it hands over. */
    const recorderOf = (joiner: string): CallRecorder | undefined => {
      if (recorders.has(joiner)) return recorders.get(joiner);
      // Looked up again for each connection: after a settings change it may be another instance.
      const inUse = () => joiners.find((one) => one.id === joiner)?.joiner;
      const own = inUse();
      const wanted = { ...target, displayName: displayName ?? receptionistName };
      const made =
        own?.recorder ??
        (keepsSound && own?.sound?.possible(wanted)
          ? createMeetingRecorder({
              files: localRecordingsOf(home, slug),
              open: (heard) =>
                inUse()?.sound?.open(id, (samples, atMs) =>
                  heard(soundOver() ? new Int16Array(samples.length) : samples, atMs),
                ) ?? Promise.reject(new Error('no sound')),
              note: meetingSoundNote(store, id),
              clock,
              warn,
            })
          : undefined);
      recorders.set(joiner, made);
      return made;
    };
    let conversation: Promise<ReceptionistRuntime> | undefined;
    let held: ReceptionistRuntime | undefined;
    let speech: GeminiLiveRuntime | undefined;
    /** The way in the conversation was opened for. */
    let spokeBy: string | undefined;
    const about = meetingAbout(document, settings, invitation);
    // Its first words, picked once as it joins (PANT-3657): a rejoin, another room and whoever joins later are told
    // from this one. An interview has its own first question.
    const greeted =
      intake !== undefined
        ? undefined
        : await greetingForMeeting(
            home,
            slug,
            assistant,
            { receptionistName: answersFor, assistantName: receptionistName },
            { kept: { picks: store, contactId: meetingContact(salt, source).contactId }, now: clock.now() },
          ).catch((error: unknown) => {
            warn(error, 'the greeting could not be picked; the usual first words are said');
            return undefined;
          });
    const greetingPart = (text: string) => renderGreeting(text, answersFor, receptionistName);
    const firstNames = {
      receptionistName,
      answersFor,
      ...(settings.opening_line === undefined ? {} : { openingLine: settings.opening_line }),
      ...(greeted === undefined
        ? {}
        : {
            openingLine: greetingPart(greeted.parts.hello),
            greeting: {
              ...(greeted.parts.extra === null ? {} : { extra: greetingPart(greeted.parts.extra) }),
              ...(greeted.parts.question === null ? {} : { question: greetingPart(greeted.parts.question) }),
            },
          }),
      ...(about === undefined ? {} : { about }),
    };
    // Cut off and in again: the people there heard the whole opening already.
    const names =
      again === undefined ? firstNames : { ...firstNames, greeting: undefined, openingLine: backAgainLine(firstNames) };
    // How it is here, and who chose that (PANT-4301): this meeting, its calendar, or the receptionist's settings.
    const chosenNow = () => effectiveStance(store, settings, { id, notes: notes === true });
    let chosen = await chosenNow();
    // Its own account's meeting: the invitation says so, or it booked the event this room belongs to (PANT-3281).
    const organises =
      intake === undefined &&
      (organisedByAccount(invitation?.organiser, settings) ||
        (target.link !== undefined && (await bookedRoom(store, target.link).catch(() => false))));
    // Just take notes (s29-just-take-notes): chosen for this meeting, or the receptionist's default. It never steps in.
    // Told in the room to be quiet (PANT-4524) it does no more than that either, until the operator lifts it.
    let hushed = (): boolean => again?.quiet !== undefined;
    const justNotes = (): boolean => intake === undefined && (chosen.stance === 'notes' || hushed());
    await beginRun(store, {
      meetingId: id,
      purpose: intake !== undefined ? 'interview' : notes === true ? 'notes' : 'conversation',
      listened: chosen.stance === 'notes' || chosen.polite === true || again?.quiet?.kind === 'rest',
      at: new Date(clock.now()).toISOString(),
    });
    // Once it has only listened here it stays by those rules to the end: told to take part after an hour, it does not
    // find that the hour of a guest was over long ago.
    let listened =
      (intake === undefined &&
        (chosen.stance === 'notes' || chosen.polite === true || again?.quiet?.kind === 'rest')) ||
      again?.listened === true;
    const stays = (): number => maxMinutes ?? staysFor(document, listened || hushed());
    const covering =
      intake === undefined &&
      // Only listening, or told to run this very meeting, there is nothing to cover.
      chosen.stance !== 'notes' &&
      (chosen.stance !== 'host' || chosen.stanceFrom === 'receptionist') &&
      settings.cover.mode === 'cover'
        ? effectiveCover(settings.cover, await createMeetingCoverStore(store).get(id))
        : undefined;
    let sessionId: string | undefined;
    /** The stretches of this conversation in which it heard nobody (PANT-4301). */
    let unheard: Unheard[] = [];
    let history: ReturnType<typeof collectCompanion> | undefined;
    let asking: CoverAsk | undefined;
    const presence =
      covering?.mode === 'cover'
        ? operatorPresence({
            deadline:
              Date.parse((await meetings.get(id))?.startsAt ?? new Date(clock.now()).toISOString()) +
              covering.after_minutes * MINUTE,
            now: () => clock.now(),
            names: settings.cover.operator_names,
            spoken: coverSpokenName(settings.cover) ?? answersFor,
            publish({ state, reason, name }) {
              // The operator is there: nobody waits for them, so it neither asks nor stands in.
              if (state === 'present') asking?.people(0);
              // Seen while it hosts, or "I am here" pressed: it hands back (s19-hand-back). A name only narrows (G1).
              if (state === 'present' && asking?.status().phase === 'hosting')
                asking.handBack(reason === 'operator' ? 'button' : 'seen');
              const session = sessionId && live.bus.session(sessionId);
              if (session)
                emitSafely(live.bus, {
                  ...session,
                  type: 'cover.presence',
                  data: { meetingId: id, state, reason },
                  untrusted: name ? { name: untrustedText(name, 'party') } : {},
                });
            },
            notice() {
              void deps
                .notify?.(slug, 'I could not rule out that you joined. I am taking notes only.')
                .catch((error) => warn(error, 'cover notice failed'));
            },
          })
        : undefined;
    const stance = presence ? 'meeting' : chosen.stance;
    const timeZone = document.booking?.time_zone ?? machineTimeZone();
    const summary = coverSummary(timeZone);
    // The operator name used in the room and in the ask.
    const coverSpoken = settings.cover.operator_spoken_name ?? settings.cover.operator_names[0] ?? answersFor;
    const offers = new Set<string>();
    const researchOverride = intake === undefined ? await readMeetingResearch(store, id) : undefined;
    const research = researchFor(researchOf(document), researchOverride);
    const agenda = research.in_calls === 'off' ? [] : (invitation?.agenda ?? []);
    let toldSound = again?.toldSound === true;
    /** Asked before any sound is recorded: true once a line that says so was said, by whichever way in. */
    const toldOfSound = (): boolean => {
      if (!toldSound && behaviour.tellsSound()) {
        toldSound = true;
        void noteRunToldSound(store, id, new Date(clock.now()).toISOString()).catch((error: unknown) =>
          warn(error, 'that the recording of sound was announced could not be written'),
        );
      }
      return toldSound;
    };
    /**
     * What was told in the room is written at once, for a return, a restart and the page, in the order it was told.
     * What could not be written is tried again before anything is read; `orders` counts, so that a reading from before
     * a command never undoes it.
     */
    const unwritten: ((tx: Store) => Promise<unknown>)[] = [];
    let orders = 0;
    let writing: Promise<void> = Promise.resolve();
    const write = (): Promise<void> => {
      writing = writing.then(async () => {
        for (let next = unwritten[0]; next !== undefined; next = unwritten[0]) {
          try {
            await store.transaction(next);
          } catch (error) {
            warn(error, 'what it was told in the meeting could not be written yet');
            return;
          }
          unwritten.shift();
        }
      });
      return writing;
    };
    /** The meeting's own choice before the operator had it only take notes, in the room. */
    let beforeNotes: StanceChoice | undefined;
    const toldInRoom = ({ command, role, operatorLeft }: ToldInRoom) => {
      orders += 1;
      const at = clock.now();
      const owner = { meetingId: id };
      const who = { receptionistId: store.receptionistId, meetingId: id };
      if (command === 'only_notes') {
        chosen = { ...chosen, stance: 'notes', stanceFrom: 'meeting' };
        asking?.listenOnly();
        unwritten.push(async (tx) => {
          const was = await readStanceChoice(tx, owner);
          beforeNotes ??= was;
          await writeStanceChoice(tx, owner, { ...was, stance: 'notes' }, at);
          await auditMeeting(tx, store.receptionistId, 'stance_notes', id, 'voice');
        });
      } else {
        const quiet = behaviour.quiet();
        const lifted = role === 'confirmed' || role === 'likely' ? role : undefined;
        unwritten.push(async (tx) => {
          // The page may have said something this meeting has not read yet: a voice never shortens that, nor lifts it.
          const { quiet: stored } = await runQuiet(tx, id, at);
          const pageHolds = stored?.by === 'page' && role !== 'confirmed';
          if (pageHolds && (quiet === undefined || lastsAsLong(stored, quiet))) return;
          await storeQuiet(tx, who, quiet, 'voice', at, lifted);
          if (operatorLeft) return;
          if (command !== 'speak_again' || beforeNotes === undefined) return;
          const { stance } = beforeNotes;
          beforeNotes = undefined;
          const { stance: _notes, ...rest } = await readStanceChoice(tx, owner);
          await writeStanceChoice(tx, owner, { ...rest, ...(stance === undefined ? {} : { stance }) }, at);
          await auditMeeting(tx, store.receptionistId, `stance_${stance ?? 'unset'}`, id, 'voice');
        });
      }
      if (command === 'only_notes' || behaviour.quiet()?.kind === 'rest') onlyListens();
      if (command === 'speak_again' && liftRefused) {
        liftRefused = false;
        notifyPeople();
      }
      void write();
      // The operator told it themselves; from anybody else they hear it, once, where it runs the meeting for them.
      if (operatorLeft || isOperator(role) || pauseTold || !ranIt()) return;
      pauseTold = true;
      void deps
        .notify?.(slug, quietText(invitation?.title && oneLine(invitation.title), deps.coverLink?.(slug, id)))
        .catch((error: unknown) => warn(error, 'the operator could not be told that it was told to be quiet'));
    };
    let pauseTold = false;
    const ranIt = (): boolean => chosen.stance === 'host' || asking?.status().phase === 'hosting';
    /** From here on it stays by the leave rules of notes, also when it speaks again later. */
    const onlyListens = () => {
      if (!listened)
        void noteRunListened(store, id, new Date(clock.now()).toISOString()).catch((error: unknown) =>
          warn(error, 'that it only listens now could not be written'),
        );
      listened = true;
    };
    let operatorNames = settings.cover.operator_names;
    /** The name of their own calendar in the connected account, where it is one. */
    let accountNames: readonly string[] = [];
    const namesOfOperator = (): readonly string[] => [...operatorNames, ...accountNames];
    const operatorVoice = createOperatorVoice({
      names: namesOfOperator,
      sentByOperator: await sentByOperator(store, id),
      staysAway: () => chosen.operatorAway === true,
    });
    /** Who is there by name, as far as the way in says; and whether that is everybody. */
    let tiles: { names: readonly string[]; complete: boolean } | undefined;
    const operatorCalendarNames = async (): Promise<string[]> => {
      const adapter = await deps.runtime().resolver.get(slug, 'calendar');
      const others = adapter.ok ? otherCalendarsOf(adapter.instance) : undefined;
      if (others === undefined) return [];
      const { account } = await joinFactsOf(home, document);
      const theirs = operatorAddresses(document, [account]);
      // An account that does not say which calendars it has names nobody.
      const own = (await others.list(AbortSignal.timeout(10_000)).catch(() => [])).filter(
        (one) => one.owned === true && theirs.includes(googleAccountOf(one.id) ?? ''),
      );
      return own.map(({ name }) => name.trim()).filter((name) => name !== '' && !name.includes('@'));
    };
    /** Seen once, they are there to the end of the meeting (PANT-4525). */
    const operatorSeen = async (): Promise<boolean> => {
      if (chosen.operator === 'seen') return false;
      chosen = { ...chosen, operator: 'seen' };
      await noteOperatorSeen(store, id, new Date(clock.now()).toISOString());
      runs.get(id)?.follow();
      return true;
    };
    const lookForOperator = () => {
      if (tiles === undefined || intake !== undefined || !operatorOnTile(tiles.names, namesOfOperator())) return;
      void operatorSeen().catch((error: unknown) => warn(error, 'that the operator is there could not be written'));
    };
    if (intake === undefined)
      void operatorCalendarNames()
        .then((found) => {
          accountNames = found;
          lookForOperator();
        })
        .catch((error: unknown) => warn(error, 'the name of the connected account could not be read'));
    let guestSince: number | undefined;
    let lateTold = false;
    /** Expected and not there after a while, with nobody standing in: one message, and not a word in the room. */
    const tellIfLate = () => {
      if (lateTold || presence !== undefined || chosen.operator !== 'expected' || guestSince === undefined) return;
      if (clock.now() - guestSince < OPERATOR_LATE_MS) return;
      // Not told when it cannot tell: a name it does not know, or one that could be theirs.
      if (tiles?.complete !== true || namesOfOperator().length === 0) return;
      if (maybeOperator(tiles.names, namesOfOperator())) return;
      lateTold = true;
      void deps
        .notify?.(slug, lateText(invitation?.title && oneLine(invitation.title), deps.coverLink?.(slug, id)))
        .catch((error: unknown) => warn(error, 'the operator could not be told that they are waited for'));
    };
    const tapped = new Set<() => void>();
    const notifyPeople = () => {
      for (const tell of tapped) tell();
    };
    let liftRefused = false;
    /** "This is me" (PANT-4524): that person is the operator here, and the name is kept for the next meeting. */
    const isMe = async (given: string | undefined, by: ChangeBy): Promise<boolean> => {
      const name = operatorVoice.confirm(given);
      if (name === undefined) return false;
      liftRefused = false;
      operatorNames = await store.transaction(async (tx) => {
        await auditMeeting(tx, store.receptionistId, 'operator_confirmed', id, by);
        return input.keepName(tx, store.receptionistId, name, by);
      });
      notifyPeople();
      await operatorSeen();
      return true;
    };
    const behaviour = createMeetingBehaviour({
      names,
      clock,
      listen: presence ? 'addressed' : settings.listen,
      greetArrivals: settings.greet_arrivals,
      stance: intake === undefined ? stance : 'host',
      answersToName: chosen.answersToName,
      ...(chosen.polite === true && intake === undefined && presence === undefined ? { polite: true } : {}),
      ...(intake === undefined ? {} : { interview: true }),
      organises,
      deafNoticeMs: settings.deaf_notice_seconds * 1000,
      kept: () => held?.recording.kept(id),
      toldOfSound: () => toldSound,
      ...(again?.quiet === undefined ? {} : { quiet: again.quiet }),
      ...(again?.sentOn === true ? { sentOn: true } : {}),
      operator: operatorVoice,
      told: toldInRoom,
      onLiftRefused: () => {
        if (liftRefused) return;
        liftRefused = true;
        notifyPeople();
      },
      onSentOn: () =>
        void noteRunSentOn(store, id, new Date(clock.now()).toISOString()).catch((error: unknown) =>
          warn(error, 'that somebody was told whom to ask could not be written'),
        ),
      // Written at once: killed before it has left, it does not come back after its goodbye.
      goodbye: (leaves) => noteLeaving(leaves ? 'asked_to_leave' : null),
      ...(expected?.otherAttendees === undefined ? {} : { otherAttendees: expected.otherAttendees }),
      operatorAttends: expected?.operatorAttends === true,
      operatorExpected: () => chosen.operator === 'seen' || chosen.operator === 'expected',
      languages: meetingLanguages(translationOf(document)),
      // Cover for me (s19-step-in): it can step in and host; somebody in the room can stop that.
      ...(presence
        ? { cover: { summary, spokenName: coverSpoken, agenda, stopped: () => void asking?.stopHosting() } }
        : {}),
    });
    soundOver = behaviour.soundOver;
    hushed = behaviour.quieted;
    /** A line of its own outside a turn; quieted, none of them is said. */
    const ownLine = async (line: string, kept = true): Promise<void> => {
      if (behaviour.quieted()) return;
      await run.output.speak(id, line);
      if (kept && sessionId !== undefined) held?.noteSaid(sessionId, line);
    };
    const allowed = permissions(settings.tools ?? 'default', behaviour.stance, id);
    let findings: Promise<CallResearch | undefined> | undefined;
    // What the call record lists after the call: the findings read for it, once they are in.
    let read: CallResearch | undefined;
    const researchOfMeeting = async (): Promise<CallResearch | undefined> => {
      const occurrence = target.link === undefined ? undefined : await meetings.get(id).catch(() => undefined);
      return meetingResearch(store, {
        role: research,
        // Cover starts as a guest. changingPolicy only selects the prepared host
        // rules during step-in, even when the invitation named the operator.
        operatorAttends: presence === undefined && (covering !== undefined || expected?.operatorAttends === true),
        ...(target.link === undefined ? {} : { link: target.link }),
        ...(occurrence === undefined ? {} : { startsAt: occurrence.startsAt }),
      })
        .then((research) => {
          read = research;
          return research;
        })
        .catch((error: unknown) => {
          warn(error, 'the research for a meeting could not be read; the call goes on without it');
          return undefined;
        });
    };
    opened.push(async () => (await conversation)?.close());
    // One way at a time, whoever starts it (PANT-4311): asked and written down before each.
    const hold = holdWays(id, (write) => write(store), {
      lost(same) {
        if (same) {
          // This meeting is the other one's to write about now; what was heard here it has stored already.
          disowned = true;
          transcript.close();
        }
        void run.leave('lost');
      },
      unread: (other) => {
        if (unreadable.has(other)) return;
        unreadable.add(other);
        void deps
          .notify?.(slug, unreadableText(other))
          .catch((error: unknown) => warn(error, 'the operator could not be told of a file that cannot be read'));
      },
    });
    opened.push(() => hold.release());
    let toldOfOther = false;
    /** Another receptionist is in there: the operator hears why this one stays out. */
    const tellOfOther = async (other: string) => {
      if (toldOfOther) return;
      toldOfOther = true;
      const who = (await store.install?.listReceptionists())?.find((one) => one.id === other)?.slug;
      const title = invitation?.title;
      await deps.notify?.(slug, otherInsideText(who, title === undefined ? undefined : oneLine(title)));
    };
    const noted = (tried: { way: string; came: string }) =>
      void (disowned ? Promise.resolve() : noteTry(store, id, tried, clock.now())).catch((error: unknown) =>
        warn(error, 'what came of a way into a meeting could not be written down'),
      );
    if (again === undefined) {
      // An interview is about the operator's own setup, and may hold what is written down nowhere.
      if (intake === undefined) await planTranscript(store, deps.kinds, document, { id, ...target }, clock.now());
      for (const way of notSetUp(document, deps.kinds, target.platform)) noted({ way, came: 'not_set_up' });
    }
    /** What the operator was told of the ways into this meeting: each once. */
    const told = new Set<string>();
    const host: ConversationHost = {
      async begin(init) {
        const recorder = recorderOf(joinerId);
        // Another way after a drop hears, speaks and records in its own fashion: the conversation's rules are read anew.
        if (conversation !== undefined && spokeBy !== joinerId) {
          const before = conversation;
          conversation = undefined;
          await before
            .then((one) => one.close())
            .catch((error: unknown) => warn(error, 'a dropped way was not closed'));
        }
        spokeBy = joinerId;
        conversation ??= openReceptionistRuntime({
          home,
          slug,
          runtime,
          registry,
          settings: {
            document: async (own) => (await readSettings(own)).document as unknown as ScreeningSettingsDocument,
          },
          store,
          path: {
            channelId: joinerId,
            runtimeId: speech?.runtimeId ?? 'meeting',
            ...(speech ? { realtime: { costMapping: speech.costMapping } } : {}),
            speech: () =>
              meetingSpeech(
                joinerId,
                deps.kinds(joinerId),
                target.platform,
                async () => {
                  const voice = await runtime.resolver.get(slug, 'tts');
                  return voice.ok ? voice.adapterId : undefined;
                },
                async () => (await runtime.choose(slug, 'stt'))?.adapterId,
              ),
            runtimeAudioRecording: recorder !== undefined,
            // The assistant the operator named for this meeting (PANT-3337, D108), or the one a mixed role picked
            // at booking (PANT-3387); never the invitation's text.
            ...(assistant === undefined ? {} : { assistant }),
            ...(assistantFrom === 'mix' || assistantFrom === 'returning' ? { assistantFrom } : {}),
            meeting: {
              ...(presence && { recordSummary: summary.finish }),
              offers: (tool, on) => {
                if (on) offers.add(tool);
                else offers.delete(tool);
              },
              allowed,
              live: heardStop,
              disowned: () => disowned,
              facts: () => ({
                id,
                leaveReason,
                companion: history?.events ?? [],
                ...(unheard.length === 0 ? {} : { unheard }),
                ...(read === undefined ? {} : { research: read.findings }),
              }),
              recordAudio: keepsSound,
              // Covering never puts anybody through: it hosts for an operator who is not there (G5).
              // Taking notes only, it puts nobody through either.
              // Over a Plivo line it cannot bring anybody into the meeting either.
              mayForward:
                !presence &&
                !justNotes() &&
                chosen.polite !== true &&
                joinerId !== PLIVO &&
                expected?.operatorAttends !== true,
              speakingName: receptionistName,
              stance:
                intake !== undefined
                  ? 'host'
                  : stance === 'screen'
                    ? stance
                    : () => (behaviour.stance() === 'host' ? 'host' : 'meeting'),
              silent: behaviour.silent,
              unkept: behaviour.unkept,
              toldOfSound,
              announcement: () =>
                [meetingAnnouncement(names, held?.recording.kept(id)), feedback].filter(Boolean).join(' '),
              // A setup interview ends with its own goodbye, not with the host's "anything else?" (PANT-3307).
              ...(intake === undefined ? { proposeEnd: behaviour.proposeEnd } : {}),
              greeted: greeted !== undefined,
              openingLine: (mode) => behaviour.openingLine(mode),
              wrap: (inner) => behaviour.wrap(inner),
              // The booking's public findings (PANT-3342), read once; never in a setup interview.
              ...(intake === undefined ? { research: () => (findings ??= researchOfMeeting()) } : {}),
            },
          },
          ...(recorder === undefined ? {} : { recorder }),
          // By phone a quiet meeting is no reason to go; the runner's own rules say when it is (PANT-4256).
          limits: roomToListen(meetingLimits(stays(), justNotes() || deps.kinds(joinerId) === 'dial_in'), intake),
          clock,
          warn,
          live,
          operator: {
            operatorSpeech: run.speaks(),
            speak: (sessionId, text) => run.output.speak(sessionId, text),
            terminate: (sessionId, reasonCode) => run.output.terminate(sessionId, reasonCode),
            meeting: {
              ...meetingTakeoverLines(names),
              leaving: meetingLeavingLine(receptionistName),
            },
          },
        });
        held = await conversation;
        const begun = await held.host.begin(intake === undefined ? init : { ...init, intake });
        sessionId = begun.sessionId;
        unheard = [];
        // Somebody had said "stop recording" before this conversation: the live view says so from its start too.
        const silenced = transcript.silenced();
        const session = live.bus.session(sessionId);
        if (silenced !== undefined && session)
          emitSafely(live.bus, {
            ...session,
            type: 'recording.state',
            data: {
              from: 'recording',
              to: 'stopped',
              reason: silenced === 'operator' ? 'operator' : 'caller_request',
            },
          });
        history?.close();
        history = collectCompanion(live.bus, slug, id, () => held?.recording.kept(id)?.notes === true);
        return begun;
      },
    };
    const occurrence = expected && target.link ? await meetings.get(id) : undefined;
    const attendee = async () =>
      occurrence && target.link ? bookedGuest(store, target.link, occurrence.startsAt) : undefined;
    const guests = admission(attendee, (name, waiting) =>
      live.bus.publishKnock({
        scopeId: slug,
        meetingId: id,
        type: 'meeting.knock',
        data: { waiting },
        untrusted: { name: untrustedText(name, 'party') },
      }),
    );
    // Cover for me (s19-ask-first): asks the operator before it stands in. Never in a setup interview.
    const cover = intake === undefined ? await coverFor() : undefined;
    asking = cover;
    async function coverFor(): Promise<CoverAsk | undefined> {
      try {
        const role = settings.cover;
        const own = await createMeetingCoverStore(store, clock.now).get(id);
        const effective = effectiveCover(role, own);
        if (effective.mode !== 'cover') return undefined;
        const listed = occurrence ?? (await meetings.get(id));
        const said = await createMeetingCoverSayStore(store, clock.now).get(id);
        const startsAt = listed === undefined ? Number.NaN : Date.parse(listed.startsAt);
        const title = invitation?.title ?? listed?.title;
        return attachCoverAsk({
          meetingId: id,
          startsAt: Number.isFinite(startsAt) ? startsAt : clock.now(),
          afterMinutes: effective.after_minutes,
          ...(said === undefined ? {} : { said }),
          ...(title === undefined ? {} : { title: oneLine(title) }),
          timeZone,
          spokenName: coverSpoken,
          clock,
          publish: (event) => {
            summary.event(event.data, clock.now());
            live.bus.publishCover({ scopeId: slug, ...event });
          },
          push: async (meetingId) => deps.push?.(slug, meetingId),
          notify: async (text) => deps.notify?.(slug, text),
          link: (meetingId) => deps.coverLink?.(slug, meetingId),
          speak: (line) => ownLine(line, false),
          leave: async () => {
            const held = runs.get(id);
            if (held !== undefined) held.leaving = true;
            await run.leave('operator');
          },
          // It stands in (s19-step-in): the opening, then the recording notice, said as its own lines.
          stepIn() {
            const lines = behaviour.stepIn();
            void (async () => {
              for (const line of lines) await ownLine(line);
            })().catch((error: unknown) => warn(error, 'the cover opening could not be said'));
          },
          // The operator is here (s19-hand-back): the turn being answered plays out, then one status line after a
          // pause in the room, dropped when nobody pauses in 5 seconds. Then notes, as before it covered.
          handBack() {
            const agenda = (() => {
              try {
                return deps.coverAgenda?.(slug, id) ?? [];
              } catch (error) {
                warn(error, 'the agenda could not be read');
                return [];
              }
            })();
            const handed = handBackMeeting({
              behaviour,
              clock,
              spokenName: coverSpoken,
              agenda,
              speak: (line) => ownLine(line),
            });
            handed?.said.catch((error: unknown) => warn(error, 'the hand-back line could not be said'));
            return handed?.catchUp;
          },
          carryOn() {
            behaviour.carryOn();
          },
          warn,
        });
      } catch (error) {
        warn(error, 'cover for me could not ask first');
        return undefined;
      }
    }
    // The people it counts reach the ask too: somebody besides the bots is there, or nobody is.
    const counted: MeetingBehaviour = {
      ...behaviour,
      roster(names, complete) {
        behaviour.roster(names, complete);
        tiles = { names, complete };
        lookForOperator();
      },
      people(others) {
        behaviour.people(others);
        if (others > 0) guestSince ??= clock.now();
        cover?.people(waitingForOperator(others, presence));
      },
      alone() {
        behaviour.alone();
        guestSince = undefined;
        cover?.people(0);
      },
    };
    const run = createMeetingRunner({
      operatorSign: {
        now: () => ({ ...operatorVoice.sign(), ...(liftRefused ? { liftRefused: true } : {}) }),
        onTap: (cb) => void tapped.add(cb),
      },
      ...(presence ? { presence } : {}),
      // People wait for the operator: the quiet rule does not send it away before it may step in (G7).
      ...(cover === undefined
        ? {}
        : {
            holdsQuiet() {
              const now = cover.status();
              return (now.phase === 'waiting' || now.phase === 'asked') && now.waiting > 0;
            },
          }),
      offers: (tool) => offers.has(tool),
      allowed,
      // An interview needs code between the voice and the model, so it hears captions and speaks by TTS.
      ...(intake !== undefined
        ? {}
        : {
            async duplex() {
              // Only listening, it hears the captions, which are what is written down (PANT-4301).
              if (justNotes()) return undefined;
              const resolved = await runtime.resolver.get(slug, 'voice_runtime');
              if (!resolved.ok || liveRuntimeKind(resolved.adapterId) === undefined)
                throw new Error('Meeting voice runtime unavailable');
              speech = resolved.instance as GeminiLiveRuntime;
              return meetingDuplex(speech, () => clock.now());
            },
          }),
      onRuntimeEvent: (id, event) => runtimeEventSink(live.bus, id)(event),
      onKnocks: guests.poll,
      waitForPeople: settings.wait_for_people,
      expectedGuests: expected?.otherAttendees ?? 0,
      scopeId: slug,
      receptionistName,
      answersFor,
      ...(displayName === undefined ? {} : { displayName }),
      ...(names.openingLine === undefined ? {} : { openingLine: names.openingLine }),
      salt,
      joiners,
      async mayEnter(way) {
        const may = await hold.enter(way);
        const other = hold.takenBy();
        if (may === 'taken' && other !== undefined)
          void tellOfOther(other).catch((error: unknown) =>
            warn(error, 'the operator could not be told that another receptionist is in a meeting'),
          );
        return may;
      },
      onWay: ({ joinerId: way, came }) => {
        noted({ way, came });
        const { title } = invitation ?? {};
        const text = came === 'sign_in_required' ? SIGN_IN_LOST_TEXT : doorText(came, title && oneLine(title));
        if (text === undefined || told.has(came)) return;
        told.add(came);
        void deps
          .notify?.(slug, text)
          .catch((error: unknown) => warn(error, 'the operator could not be told what came of a way into a meeting'));
      },
      clock,
      store: port,
      host,
      events: live.bus,
      onSpeech: (sessionId, speaker) => runtimeEventSink(live.bus, sessionId)({ type: 'speech', speaker }),
      admitWaitSeconds: settings.admit_wait_seconds,
      operatorWaitSeconds: settings.operator_wait_seconds,
      rejoinSeconds: settings.rejoin_seconds,
      maxMinutes: stays,
      guestWaitMinutes: () => settings.guest_wait_minutes,
      guestAlertMinutes: () => settings.guest_alert_minutes,
      onlyNotes: justNotes,
      sentForNotes: () => justNotes() && chosen.stanceFrom !== 'operator',
      listened: () => listened || hushed(),
      ...(keepsSound ? { keepSound: true } : {}),
      // It was in there before a restart: what it comes back to may be an empty room.
      ...(again?.continues === undefined ? {} : { cameBack: true }),
      // Back after a restart it takes the call it held before, as after a line that dropped.
      ...(again?.heldCall === true || (await lastCallAllowed(store, id)) ? { lastCall: true } : {}),
      onCall: (meetingId, callId) =>
        void noteCall(store, meetingId, callId, clock.now()).catch((error: unknown) =>
          warn(error, 'the call into a meeting could not be written down'),
        ),
      onAnnounced: (meetingId) => {
        const hooks = held?.recording;
        hooks?.announced(meetingId);
      },
      soundKept: (meetingId) => held?.recording.kept(meetingId)?.audio ?? false,
      onStopAsked: (meetingId, words) => {
        lastSaid = words;
        void held?.recording.askedToStop(meetingId);
      },
      onSaid: (sessionId, line) => held?.noteSaid(sessionId, line),
      onOpening: (sessionId, line) => held?.noteOpening(sessionId, line),
      onUnheard: ({ since, until }) => {
        if (until === undefined) unheard.push({ since });
        else unheard = unheard.map((one) => (one.until === undefined ? { ...one, until } : one));
      },
      // Told once, on the usual way; the live page shows it by itself (PANT-4301).
      onDeaf: (news) => {
        const title = invitation?.title;
        const text = deafNotice(news, {
          ...(title === undefined ? {} : { title: oneLine(title) }),
          timeZone,
          soundKept: held?.recording.kept(id)?.audio === true,
          answersFor,
        });
        void deps
          .notify?.(slug, text)
          .catch((error: unknown) => warn(error, 'the operator could not be told that a meeting is not heard'));
      },
      // Told once that nobody came to the meeting it hosts (PANT-4933).
      onNoGuest: (news) => {
        const title = invitation?.title;
        const text = noGuestNotice(news, {
          ...(title === undefined ? {} : { title: oneLine(title) }),
          timeZone,
          now: clock.now(),
        });
        void deps
          .notify?.(slug, text)
          .catch((error: unknown) => warn(error, 'the operator could not be told that the guest has not come'));
      },
      holds: (sessionId) => held?.holds(sessionId) ?? false,
      forwards: forwardReports(live.bus),
      onLeaving: (_id, reason) => {
        leaveReason = reason;
        // Sent away, that stays the reason to be gone whatever else ends the meeting meanwhile.
        noteLeaving(behaviour.goesAway() && reason !== 'removed' ? 'asked_to_leave' : reason);
      },
      // Who allowed their own video into the room picture, on the stream and stored with the call; no picture.
      onRoomAllow: (sessionId, change) => {
        const session = live.bus.session(sessionId);
        if (!session) return;
        const untrusted = { name: untrustedText(change.name, 'party') };
        const { by: via, notAllowed } = change;
        if (change.kind === 'allowed' && via !== 'left')
          emitSafely(live.bus, { ...session, type: 'room.allowed', data: { via, notAllowed }, untrusted });
        else if (change.kind === 'stopped')
          emitSafely(live.bus, { ...session, type: 'room.stopped', data: { via, notAllowed }, untrusted });
      },
      onText: (_id, media) => {
        const held = runs.get(id);
        if (held === undefined || held.intro !== undefined) return;
        const networking = createMeetingNetworkingStore(store, clock.now);
        const names = [meetingDisplayName(receptionistName, displayName), receptionistName];
        held.intro = attachIntroDrop({
          meetingId: id,
          slug,
          media: media.sendChat
            ? {
                ...media,
                sendChat: async (line) => {
                  if (!allowed('send_chat')) throw new Error('Chat disabled');
                  await media.sendChat?.(line);
                },
              }
            : media,
          bus: live.bus,
          networking: async () => (await networking.mode(id)) === 'networking',
          config: async () => {
            const { networking: intro } = meetingsOf((await readSettings(store)).document);
            return {
              text: intro.intro_text ?? '',
              links: intro.intro_links,
              // Only listening, it posts nothing by itself: the operator says yes to this one (PANT-4301).
              post: behaviour.listens() ? 'ask' : intro.intro_post,
              names,
              chatInvites: intro.chat_invites,
            };
          },
          claim: (room) => networking.claim(id, room),
          record: (room, outcome) => networking.record(id, room, outcome),
          notify: async (to, text) => deps.notify?.(to as Slug, text),
          warn,
          now: clock.now,
        });
      },
    }).start({
      meetingId: id,
      source,
      target,
      behaviour: counted,
      ...(expected === undefined ? {} : { scheduledEnd: expected.scheduledEnd }),
    });

    // A removal of the receptionist waits for the meeting, then ends it, as it does for a call.
    const release = live.hold(slug, {
      // Every join asks the registry first, which says the receptionist is being removed. A meeting it
      // is in goes on for now; one it still waits for at the door is let go at once.
      refuse() {
        if (!inside) void run.leave('drain');
      },
      activeCalls: () => (runs.has(id) ? 1 : 0),
      async stop() {
        void run.leave('drain');
        await finished;
      },
    });
    // Another choice for this meeting or its calendar holds within seconds, wherever it was made (PANT-4301). It is
    // read from the file, so every surface and process reaches it. The receptionist's own is for the next meeting.
    let choosing = false;
    let asked = false;
    const syncLiftRefused = () => {
      if (liftRefused && !behaviour.quieted() && behaviour.stance() !== 'notes') {
        liftRefused = false;
        notifyPeople();
      }
    };
    const follow = () => {
      if (intake !== undefined) return;
      asked = choosing;
      if (choosing) return;
      choosing = true;
      const from = orders;
      void write()
        .then(async () => ({ next: await chosenNow(), quiet: (await runQuiet(store, id, clock.now())).quiet }))
        .then(({ next, quiet }) => {
          // Told something in the room meanwhile, or that is not written yet: this reading is older than that.
          if (from !== orders || unwritten.length > 0) return;
          if (JSON.stringify(quiet) !== JSON.stringify(behaviour.quiet())) {
            behaviour.setQuiet(quiet);
            if (quiet === undefined && liftRefused) {
              liftRefused = false;
              notifyPeople();
            }
            if (quiet?.kind === 'rest') onlyListens();
          }
          // Chosen here while it runs: from now on it speaks without being called by its name.
          const speaks = next.stanceFrom === 'meeting' && (next.stance === 'meeting' || next.stance === 'host');
          const withoutName = speaks && (chosen.stanceFrom !== 'meeting' || next.stance !== chosen.stance);
          const same = next.stance === chosen.stance && next.polite === chosen.polite;
          if (same && next.answersToName === chosen.answersToName && !withoutName) {
            chosen = next;
            syncLiftRefused();
            return;
          }
          const covers = presence !== undefined && next.stance === chosen.stance;
          chosen = next;
          if (chosen.polite === true) onlyListens();
          if (chosen.stance === 'notes') {
            onlyListens();
            // Nobody is stood in for either: the cover waiting to start, or hosting, is over (s19-ask-first).
            asking?.listenOnly();
          }
          // Joined to screen, it keeps those rules to the end: only listening is open to it then.
          const kept = stance === 'screen' && next.stance !== 'notes' && next.polite !== true ? stance : next.stance;
          behaviour.choose({
            stance: covers ? 'meeting' : kept,
            answersToName: next.answersToName,
            ...(withoutName ? { withoutName } : {}),
            ...(next.polite === true && !covers ? { polite: true } : {}),
          });
          syncLiftRefused();
        })
        .catch((error: unknown) => warn(error, 'how it should be in this meeting could not be read again'))
        .finally(() => {
          choosing = false;
          if (asked) follow();
        });
    };
    const choices = clock.setInterval(() => {
      follow();
      tellIfLate();
    }, CHOICE_EVERY_MS);
    const finished = run.done
      .finally(() => clock.clearInterval(choices))
      .then(async (result) => {
        if (result.state !== 'failed' || result.reason !== 'no_line_free') return;
        const meeting = await createMeetingStore(store).get(id);
        if (meeting !== undefined) await deps.notify?.(slug, noLineText(meeting, bookingOf(document).time_zone));
      })
      .catch((error: unknown) => warn(error, 'a meeting ended with a failure'))
      .then(async () => {
        history?.close();
        cover?.close();
        const intro = runs.get(id)?.intro;
        intro?.close();
        await intro?.drop.settled();
        if (!disowned) await wrapUp();
        await closeAll(slug, opened);
        runs.delete(id);
        release();
      });
    /** What is done with a meeting that is over. */
    const wrapUp = async () => {
      // A networking meeting's contacts are harvested as held drafts for the operator (PANT-2759).
      if (deps.harvest !== undefined && inside) {
        const mode = await createMeetingNetworkingStore(store)
          .mode(id)
          .catch(() => 'standard' as const);
        if (mode === 'networking')
          await deps.harvest(slug, id).catch((error: unknown) => warn(error, 'contacts could not be harvested'));
      }
      // Kept out, removed, or ended early: the operator is offered local capture, once (PANT-2763).
      if (deps.fallback !== undefined) {
        await deps.fallback(slug, id).catch((error: unknown) => warn(error, 'the fallback offer could not be made'));
      }
      await clearCalls(store, id).catch((error: unknown) => warn(error, 'the calls of a meeting were not cleared'));
      await endRun(store, id).catch((error: unknown) => warn(error, 'a meeting that is over could not be cleared'));
    };
    runs.set(id, {
      agenda,
      ...(presence ? { presence } : {}),
      guests,
      slug,
      run,
      store,
      joiners,
      seat: takesSeat(joiners),
      notesUntil: () => (listened || hushed() ? expected?.scheduledEnd : undefined),
      leaving: false,
      finished,
      follow,
      isMe,
      operatorSeen,
      isSeen: () => chosen.operator === 'seen',
      ...(cover === undefined ? {} : { cover }),
      brief: () => (read?.findings ?? []).map((finding) => finding.claim),
    });
    return first;
  };

  /** Tells the operator's stream why a meeting switched on did not sit in, or stopped listening. */
  const listeningStopped = (slug: Slug, meetingId: string, reason: 'no_inside_role' | 'way_in_cannot_sit_in') => {
    try {
      live.bus.publishMeeting({
        scopeId: slug,
        meetingId,
        type: 'meeting.state',
        data: { state: 'listening_stopped', reason },
      });
    } catch {
      // An invalid event is counted by the bus and dropped; it never fails a meeting.
    }
  };

  /**
   * The inside step for a meeting the assistant sits in (s18-notice): it reads the call with the brief, the agenda
   * and the inside levels granted for the operator alone, within the limits, and its notes go to the operator's
   * stream only. Without a model it does not run; sitting in goes on all the same.
   *
   * The limits are the meeting receptionist's, each overridden by the internal role's own value when it sets one
   * (PANT-3493). When the role's settings cannot be read the step does not start: an override may be the stricter.
   */
  const insideStepFor = async (
    {
      slug,
      store,
      brief,
      agenda,
    }: { slug: Slug; store: ReceptionistStore; brief: readonly string[]; agenda: readonly string[] },
    id: string,
    settings: MeetingSettings,
    inside: InsideAssistant | undefined,
    wall?: InsideOutput,
  ): Promise<InsideStep | undefined> => {
    const limits = await noticeLimitsFor(home, { slug, store, companion: settings.companion }, inside);
    if (limits.notesPerCall === 0) return undefined;
    const model = await deps.runtime().resolver.get(slug, 'llm');
    if (!model.ok) return undefined;
    const sources = await noticeSources({ brief, agenda, search: levelSearchFor(store, 'operator_only') });
    const events = noticeEvents(live.bus, slug, id);
    return createInsideStep({
      llm: model.instance as LlmAdapter,
      timers: clock,
      sources,
      limits,
      ...events,
      onNote(note) {
        // Every string the inside step writes goes to the call's wall first: the outside step can never carry it.
        wall?.register(note.text);
        for (const source of note.sources) wall?.register(source.text);
        events.onNote(note);
        deps.privateNote?.(slug, id, note, settings.companion.private_note);
      },
    });
  };

  /**
   * The call screen's points step for a meeting the assistant sits in (s24-points): it runs only while the listening
   * gate allows it and under the screen's one spend per call (`screen.spend_cents`), and registers every string with
   * the meeting's wall before it is published. Without a model or the screen room it does not run.
   */
  const pointsStepFor = async (
    held: Live,
    id: string,
    document: Parameters<typeof screenOf>[0],
  ): Promise<PointsStep | undefined> => {
    const room = deps.screen;
    if (room === undefined) return undefined;
    const model = await deps.runtime().resolver.get(held.slug, 'llm');
    if (!model.ok) return undefined;
    const screen = screenOf(document);
    // `screen.lookup.auto` (s24-research, off by default): every candidate host is looked up once, within the cap.
    const looked = new Set<string>();
    const lookUp = (candidate: KeptCandidate) => {
      const host = lookupHost(candidate.text);
      if (host === undefined || looked.has(host)) return;
      looked.add(host);
      void lookupOf(deps.runtime().resolver, held.slug)
        .then((lookup) =>
          room.access(held.slug).lookup(id, { text: host, candidateId: candidate.id }, lookup, screen.spend_cents),
        )
        .catch((error: unknown) => deps.warn(held.slug, error, 'a lookup of the call screen failed'));
    };
    return roomPointsStep(room, live.bus, {
      slug: held.slug,
      meetingId: id,
      llm: model.instance as LlmAdapter,
      timers: clock,
      limitCents: screen.spend_cents,
      agenda: () => deps.coverAgenda?.(held.slug, id) ?? [],
      ...(screen.lookup_auto ? { candidate: lookUp } : {}),
    });
  };

  /**
   * The call screen's ask step for a meeting the assistant sits in (s24-ask-cardea): the operator's questions reach
   * it through the screen room. It reads the call, the brief, the s18 notes, the operator's own notes and the inside
   * levels granted for the operator alone, under the screen's one spend per call. Without a model or the screen room
   * it does not run.
   */
  const askStepFor = async (
    held: Live,
    id: string,
    document: Parameters<typeof screenOf>[0],
  ): Promise<AskStep | undefined> => {
    const room = deps.screen;
    if (room === undefined) return undefined;
    const model = await deps.runtime().resolver.get(held.slug, 'llm');
    if (!model.ok) return undefined;
    const search = levelSearchFor(held.store, 'operator_only');
    return roomAskStep(room, live.bus, {
      slug: held.slug,
      meetingId: id,
      llm: model.instance as LlmAdapter,
      limitCents: screenOf(document).spend_cents,
      afterStop: screenOf(document).ask_after_stop,
      sources: {
        brief: () => held.brief(),
        notes: () =>
          (room.access(held.slug).meeting(id)?.notes ?? []).flatMap((note) =>
            note.note === undefined ? [] : [{ id: note.id, text: note.note.text }],
          ),
        ownNotes: () => createScreenNoteStore(held.store).list(id),
        knowledge: (question) => insideKnowledge(search, question),
      },
    });
  };

  /**
   * Whether the meeting's companion switch is on and the internal assistant now sits in it. Off, it leaves as it
   * always has; on without an inside role, or on a way in that cannot sit in, it leaves and the stream says why.
   */
  const sitsIn = async (held: Live, id: string): Promise<boolean> => {
    const stored = await createMeetingStore(held.store).get(id);
    if (stored === undefined) return false;
    const { document } = await readSettings(held.store);
    const settings = meetingsOf(document);
    const { companion, room } = await companionOf(
      createMeetingCompanionStore(held.store, () => clock.now()),
      {
        id,
        eventUid: stored.eventUid,
        ...(stored.operatorAttends === undefined ? {} : { operatorAttends: stored.operatorAttends }),
      },
      settings.companion,
    );
    if (companion !== 'on') return false;
    const inside = await insideAssistant(home).catch(() => undefined);
    if (inside === undefined) {
      listeningStopped(held.slug, id, 'no_inside_role');
      return false;
    }
    // The call's wall (s18-room-writer): only when a line may reach the room is there an outside step to keep apart.
    // With the call screen it is the screen room's wall of the meeting, which its points are registered with too.
    const output = roomOutputOf(settings.companion.room_voice, room);
    const wall = deps.screen?.wall(held.slug, id) ?? (output === undefined ? undefined : createCallWall());
    const step = await insideStepFor({ ...held, brief: held.brief() }, id, settings, inside, wall).catch(
      (error: unknown) => {
        deps.warn(held.slug, error, 'the inside step could not start; the assistant sits in without it');
        return undefined;
      },
    );
    // What a "say: …" line may not carry: the values `calls.live.say` checks, read once as it sits in.
    const held_ = await heldSecretsOf(deps.runtime(), deps.registry, held.slug).catch((error: unknown) => {
      deps.warn(
        held.slug,
        error,
        'the held values could not be read; "say:" lines are checked for secret-shaped text only',
      );
      return undefined;
    });
    // The operator's own notes are inside text too (s24-own-notes): the kept ones and every new one go to this one wall
    // of the meeting, whether speaking up is on or not. When they cannot be read, nothing speaks up.
    const notesOnWall =
      wall === undefined
        ? false
        : await ownNotesToWall({ bus: live.bus, store: held.store }, held.slug, id, wall).then(
            (stop) => {
              void held.finished.then(stop);
              return true;
            },
            (error: unknown) => {
              deps.warn(held.slug, error, 'your own notes could not be read; nothing is said in the room');
              return false;
            },
          );
    const speakUp =
      output === undefined || wall === undefined || !notesOnWall
        ? undefined
        : await speakUpFor(held, id, settings, output, wall, inside.name).catch((error: unknown) => {
            deps.warn(held.slug, error, 'speaking up could not start; nothing is said in the room');
            return undefined;
          });
    const points = await pointsStepFor(held, id, document).catch((error: unknown) => {
      deps.warn(held.slug, error, 'the points step could not start; the assistant sits in without it');
      return undefined;
    });
    const ask = await askStepFor(held, id, document).catch((error: unknown) => {
      deps.warn(held.slug, error, 'the ask step could not start; the assistant sits in without it');
      return undefined;
    });
    const hearing =
      step === undefined && points === undefined && ask === undefined
        ? undefined
        : {
            hear(line: { text: string }) {
              // Every line said is what the wall compares the screen's strings with (s24-points); with speaking
              // up on, the room's hearing tells the wall instead.
              if (speakUp === undefined) wall?.heard(line.text);
              step?.hear(line);
              points?.hear(line);
              ask?.hear(line);
            },
            stop() {
              step?.stop();
              points?.stop();
              // The operator may still ask about what was heard before (proposed D125 (1)).
              ask?.stopHearing();
            },
          };
    const replies = repliesFor(held, id, held_?.secrets, speakUp?.speakUp);
    const sat = await held.run.sitIn({
      name: inside.name,
      // A guest typing a reply in the meeting chat changes nothing; the attempt is recorded.
      chatReply() {
        replies.ignored('meeting_chat');
        void recordIgnored(held, id);
      },
      ...(hearing === undefined ? {} : { inside: hearing }),
      ...(speakUp === undefined ? {} : { room: speakUp.room }),
      ...(settings.companion.announcement === undefined ? {} : { announcement: settings.companion.announcement }),
      ...(settings.companion.not_person_line === undefined
        ? {}
        : { notPersonLine: settings.companion.not_person_line }),
    });
    if (!sat) {
      points?.stop();
      ask?.stop();
      listeningStopped(held.slug, id, 'way_in_cannot_sit_in');
      return false;
    }
    // Nothing else of the receptionist's speaks or posts now: no intro to the chat, no cover asks.
    held.intro?.drop.decline();
    if (step !== undefined) {
      held.inside = step;
      replies.attachInside(step);
      void held.finished.then(() => step.stop());
    }
    if (points !== undefined) void held.finished.then(() => points.stop());
    // After the call the step hears nothing more, yet still answers from what it heard, while the gate allows it.
    if (ask !== undefined) void held.finished.then(() => ask.stopHearing());
    if (speakUp !== undefined) {
      held.speakUp = speakUp.speakUp;
      // Held asks reach the outside step; "stay quiet" stops it and drops what waits.
      replies.attachOutside(speakUp.outside);
      void held.finished.then(() => speakUp.speakUp.stop());
    }
    held.replies = replies;
    return true;
  };

  /**
   * Speaking up in one meeting (s18-speak-up): the outside step reads the call and the outside levels behind the
   * wall, and a line it writes reaches the room in a pause, within the role's limits, after the operator's yes in
   * ask mode. Every step goes to the operator's stream and the audit; the line's words to the operator only.
   */
  const speakUpFor = async (
    held: Live,
    id: string,
    settings: MeetingSettings,
    output: { mode: 'ask' | 'auto'; via: RoomLineVia },
    wall: ReturnType<typeof createCallWall>,
    name: string,
  ) => {
    const model = await deps.runtime().resolver.get(held.slug, 'llm');
    if (!model.ok) return undefined;
    const { store } = held;
    const outside = createOutsideStep({
      llm: model.instance as LlmAdapter,
      reader: outsideReader(store),
      wall,
      now: () => clock.now(),
      onRefused: recordWallRefusal(store, store.receptionistId, id),
    });
    const operators = new Set(settings.cover.operator_names.map(plain).filter(Boolean));
    let lines = 0;
    const speakUp = createSpeakUp({
      ...output,
      limits: {
        linesPerCall: settings.companion.room_lines_per_call,
        gapMs: settings.companion.room_line_gap_minutes * MINUTE,
        pauseMs: settings.companion.room_pause_seconds * 1000,
      },
      timers: clock,
      name,
      outside,
      deliver: (text, via) => held.run.companionRoomLine?.(text, via) ?? Promise.resolve(false),
      record: (event) => recordRoomLine(held, id, output.via, event),
      newId: () => `r${++lines}`,
    });
    return {
      speakUp,
      outside: { askAbout: outside.askAbout, stop: () => speakUp.stop() },
      room: {
        heard(line: { text: string; speaker?: string }) {
          // What somebody really said is never inside text, even when a note quotes it.
          wall.heard(line.text);
          const operator = line.speaker !== undefined && operators.has(plain(line.speaker));
          outside.hear({ who: operator ? 'Host' : (line.speaker ?? 'Somebody'), operator, text: line.text });
          speakUp.heard(line);
        },
        speaking: (othersSpeaking: boolean) => speakUp.speaking(othersSpeaking),
        stop: () => speakUp.stop(),
      },
    };
  };

  /** One step of a room line: to the operator's stream, the line's words marked untrusted, and the audit. */
  const recordRoomLine = (held: Live, id: string, via: RoomLineVia, event: RoomLineEvent) => {
    const at = clock.now();
    try {
      live.bus.publishCompanion({
        scopeId: held.slug,
        meetingId: id,
        type: 'companion.room_line',
        audience: 'operator_only',
        data: {
          lineId: event.lineId,
          state: event.state,
          via,
          ...('by' in event ? { by: event.by } : {}),
          ...(event.state === 'dropped' ? { reason: event.reason } : {}),
          ...(event.state === 'pending' ? { until: new Date(event.until).toISOString() } : {}),
        },
        untrusted: 'text' in event ? { line: untrustedText(event.text, 'assistant') } : {},
      });
    } catch {
      // An invalid event is counted by the bus and dropped; it never fails a meeting.
    }
    if (event.state === 'pending') deps.roomLine?.(held.slug, id, { lineId: event.lineId, text: event.text });
    // The yes is audited where it is given, with who and from where.
    if (event.state === 'pending' || event.state === 'approved') return;
    void writeAudit(held.store, {
      kind: MEETING_ACTION,
      actor: 'system',
      receptionistId: held.store.receptionistId,
      subjectId: id,
      action: `companion_room_line_${event.state}`,
      at: new Date(at).toISOString(),
    }).catch((error: unknown) => deps.warn(held.slug, error, 'a room line could not be recorded'));
  };

  /** The replies of one meeting the assistant sits in: every one goes to the operator's stream, never its text. */
  const repliesFor = (
    held: Live,
    id: string,
    secrets: readonly string[] | undefined,
    speakUp: SpeakUp | undefined,
  ): CompanionReplies =>
    createCompanionReplies({
      clock,
      // Unread, only secret-shaped text is refused, as the warning at sit-in says.
      secrets: () => secrets ?? [],
      latestNote: () => held.inside?.notes.at(-1)?.id,
      decline: () => speakUp?.decline() ?? false,
      async say(line) {
        const said = (await held.run.companionSay?.(line)) ?? false;
        // A line the operator had said is never said again by speaking up.
        if (said) speakUp?.said(line);
        return said;
      },
      publish(event) {
        live.bus.publishCompanion({
          scopeId: held.slug,
          meetingId: id,
          type: 'companion.state',
          audience: 'operator_only',
          data: {
            step: 'reply',
            ...event,
            ...(['useful', 'not_useful', 'stay_quiet', 'read', 'ask_about', 'say'].includes(event.reply ?? '') &&
            event.result === 'applied' &&
            held.inside?.notes.length
              ? { noteId: held.inside.notes.at(-1)?.id }
              : {}),
          },
        });
      },
    });

  /** A reply-like message the companion did not take, as one audit row with no actor but the system. */
  const recordIgnored = (held: Live, id: string) =>
    writeAudit(held.store, {
      kind: MEETING_ACTION,
      actor: 'system',
      receptionistId: held.store.receptionistId,
      subjectId: id,
      action: 'companion_reply_ignored',
      at: new Date(clock.now()).toISOString(),
    }).catch((error: unknown) => deps.warn(held.slug, error, 'an ignored reply could not be recorded'));

  /**
   * Joins a meeting that was moved to `joining`: an invitation by the calendar loop, or any that is walked into again
   * after the service was cut off (`again`). What fails before the door fails the meeting.
   */
  const enterStored = async (
    slug: Slug,
    meeting: StoredMeeting,
    target: MeetingTarget,
    again?: Resumed,
  ): Promise<void> => {
    const { id, platform, eventUid } = meeting;
    let from: Opened | undefined;
    let giveBack = () => {};
    try {
      if (closing !== undefined) throw new MeetingRefusal('The service is stopping.');
      await assertInstallCapacity();
      from = await openFor(slug, platform, id);
      giveBack = await claimSeat(from.joiners);
      const resumed = again === undefined ? {} : { again, notes: again.purpose === 'notes' };
      if (meeting.origin === 'operator') {
        // Joined by hand: it has no invitation, and its time runs from when it was asked for.
        const until = plannedEnd(
          meeting,
          staysFor(from.document, again?.listened === true || (await onlyNotes(from.store, from.settings, id))),
        );
        const left = Math.max(1, Math.ceil((until - clock.now()) / MINUTE));
        const way = { platform, ...target };
        await enter(slug, from, { id, source: sourceOf(way), target: way, maxMinutes: left, ...resumed });
        return;
      }
      // One of the operator's own meetings (PANT-4248): it only takes notes there, whatever its own stance is.
      const notes = await isForNotes(from.store, id);
      await enter(slug, from, {
        id,
        ...(notes ? { notes } : {}),
        source: { eventUid },
        // Nothing of theirs is called without their yes to that (`meetings.dial_in.notes`), whatever way would be next.
        target: {
          platform,
          ...(notes && !from.settings.dial_in.notes ? (({ dialIn: _never, ...rest }) => rest)(target) : target),
        },
        ...resumed,
        expected: {
          scheduledEnd: Date.parse(meeting.endsAt),
          ...(meeting.otherAttendees === undefined ? {} : { otherAttendees: meeting.otherAttendees }),
          operatorAttends: meeting.operatorAttends === true,
        },
        invitation: {
          ...(meeting.agenda ? { agenda: meeting.agenda } : {}),
          ...(meeting.title === undefined ? {} : { title: meeting.title }),
          ...(meeting.organiser === undefined ? {} : { organiser: meeting.organiser }),
        },
      });
    } catch (error) {
      if (from !== undefined) await closeAll(slug, from.opened);
      deps.warn(slug, error, 'a meeting that was due could not be joined');
      const [to, reason] =
        closing !== undefined
          ? (['ended', 'drain'] as const)
          : error instanceof CapacityRefusal
            ? (['failed', 'busy'] as const)
            : (['failed', 'provider_error'] as const);
      const failed = await withReceptionistFile(home, slug, async (store) => {
        // Nobody got in, and the service may have its own transcript all the same (PANT-4312).
        const { document } = await readSettings(store);
        await planTranscript(store, deps.kinds, document, { id, platform, ...target }, clock.now());
        return createMeetingStore(store, () => clock.now()).move(id, to, { reason });
      });
      meetingPublisher(slug, live.bus)(failed);
    } finally {
      giveBack();
    }
  };

  /** The operator wants it out: written first, so no start goes back in when the service is cut off meanwhile. */
  const wantedOut = (held: Live, id: string, reason: LeaveReason) =>
    noteRunLeaving(held.store, id, reason, new Date(clock.now()).toISOString()).catch((error: unknown) =>
      deps.warn(held.slug, error, 'that a meeting is to be left could not be written'),
    );
  /** The next meeting waits: one it only takes notes in, and that is over by its invitation, makes room for it. */
  const makeRoom = (slug: Slug): void => {
    const [next] = [...runs.entries()]
      .filter(([, one]) => one.slug === slug && (one.notesUntil() ?? Number.POSITIVE_INFINITY) <= clock.now())
      .sort(([, a], [, b]) => (a.notesUntil() ?? 0) - (b.notesUntil() ?? 0));
    if (next === undefined) return;
    const [id, over] = next;
    if (over.leaving) return;
    over.leaving = true;
    void wantedOut(over, id, 'scheduled_end').then(() => over.run.leave('scheduled_end'));
  };

  /** Counts a join until it stands, so that a service that stops waits for it. */
  const counted = async <T>(started: Promise<T>): Promise<T> => {
    starting.add(started);
    try {
      return await started;
    } finally {
      starting.delete(started);
    }
  };

  /**
   * A service that was killed leaves its calls in the meetings (PANT-4256): each is ended by its id before anything is
   * dialled again, so that nobody sits in a meeting twice. One that cannot be ended is said, and written off: its own
   * stream is gone, and so it ends.
   */
  const endOldCalls = async (
    slug: Slug,
    store: ReceptionistStore,
    document: SettingsDocument,
    warn: (error: unknown, message: string) => void,
    elsewhere: ReadonlySet<string>,
  ): Promise<void> => {
    const calls = await openCalls(store, elsewhere);
    if (calls.length === 0) return;
    const phones = joinerChoices(document, deps.kinds).filter(({ kind }) => kind === 'dial_in');
    const opened = await openedJoiners(slug, deps.runtime(), document, warn);
    try {
      const phone = opened.joiners.find(({ id }) => phones.some((one) => one.id === id))?.joiner;
      for (const callId of calls) {
        await phone
          ?.endCall?.(callId)
          .catch((error: unknown) => warn(error, 'an old call into a meeting was not ended'));
        await forgetCall(store, callId);
      }
    } finally {
      await opened.close();
    }
  };

  /**
   * Picks up what an earlier run left open: its words are stored, its calls ended, and each meeting closed, or kept in
   * `cutOff` to be walked into again. `elsewhere`: the meetings to leave alone, for another Cardea is in them.
   */
  const pickUp = async (slug: Slug, store: ReceptionistStore, elsewhere: ReadonlySet<string>): Promise<void> => {
    const warn = (error: unknown, message: string) => deps.warn(slug, error, message);
    // First the words, whatever becomes of the meeting.
    const calls = await storeUnfinished(store, warn, localRecordingsOf(home, slug), elsewhere);
    const { document } = await readSettings(store);
    const settings = meetingsOf(document);
    const rejoins = settings.rejoin_seconds > 0;
    const stays = async (db: Store, id: string, listened: boolean) =>
      staysFor(document, listened || (await onlyNotes(db, settings, id)));
    const called = await calledMeetings(store);
    await endOldCalls(slug, store, document, warn, elsewhere);
    const again: Resumed[] = [];
    const lost = await createMeetingStore(store, () => clock.now()).closeAbandoned(async (tx, meeting, target) => {
      const resumed = await goesOn(tx, meeting, target, { now: clock.now(), rejoins, stays, calls });
      if (resumed !== undefined) again.push({ ...resumed, heldCall: called.has(meeting.id) });
      return resumed !== undefined;
    }, elsewhere);
    if (lost.length === 0 && again.length === 0) return;
    const joiners = await openedJoiners(slug, deps.runtime(), document, warn);
    // The way that was live is out before any goes in again, whichever is first in the order now (PANT-4311).
    const goesBack: Resumed[] = [];
    for (const one of again) {
      const { id, joinerId } = one.meeting;
      const used = deps.kinds(joinerId ?? '') === 'dial_in' ? undefined : joinerId;
      try {
        await joiners.joiners.find((joiner) => joiner.id === used)?.joiner.leave(id, 'lost');
        goesBack.push(one);
      } catch (error) {
        warn(error, 'the way that was in a meeting could not be ended, so nothing goes back in');
        lost.push(await createMeetingStore(store, () => clock.now()).move(id, 'failed', { reason: 'lost' }));
      }
    }
    if (goesBack.length > 0) cutOff.set(slug, goesBack);
    lost.forEach(meetingPublisher(slug, live.bus));
    for (const { id, joinerId } of lost) {
      const used = joiners.joiners.find((one) => one.id === joinerId);
      await used?.joiner.leave(id, 'lost').catch((error: unknown) => warn(error, 'a lost meeting was not left'));
    }
    await joiners.close();
  };

  /** Meetings that another Cardea seemed to be in when this one started. It may have been killed a moment before. */
  const heldBefore = new Map<Slug, Set<string>>();
  let looking = false;
  /** Looks again whether whoever was in them still is, and picks up those that nobody is in any more. */
  const lookAgain = async (): Promise<void> => {
    if (looking || closing !== undefined) return;
    looking = true;
    try {
      for (const [slug, before] of [...heldBefore]) {
        await withReceptionistFile(home, slug, async (store) => {
          const still = await heldElsewhere(store);
          const free = new Set([...before].filter((id) => !still.has(id)));
          if (free.size === 0) return;
          // Everything else is this run's own by now, or somebody else's.
          const open = await store.all<{ id: string }>(
            `select id from meetings where state in ('joining', 'in_meeting') union select meeting_id from meeting_live
               union select meeting_id from meeting_phone_calls`,
          );
          const others = open.map(({ id }) => id).filter((id) => !free.has(id) || runs.has(id));
          await pickUp(slug, store, new Set(others));
          // Only now: what could not be picked up is tried again.
          const kept = [...before].filter((id) => still.has(id));
          if (kept.length === 0) heldBefore.delete(slug);
          else heldBefore.set(slug, new Set(kept));
        }).catch((error: unknown) => deps.warn(slug, error, 'a meeting another run was in could not be picked up'));
        goBackIn(slug);
      }
    } finally {
      looking = false;
    }
  };
  const goBackIn = (slug: Slug): void => {
    const again = cutOff.get(slug) ?? [];
    cutOff.delete(slug);
    for (const resumed of again) {
      void counted(enterStored(slug, resumed.meeting, resumed.target, resumed)).catch((error: unknown) =>
        deps.warn(slug, error, 'a meeting the service was cut off from could not be recorded'),
      );
    }
  };
  let lookTimer: unknown;

  let timer: unknown;
  let checking = false;
  const checkFollowUps = async () => {
    if (checking || closing || !deps.followUpSlugs) return;
    checking = true;
    try {
      for (const slug of await deps.followUpSlugs()) {
        if (closing) return;
        try {
          await joinFollowUp(home, slug, clock.now(), async (host, wanted, feedback) => {
            if (!closing)
              await begin(host, wanted, { actor: 'operator', via: 'cli', confirmedVia: 'prompt' }, feedback);
          });
        } catch (error) {
          deps.warn(slug, error, 'Could not start the setup follow-up');
        }
      }
    } catch (error) {
      deps.warn('install', error, 'Could not check setup follow-ups');
    } finally {
      checking = false;
    }
  };
  return {
    home,

    async insideFeed(slug, meetingId) {
      return withReceptionistFile(home, slug, async (store) => {
        const settings = meetingsOf((await readSettings(store)).document);
        if (!settings.companion.capture_feed) return undefined;
        const held = runs.get(meetingId);
        if (held?.slug === slug && held.inside !== undefined && held.inside.stopped === undefined)
          return { step: held.inside, own: false };
        const meeting = await createMeetingStore(store).get(meetingId);
        if (meeting === undefined) return undefined;
        // Let lookup errors reach the capture handler so it skips the feed instead of bypassing a stricter role limit.
        const inside = await insideAssistant(home);
        const step = await insideStepFor(
          { slug, store, brief: [], agenda: meeting.agenda ?? [] },
          meetingId,
          settings,
          inside,
        );
        return step === undefined ? undefined : { step, own: true };
      });
    },

    async start(slugs) {
      for (const slug of slugs) {
        try {
          await withReceptionistFile(home, slug, async (store) => {
            // Another Cardea on the same data may be in a meeting now: that one is not cut off (PANT-4311).
            const elsewhere = await heldElsewhere(store);
            if (elsewhere.size > 0) heldBefore.set(slug, elsewhere);
            await pickUp(slug, store, elsewhere);
          });
        } catch (error) {
          deps.warn(slug, error, 'the meetings left open by an earlier run could not be closed');
        }
      }
    },

    async watch(slugs) {
      if (deps.followUpSlugs && timer === undefined && !closing) {
        timer = clock.setInterval(() => void counted(checkFollowUps()), 15000);
      }
      if (heldBefore.size > 0 && lookTimer === undefined && closing === undefined)
        lookTimer = clock.setInterval(() => void counted(lookAgain()), RENEW_MS);
      for (const slug of slugs) {
        const warn = (error: unknown, message: string) => deps.warn(slug, error, message);
        goBackIn(slug);
        if (closing !== undefined || watches.has(slug)) continue;
        try {
          const gate = gateOf(slug);
          const watch = await openMeetingWatch({
            home,
            slug,
            runtime: deps.runtime,
            kinds: deps.kinds,
            bus: live.bus,
            clock,
            warn,
            ...(gate === undefined ? {} : { ready: gate.before }),
            uncovered: async (meetings, timeZone) => {
              await deps
                .notify?.(slug, uncoveredText(meetings, timeZone))
                .catch((error: unknown) => warn(error, 'the operator could not be told that nobody takes notes'));
            },
            asksForLine: async (meetings, timeZone) => {
              await deps
                .notify?.(slug, askedText(meetings, timeZone))
                .catch((error: unknown) => warn(error, 'the operator could not be asked about the last call'));
            },
            waits: () => makeRoom(slug),
            join(meeting, target) {
              void counted(enterStored(slug, meeting, target)).catch((error: unknown) =>
                warn(error, 'a meeting that was not joined could not be recorded'),
              );
            },
          });
          watches.set(slug, watch);
          // A receptionist that is being removed reads no calendar and joins nothing more.
          const stop = async () => {
            watches.delete(slug);
            await watch.stop();
            release();
          };
          const release = live.hold(slug, { refuse: () => void stop(), activeCalls: () => 0, stop });
        } catch (error) {
          warn(error, 'the calendar of this receptionist is not watched');
        }
      }
    },

    async sync(slug) {
      return (await watches.get(slug)?.sync()) ?? { ok: false, reason: 'stopped' };
    },

    async join(slug, wanted, by) {
      if (closing !== undefined) return { ok: false, reason: 'The service is stopping; nothing was joined.' };
      try {
        return await counted(begin(slug, wanted, by));
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async admit(slug, decision, by) {
      const active = [...runs].filter(
        ([id, held]) => held.slug === slug && !held.leaving && (!decision.id || id === decision.id),
      );
      const match = active[0];
      if (!match || active.length !== 1)
        return { ok: false, reason: 'Select one running meeting for this receptionist.' };
      const [id, held] = match;
      if (!(await held.guests.decide(decision)))
        return {
          ok: false,
          reason:
            'Nobody by exactly that name waits, or Google Meet does not let the receptionist open the door. Check the live meeting.',
        };
      await auditMeeting(
        held.store,
        held.store.receptionistId,
        decision.expect ? 'expect' : decision.deny ? 'deny' : 'admit',
        id,
        by,
      );
      return { ok: true, id, state: 'in_meeting', changed: true };
    },
    async here(slug, { id, name }, by) {
      const held = runs.get(id);
      const covers = held?.presence?.current();
      if (held?.slug !== slug || held.leaving)
        return { ok: false, reason: 'This receptionist is not in that meeting now.' };
      const known = held.isSeen();
      if (!(await held.isMe(name, by)) && name !== undefined)
        return { ok: false, reason: 'Not exactly one person with that name is in the meeting now.' };
      const seen = (await held.operatorSeen()) || !known;
      const changed = covers === undefined ? seen : covers.reason !== 'operator';
      if (covers !== undefined) held.presence?.here();
      if (changed) await auditMeeting(held.store, held.store.receptionistId, 'cover_here', id, by);
      return { ok: true, id, state: 'in_meeting', changed: changed || name !== undefined };
    },
    async leave(slug, { id, handedOver }, by) {
      const held = runs.get(id);
      if (held === undefined || held.slug !== slug) {
        const stored = await withReceptionistFile(home, slug, (store) => createMeetingStore(store).get(id));
        if (stored === undefined) return { ok: false, reason: `There is no such meeting for ${slug}.` };
        return { ok: true, id, state: stored.state, changed: false };
      }
      if (handedOver) held.presence?.here();
      // A meeting switched on keeps its seat when the operator is in it: the internal assistant sits in (s18-sit-in).
      if (handedOver && !held.leaving && !held.sitting && (await sitsIn(held, id))) {
        held.sitting = true;
        await wantedOut(held, id, 'handed_over');
        await auditMeeting(held.store, held.store.receptionistId, 'companion_sit_in', id, by);
        return { ok: true, id, state: 'in_meeting', changed: true };
      }
      const changed = !held.leaving;
      held.leaving = true;
      if (changed) {
        await wantedOut(held, id, handedOver ? 'handed_over' : 'operator');
        await auditMeeting(held.store, held.store.receptionistId, 'leave', id, by);
      }
      const { state } = await held.run.leave(handedOver ? 'handed_over' : 'operator');
      await held.finished;
      return { ok: true, id, state, changed };
    },

    async tool(slug, input, by) {
      const held = runs.get(input.id);
      if (!held || held.slug !== slug || held.leaving || !held.run.tool) return 'unavailable';
      await auditMeeting(held.store, held.store.receptionistId, input.action, input.id, by);
      const result = await held.run.tool(input).catch(() => 'unavailable' as const);
      if (result === 'removed' || result === 'warned')
        await auditMeeting(held.store, held.store.receptionistId, result, input.id, by);
      return result;
    },
    async intro(slug, { id, answer }, by) {
      const held = runs.get(id);
      const drop = held?.slug === slug ? held.intro?.drop : undefined;
      if (held === undefined || drop === undefined || drop.waiting() === undefined)
        return {
          ok: false,
          reason: 'No intro is waiting in that meeting. An ask lapses after 10 minutes or a room change.',
        };
      await auditMeeting(
        held.store,
        held.store.receptionistId,
        answer === 'approve' ? 'intro_approve' : 'intro_decline',
        id,
        by,
      );
      if (answer === 'decline') {
        drop.decline();
        return { ok: true, id, posted: false };
      }
      return { ok: true, id, posted: await drop.approve() };
    },
    async coverReply(slug, { id, answer }, by) {
      const held = runs.get(id);
      const cover = held?.slug === slug ? held.cover : undefined;
      if (held === undefined || cover === undefined)
        return { ok: false, reason: 'That meeting is not running with cover for me, so there is nothing to answer.' };
      // Every answer that reaches the ask is audited with who sent it and from which surface (s19-ask-first).
      await auditMeeting(held.store, held.store.receptionistId, `cover_reply_${answer}`, id, by);
      const result = cover.reply(answer);
      if (!result.ok) return result;
      return { ok: true, id, phase: result.phase, startsAtMs: result.startsAt, waitsLeft: result.waitsLeft };
    },
    coverSay(slug, meetingId, say) {
      const held = runs.get(meetingId);
      if (held?.slug !== slug || held.cover === undefined) return false;
      held.cover.say(say);
      return true;
    },
    follow(slug, meetingId) {
      const held = runs.get(meetingId);
      if (held?.slug === slug) held.follow();
    },
    async companionReply(slug, { id, text }, by) {
      const sitting = [...runs.entries()].filter(
        ([runId, held]) => held.slug === slug && held.replies !== undefined && (id === undefined || runId === id),
      );
      const [found] = sitting;
      if (found === undefined) {
        return {
          ok: false,
          reason: 'The internal assistant is not sitting in that meeting now, so there is nothing to reply to.',
        };
      }
      if (sitting.length > 1) {
        return {
          ok: false,
          reason: 'The internal assistant sits in more than one meeting now: reply from the live view of one.',
        };
      }
      const [meetingId, held] = found;
      const replies = held.replies as CompanionReplies;
      const outcome = await replies.reply(text);
      await auditMeeting(
        held.store,
        held.store.receptionistId,
        outcome.ok ? `companion_reply_${outcome.reply}` : 'companion_reply_refused',
        meetingId,
        by,
      );
      if (!outcome.ok) return { ok: false, reason: outcome.message };
      return {
        ok: true,
        id: meetingId,
        reply: outcome.reply,
        quiet: outcome.quiet,
        ...(outcome.limits === undefined ? {} : outcome.limits),
        ...(outcome.held === undefined ? {} : { held: outcome.held }),
        message: outcome.message,
      };
    },
    async companionIgnored(slug, reason) {
      for (const [meetingId, held] of runs) {
        if (held.slug !== slug || held.replies === undefined) continue;
        held.replies.ignored(reason);
        await recordIgnored(held, meetingId);
      }
    },
    async companionRoomLineApprove(slug, { id, lineId }, by) {
      const held = runs.get(id);
      if (held?.slug !== slug || held.speakUp === undefined) {
        return { ok: false, reason: 'No room line waits in that meeting: nothing may be said in its room now.' };
      }
      if (!held.speakUp.approve(lineId)) {
        return { ok: false, reason: 'That room line is not waiting any more: its minute is over, or it was dropped.' };
      }
      await auditMeeting(held.store, held.store.receptionistId, 'companion_room_line_approved', id, by);
      return { ok: true, id, lineId };
    },

    joiner(slug, adapterId) {
      for (const held of runs.values()) {
        const found = held.slug === slug ? held.joiners.find(({ id }) => id === adapterId) : undefined;
        if (found !== undefined) return found.joiner;
      }
      return undefined;
    },

    close() {
      closing ??= (async () => {
        if (timer !== undefined) clock.clearInterval(timer);
        if (lookTimer !== undefined) clock.clearInterval(lookTimer);
        await Promise.all([...watches.values()].map((watch) => watch.stop()));
        await Promise.allSettled(starting);
        await Promise.all(
          [...runs.values()].map(async ({ run, finished }) => {
            void run.leave('drain');
            await finished;
          }),
        );
      })();
      return closing;
    },
  };
}
