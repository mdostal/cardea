// The conversation event model (ui-event-model, proposed D47): one stream of
// typed events for every conversation on every channel. The live view,
// takeover, persistence and translation are subscribers of this one stream.
//
// The trust rule: `data` holds ids, enums, numbers and booleans only. Every
// piece of free text (the party's words, the receptionist's reply, an
// operator line, a summary, a translation, a caller label) travels under
// `untrusted` as `{ text, source, truncated }`, stripped of control and
// bidirectional characters and capped (D41). `dataSchemaFindings` enforces
// the rule on every schema below and a test runs it at build time.

import { z } from 'zod';
import { CHARACTER_STATES } from '../character/format.js';
import { NUMBER_CHECKS } from '../contracts/channel.js';
import {
  type JoinFailure,
  JoinFailureSchema,
  type JoinRefusal,
  JoinRefusalSchema,
  type LeaveReason,
  LeaveReasonSchema,
  MeetingAudioMetricSchema,
  POLICY_REASONS,
  type PolicyReason,
} from '../contracts/meeting.js';
import { OUTBOUND_SURFACES } from '../policy/leak-guard.js';
import { BOOKING_TIERS } from '../policy/schema.js';
import { HELD_WHY, SCAM_SIGNALS, TRIAGE_ROUTES, TRIAGE_SIGNALS } from '../triage/types.js';

/**
 * What a conversation's usage is counted against (PANT-2889): the carrier (or meeting service) it was
 * connected on, the speech it listened to (STT) and spoke (TTS), and the model that answered.
 */
export const USAGE_CAPABILITIES = ['carrier', 'stt', 'tts', 'model'] as const;
export type UsageCapability = (typeof USAGE_CAPABILITIES)[number];
/** The unit of one usage amount: milliseconds connected or listened, characters spoken, tokens in or out. */
export const USAGE_UNITS = ['ms', 'chars', 'input_tokens', 'output_tokens'] as const;
export type UsageUnit = (typeof USAGE_UNITS)[number];

/** The longest untrusted text an event carries, in characters (code points). */
export const UNTRUSTED_TEXT_MAX = 2000;

/** Where a piece of untrusted text came from. */
export const UNTRUSTED_SOURCES = [
  'party',
  'assistant',
  'operator',
  'summary',
  'translation',
  'brain',
  /** A note of the inside step (s18-notice): its own origin, which never enters the conversation. */
  'companion_note',
  /** What a speech provider says about the voices of an account (PANT-3533): names, descriptions, tags. */
  'provider',
  /** What a carrier's database says, such as the name a number is listed under (PANT-3641); never said aloud. */
  'carrier',
  /** What a file in the owner's chosen Drive folders says, or its name (PANT-5011); for the owner only, never a caller. */
  'document',
] as const;
export type UntrustedSource = (typeof UNTRUSTED_SOURCES)[number];
/** The sources a conversation event may carry: every one but `document`, which is the owner's and never in a call. */
export const EVENT_UNTRUSTED_SOURCES = UNTRUSTED_SOURCES.filter(
  (source): source is Exclude<UntrustedSource, 'document'> => source !== 'document',
);

/** Free text from outside, marked as data. */
export interface UntrustedText {
  text: string;
  source: UntrustedSource;
  truncated: boolean;
}

// C0 and C1 control characters except tab and newline, and the Unicode
// bidirectional marks, embeddings, overrides and isolates.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point.
const STRIPPED = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Marks outside text as data: strips control and bidirectional characters,
 * caps it at 2,000 characters (never splitting a surrogate pair) and records
 * whether it was cut.
 */
export function untrustedText(text: string, source: UntrustedSource): UntrustedText {
  const clean = text.replace(STRIPPED, '');
  const chars = Array.from(clean);
  if (chars.length <= UNTRUSTED_TEXT_MAX) return { text: clean, source, truncated: false };
  return { text: chars.slice(0, UNTRUSTED_TEXT_MAX).join(''), source, truncated: true };
}

/**
 * The shape of an id in `data`: no spaces, no free text. The pattern object
 * is shared so `dataSchemaFindings` can tell an id from a free-text string.
 */
export const EVENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;

/** An id field: the only string a `data` schema may declare besides enums and literals. */
export const eventId = () => z.string().regex(EVENT_ID_PATTERN);

const count = () => z.number().int().nonnegative();

const untrustedSchema = (source: UntrustedSource) =>
  z.strictObject({
    text: z.string().max(UNTRUSTED_TEXT_MAX),
    source: z.literal(source),
    truncated: z.boolean(),
  });

/** The untrusted envelope of one event type: named fields, each with its one allowed source. */
const untrusted = <S extends Record<string, z.ZodType>>(shape: S) => z.strictObject(shape).partial();

const GUARD_REASONS = [
  'limit_turns',
  'limit_duration',
  'limit_repeat',
  'limit_output',
  'limit_silence',
  'limit_tokens',
  'limit_tool_calls',
  'limit_dtmf',
  'limit_cost',
  'policy_violation',
  'extraction_attempt',
  'override_attempt',
  'loop_detected',
  'operator_kill',
] as const;

/** The takeover controls an operator may be offered for a session. */
export const SESSION_CONTROLS = [
  'say',
  'take',
  'release',
  'forward_now',
  'end',
  'stop_recording',
  'start_recording',
] as const;

/** What a text channel notes on a session (`channel.note`). */
export const TEXT_CHANNEL_NOTES = [
  'reply_cut',
  'inbound_cut',
  'edit_replaced',
  'edited_after_answer',
  'deleted_after_answer',
  'observed',
] as const;
export type TextChannelNote = (typeof TEXT_CHANNEL_NOTES)[number];

/**
 * Why a message was only observed (`channel.note` `observed`, PANT-2937): read into its session and
 * never answered or drafted for. `observe_only` is the connection's mode; `quarantined` and `held` are
 * inbound triage's (PANT-2985: a scam, or a sender that could not be checked); the others are the thread's.
 */
export const OBSERVE_REASONS = [
  'observe_only',
  'operator',
  'other_tool',
  'spam',
  'drafting',
  'quarantined',
  'held',
  // PANT-2946: the reply is the operator's context-first ask, held as a draft; the model takes no turn.
  'context_ask',
  // PANT-4633: an earlier mail of the thread could not be read, so nothing is written on top of it.
  'unread_mail',
  // PANT-4633: several people wrote in the thread since the last look; each is heard, and no one is answered.
  'several_wrote',
  // PANT-4633: an earlier mail of a thread with a newer one: heard, and answered together with the newest.
  'with_newest',
] as const;
export type ObserveReasonNote = (typeof OBSERVE_REASONS)[number];

/**
 * Who let a held reply go out (`reply.sent`, PANT-2940): the operator, approving that one item.
 * Earned trust (S13.9, PANT-2947) adds the reply kinds the operator promoted.
 */
export const SEND_APPROVALS = ['operator', 'earned'] as const;

/** Who answers a thread (PANT-2937), as `thread.owner_changed` carries it. */
const THREAD_OWNER = z.enum(['cardea', 'other_tool', 'operator']);

const by = z.enum(['model', 'operator']);

/**
 * One `data` schema per event type, and the untrusted fields it may carry.
 * Schemas are strict: an unknown field is rejected.
 */
export const EVENT_SCHEMAS = {
  'conversation.signal': {
    data: z.strictObject({ signal: z.enum(['booked', 'ask_again', 'refused']) }),
    untrusted: untrusted({}),
  },
  'character.state': {
    data: z.strictObject({ state: z.enum(CHARACTER_STATES) }),
    untrusted: untrusted({}),
  },
  /**
   * Which live pictures and sound the operator's live view can show for this conversation
   * (s20-camera-mirror). It carries no picture: the camera frame is read from the operator listener's
   * camera route (`http/live-media.ts`) and never enters the event stream, the store or a log.
   */
  'media.available': {
    data: z.strictObject({ camera: z.boolean(), room: z.boolean(), voice: z.boolean() }),
    untrusted: untrusted({}),
  },
  /**
   * A person in the meeting allowed their own video to be shown to the operator (s20-guest-allow), by
   * chat or by voice, and how many people in the meeting have not allowed theirs after it. No picture;
   * the name is the one Meet shows, outside text.
   */
  'room.allowed': {
    data: z.strictObject({ via: z.enum(['chat', 'voice']), notAllowed: count() }),
    untrusted: untrusted({ name: untrustedSchema('party') }),
  },
  /** That person stopped it again; their tile is a grey card from the next picture on. */
  'room.stopped': {
    data: z.strictObject({ via: z.enum(['chat', 'voice', 'left']), notAllowed: count() }),
    untrusted: untrusted({ name: untrustedSchema('party') }),
  },
  'cover.presence': {
    data: z.strictObject({
      meetingId: eventId(),
      state: z.enum(['present', 'missing', 'unclear']),
      reason: z.enum(['tile', 'operator', 'yes', 'timeout', 'near', 'unknown', 'waiting', 'no', 'absent']),
    }),
    untrusted: untrusted({ name: untrustedSchema('party') }),
  },
  'session.started': {
    data: z.strictObject({
      contactId: eventId(),
      assurance: z.enum(['claimed', 'carrier_attested', 'verified']),
      mode: z.enum(['screen', 'message_only']),
      runtimeId: eventId().optional(),
      modelId: eventId().optional(),
      rulesHash: eventId().optional(),
      /** How the call is recorded as it starts; absent when the host does not say. */
      recording: z.enum(['audio', 'transcript_only']).optional(),
      controls: z.array(z.enum(SESSION_CONTROLS)),
      /** `terminal`: the operator vouched for a typed caller (`cardea talk --vouched`, PANT-3005); absent otherwise. */
      vouchedBy: z.enum(['terminal']).optional(),
      /** How the phone network checked the calling number (PANT-3622); absent off the phone. */
      numberCheck: z.enum(NUMBER_CHECKS).optional(),
    }),
    /** `listedAs`: the name the calling number is listed under at the carrier (CNAM, PANT-3641); never proof. */
    untrusted: untrusted({ caller: untrustedSchema('party'), listedAs: untrustedSchema('carrier') }),
  },
  'turn.heard': {
    data: z.strictObject({ turn: count(), modality: z.enum(['text', 'audio', 'dtmf']) }),
    untrusted: untrusted({ text: untrustedSchema('party') }),
  },
  'reply.spoken': {
    data: z.strictObject({ turn: count(), by }),
    untrusted: untrusted({ text: z.union([untrustedSchema('assistant'), untrustedSchema('operator')]) }),
  },
  'reply.translated': {
    // What was actually spoken when reply translation is on (ui-translation): the translation, or the
    // original guarded reply (`reply.spoken`) with the reason it was used instead.
    data: z.strictObject({
      turn: count(),
      language: eventId(),
      spoken: z.enum(['translation', 'original']),
      fallback: z.enum(['guard_refused', 'unsupported_language', 'translation_failed']).optional(),
    }),
    untrusted: untrusted({ text: untrustedSchema('translation') }),
  },
  'action.decided': {
    data: z.strictObject({
      action: z.enum(['forward', 'take_message', 'end']),
      targetId: eventId().optional(),
      endReason: z.enum(['completed', 'caller_request', 'no_fit']).optional(),
      cause: z.enum(['decision', 'guard', 'limit', 'model_failure', 'caller_ended']),
      /** Absent when the host cannot tell; the `LiveConversation` contract carries only the gated action. */
      downgraded: z.boolean().optional(),
    }),
    untrusted: untrusted({}),
  },
  'guard.verdict': {
    data: z.strictObject({
      verdict: z.enum(['allow', 'refuse', 'end', 'handoff', 'restart']),
      reason: z.enum(GUARD_REASONS),
      turn: count(),
    }),
    untrusted: untrusted({}),
  },
  'runtime.signal': {
    data: z.strictObject({
      signal: z.enum([
        'caller_speaking',
        'agent_speaking',
        'first_audio',
        'barge_in',
        'silence',
        'ended',
        'reply_delay',
      ]),
      turn: count().optional(),
      ms: z.number().nonnegative().optional(),
      endedBy: z.enum(['caller', 'engine', 'carrier', 'error']).optional(),
    }),
    untrusted: untrusted({ heard: untrustedSchema('party') }),
  },
  'forward.attempted': {
    data: z.strictObject({ targetId: eventId(), mode: z.enum(['cold', 'warm', 'simulated']), by }),
    untrusted: untrusted({}),
  },
  'forward.result': {
    data: z.strictObject({
      targetId: eventId(),
      mode: z.enum(['cold', 'warm', 'simulated']),
      reached: z.enum(['yes', 'no', 'unknown']),
      /** The channel threw instead of returning a result. */
      failed: z.boolean(),
    }),
    untrusted: untrusted({}),
  },
  'message.taken': {
    data: z.strictObject({
      messageId: eventId(),
      why: z.enum(['no_fit', 'forward_failed', 'operator_unavailable', 'limit_reached', 'caller_chose']),
    }),
    untrusted: untrusted({
      callerName: untrustedSchema('party'),
      callbackNumber: untrustedSchema('party'),
      reason: untrustedSchema('party'),
      note: untrustedSchema('party'),
      summary: untrustedSchema('summary'),
    }),
  },
  'recording.state': {
    data: z.strictObject({
      // `transcript_only`: text is kept and no audio; `to` is that only when the carrier did not start.
      from: z.enum(['recording', 'transcript_only', 'stopped']),
      to: z.enum(['recording', 'transcript_only', 'stopped']),
      // The last three follow a stop, from and to `stopped`: whether the carrier confirmed that the audio stopped.
      reason: z.enum([
        'caller_request',
        'operator',
        'carrier_failed',
        'carrier_unconfirmed',
        'carrier_confirmed',
        'carrier_never_confirmed',
      ]),
    }),
    untrusted: untrusted({}),
  },
  'takeover.state': {
    data: z.strictObject({
      mode: by,
      action: z.enum(['take', 'release', 'say', 'forward_now', 'end']),
      operatorSessionId: eventId(),
    }),
    untrusted: untrusted({}),
  },
  'takeover.time_left': {
    // An operator holds the call and the call-length limit is close (PANT-3304): how long is left, once
    // per take. The limit ends the call whoever answers it.
    data: z.strictObject({ msLeft: count() }),
    untrusted: untrusted({}),
  },
  'handover.state': {
    // A live handover (s12-push): a device is asked to take the conversation (`waiting`), one took it
    // (`taken`), nobody did and the operator's phone rings instead (`phone`) or a message was taken (`message_taken`), or it ended before either.
    data: z.strictObject({ state: z.enum(['waiting', 'taken', 'phone', 'message_taken', 'ended']) }),
    untrusted: untrusted({}),
  },
  'translation.ready': {
    data: z.strictObject({ ofSeq: z.number().int().positive(), language: eventId() }),
    untrusted: untrusted({ text: untrustedSchema('translation') }),
  },
  'channel.note': {
    // What a text channel did to a message outside a turn (c4-channel-message-contract): ids and counts
    // only, never the text.
    data: z.strictObject({
      note: z.enum(TEXT_CHANNEL_NOTES),
      /** For `reply_cut`, how many messages were sent before the cut. */
      parts: count().optional(),
      /** For `observed`, why the message gets no answer. */
      why: z.enum(OBSERVE_REASONS).optional(),
    }),
    untrusted: untrusted({}),
  },
  'inbound.handoff_mismatch': {
    data: z.strictObject({ field: z.enum(['owner', 'stage', 'dates', 'links']) }),
    untrusted: untrusted({}),
  },
  'thread.owner_changed': {
    // Who answers this session's thread now (PANT-2937, plan G24): ids and enums only.
    data: z.strictObject({
      owner: THREAD_OWNER,
      from: z.union([THREAD_OWNER, z.literal('none')]),
      by: z.enum(['detected', 'operator', 'dispatch']),
    }),
    untrusted: untrusted({}),
  },
  'reply.sent': {
    // Cardea sent a held reply on its platform (PANT-2940): the held reply's id and who let it go,
    // never the text or an address.
    data: z.strictObject({
      replyId: eventId(),
      approval: z.enum(SEND_APPROVALS),
    }),
    untrusted: untrusted({}),
  },
  'thought.changed': {
    // The background brain (PANT-2904): a thought was asked, got a detail, was answered or failed, or
    // left the backlog (told, dropped, given up, or set aside: prepared for another company or subject). Its question is the front model's words and its
    // answer the brain's: untrusted, under `untrusted`.
    data: z.strictObject({
      thoughtId: eventId(),
      change: z.enum(['asked', 'added', 'answered', 'failed', 'told', 'dropped', 'given_up', 'set_aside']),
      /** `answer`: a question handed over; `prepare`: notes made for the talk before anybody asked (PANT-3537). */
      kind: z.enum(['answer', 'prepare']).optional(),
      status: z.enum(['thinking', 'answered', 'failed']),
      found: z.boolean().optional(),
      failure: z.enum(['timeout', 'model']).optional(),
      ms: count().optional(),
    }),
    untrusted: untrusted({ question: untrustedSchema('assistant'), answer: untrustedSchema('brain') }),
  },
  'memory.skipped': {
    // A turn was answered without a search of the caller's earlier conversations (m6-recall).
    data: z.strictObject({ reason: z.enum(['late', 'failed']) }),
    untrusted: untrusted({}),
  },
  'elevation.state': {
    // In-call knowledge level elevation and re-lock security events (PANT-2677).
    // Never carries a passphrase or any free text.
    data: z.strictObject({
      state: z.enum(['elevated', 'relocked', 'failed', 'locked_out', 'refused']),
      method: z.enum(['passphrase', 'internal_call', 'outside_party']),
      attempts: count().optional(),
      maxAttempts: count().optional(),
    }),
    untrusted: untrusted({}),
  },
  'policy.refused': {
    // The leak guard took a booking page of a higher tier out of an outbound text (S13.5, PANT-2938).
    // Tiers, a surface and counts only: never the link or the text it was in.
    data: z.strictObject({
      severity: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      surface: z.enum(OUTBOUND_SURFACES),
      recipientTier: z.enum(BOOKING_TIERS),
      linkTier: z.enum(BOOKING_TIERS),
      links: z.number().int().positive(),
    }),
    untrusted: untrusted({}),
  },
  'triage.routed': {
    // The route triage picked for one inbound message (PANT-2942, G23): enums and flags, never its text.
    data: z.strictObject({
      route: z.enum(TRIAGE_ROUTES),
      held: z.boolean(),
      verified: z.boolean(),
      seller: z.boolean(),
      signals: z.array(z.enum(TRIAGE_SIGNALS)),
      classifier: z.enum(['not_needed', 'used', 'failed', 'unavailable']),
      /** For a held message, the id of its note (PANT-2985): the sender could not be checked, or triage could not run. */
      heldWhy: z.enum(HELD_WHY).optional(),
    }),
    untrusted: untrusted({}),
  },
  'triage.quarantined': {
    // A message stored in the quarantine for scam signals (G28); `knownContact` makes it reach the operator at once (D88).
    data: z.strictObject({
      quarantineId: eventId(),
      signals: z.array(z.enum(SCAM_SIGNALS)),
      knownContact: z.boolean(),
    }),
    untrusted: untrusted({}),
  },
  'usage.recorded': {
    // What the conversation used, by adapter (PANT-2889, D8): facts only, never a price or a plan.
    // Published once, just before `session.ended` of a conversation that is finished and recorded.
    data: z.strictObject({
      items: z.array(
        z.strictObject({
          capability: z.enum(USAGE_CAPABILITIES),
          adapterId: eventId(),
          unit: z.enum(USAGE_UNITS),
          amount: count(),
        }),
      ),
    }),
    untrusted: untrusted({}),
  },
  'session.ended': {
    data: z.strictObject({
      outcome: z.enum(['forwarded', 'message_taken', 'ended']),
      why: z
        .enum([
          ...GUARD_REASONS,
          'caller_hung_up',
          'our_failure',
          'pitch_kept',
          'missed',
          'completed',
          'no_fit',
          'forward_failed',
          'operator_unavailable',
          'limit_reached',
          'caller_chose',
          'operator_ended',
        ])
        .optional(),
      targetId: eventId().optional(),
      reached: z.enum(['yes', 'no', 'unknown']).optional(),
      messageId: eventId().optional(),
      endedBy: z.enum(['engine', 'caller_hung_up', 'forward_result', 'our_failure', 'operator_ended']),
      durationMs: z.number().nonnegative(),
      turns: count(),
      callId: eventId().optional(),
    }),
    untrusted: untrusted({}),
  },
} as const;

export type ConversationEventType = keyof typeof EVENT_SCHEMAS;
export const CONVERSATION_EVENT_TYPES = Object.keys(EVENT_SCHEMAS) as ConversationEventType[];

type Schemas = typeof EVENT_SCHEMAS;
export type EventData<T extends ConversationEventType> = z.infer<Schemas[T]['data']>;
export type EventUntrusted<T extends ConversationEventType> = z.infer<Schemas[T]['untrusted']>;

/** Where a session's events go: its receptionist and channel. */
export interface SessionRef {
  scopeId: string;
  sessionId: string;
  channel: { id: string; kind: 'message' | 'live' };
}

/** An event before the bus numbers and stamps it. */
export type NewConversationEvent = {
  [T in ConversationEventType]: SessionRef & { type: T; data: EventData<T>; untrusted?: EventUntrusted<T> };
}[ConversationEventType];

/** A published event. `seq` is per receptionist (`scopeId`) and strictly increasing; `at` is ISO 8601. */
export type ConversationEvent = NewConversationEvent & { seq: number; at: string };

const envelope = {
  seq: z.number().int().positive(),
  scopeId: eventId(),
  sessionId: eventId(),
  at: z.iso.datetime(),
  channel: z.strictObject({ id: eventId(), kind: z.enum(['message', 'live']) }),
};

/** The schema of a whole event: the envelope plus the per-type `data` and `untrusted`. */
export const ConversationEventSchema = z.discriminatedUnion(
  'type',
  CONVERSATION_EVENT_TYPES.map((type) =>
    z.strictObject({
      ...envelope,
      type: z.literal(type),
      data: EVENT_SCHEMAS[type].data,
      untrusted: EVENT_SCHEMAS[type].untrusted.optional(),
    }),
  ) as unknown as [z.ZodObject, ...z.ZodObject[]],
);

/**
 * Walks a `data` schema and names every place that could hold free text.
 * Allowed: objects, arrays, optional and nullable wrappers, unions, enums,
 * literals, numbers, booleans, and strings built with `eventId()`.
 */
export function dataSchemaFindings(schema: z.ZodType, path = 'data'): string[] {
  const def = (schema as unknown as { _zod: { def: Record<string, unknown> & { type: string } } })._zod.def;
  switch (def.type) {
    case 'object':
      return Object.entries(def.shape as Record<string, z.ZodType>).flatMap(([key, value]) =>
        dataSchemaFindings(value, `${path}.${key}`),
      );
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
      return dataSchemaFindings(def.innerType as z.ZodType, path);
    case 'array':
      return dataSchemaFindings(def.element as z.ZodType, `${path}[]`);
    case 'union':
      return (def.options as z.ZodType[]).flatMap((option) => dataSchemaFindings(option, path));
    case 'enum':
    case 'literal':
    case 'number':
    case 'boolean':
      return [];
    case 'string': {
      const checks = (def.checks ?? []) as { _zod: { def: { format?: string; pattern?: RegExp } } }[];
      const isId = checks.some((c) => c._zod.def.format === 'regex' && c._zod.def.pattern === EVENT_ID_PATTERN);
      return isId ? [] : [`${path}: free-text string`];
    }
    default:
      return [`${path}: ${def.type} is not allowed in data`];
  }
}

// --- Meeting state (j3-meeting-join-contract, plan section 4.2) ---------------------------------
// `meeting.state` is not a conversation event: most of it happens when no conversation exists, so
// its envelope carries the meeting id where a conversation event carries a session id. The bus
// sends it to the operator's stream only, never to the live-call journal or the live list, so a held
// or missed meeting is never shown as a call that never ends. `data` holds the state, the joiner's
// adapter id and a reason enum: never a title, an organiser, a link or dial-in digits.

/**
 * The states a meeting run reports. `waiting`, `operator_asked`, `changing_room` and `in_room` are events
 * only, never stored. `in_room` carries `room`: 0 for the main room, else the breakout room's number in
 * the order it was entered (never the platform's name of it). `hearing_lost` (with the reason
 * `captions_off` or `speech_not_captioned`) and `hearing_restored` are events only too (PANT-2804): it is
 * in the meeting, and cannot hear it, or can again. `camera_lost` and `camera_restored` are the same for its
 * picture: the others see none, or see it again (PANT-4774). `waiting_for_guest` and `guest_arrived` are events
 * only too (PANT-4933): it hosts the meeting and no person has come yet, or the first one came. `waiting_for_guest`
 * is told again with the reason `no_show` when the operator was told that the guest has not come.
 */
export const MEETING_STATES = [
  'held',
  'scheduled',
  'missed',
  'cancelled',
  'joining',
  'waiting',
  'in_meeting',
  'operator_asked',
  'changing_room',
  'in_room',
  'hearing_lost',
  'hearing_restored',
  'camera_lost',
  'camera_restored',
  'waiting_for_guest',
  'guest_arrived',
  /**
   * It stays as the operator's internal assistant, listening and silent (s18-sit-in). `listening_stopped` is an
   * event only, with why: `stop_recording` or `asked_to_leave` from somebody in the meeting, or, when it did not
   * sit in though the meeting was switched on, `no_inside_role` or `way_in_cannot_sit_in`.
   */
  'sitting_in',
  'listening_stopped',
  /** The connection dropped (`lost`) and it is joining once more (PANT-2764). */
  'rejoining',
  'left',
  'failed',
] as const;
export type MeetingState = (typeof MEETING_STATES)[number];

/** Why the receptionist cannot hear a meeting (`hearing_lost`). */
export const HEARING_CAUSES = ['captions_off', 'speech_not_captioned'] as const;
export type HearingCause = (typeof HEARING_CAUSES)[number];

/** Why the assistant sitting in stopped listening, or never sat in, besides being asked to leave (s18-sit-in). */
export const COMPANION_STOPS = ['stop_recording', 'no_inside_role', 'way_in_cannot_sit_in'] as const;
export type CompanionStop = (typeof COMPANION_STOPS)[number];

/** The operator chose that a meeting waits while its receptionist is not ready for it (PANT-3284). */
export const NOT_READY = 'not_ready';

/** It takes notes in a meeting the operator organised or accepted, because they switched that on (PANT-4248). */
export const YOUR_MEETING = 'your_meeting';

/**
 * Every reason a meeting state can carry: the refusals, failures and leave reasons of plan section 4.1,
 * and why the join policy held it or keeps out of it (4.7).
 */
export const MEETING_STATE_REASONS = [
  ...new Set([
    ...JoinRefusalSchema.options,
    ...JoinFailureSchema.options,
    ...LeaveReasonSchema.options,
    ...POLICY_REASONS,
    ...HEARING_CAUSES,
    ...COMPANION_STOPS,
    NOT_READY,
    YOUR_MEETING,
  ]),
] as [string, ...string[]];

export const MEETING_STATE_SCHEMAS = {
  data: z.strictObject({
    state: z.enum(MEETING_STATES),
    roomResult: z.enum(['empty', 'not_confirmed']).optional(),
    audio: MeetingAudioMetricSchema.optional(),
    joinerId: eventId().optional(),
    reason: z.enum(MEETING_STATE_REASONS).optional(),
    room: z.number().int().min(0).max(999).optional(),
  }),
  untrusted: untrusted({}),
};

export type MeetingStateData = z.infer<typeof MEETING_STATE_SCHEMAS.data> & {
  reason?:
    | JoinRefusal
    | JoinFailure
    | LeaveReason
    | PolicyReason
    | HearingCause
    | CompanionStop
    | typeof NOT_READY
    | typeof YOUR_MEETING;
};

/** A meeting state before the bus numbers and stamps it. */
export interface NewMeetingStateEvent {
  scopeId: string;
  meetingId: string;
  type: 'meeting.state';
  data: MeetingStateData;
}

/** A published meeting state. `seq` shares the receptionist's sequence with its conversation events. */
export type MeetingStateEvent = NewMeetingStateEvent & { seq: number; at: string };

export const MeetingStateEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('meeting.state'),
  data: MEETING_STATE_SCHEMAS.data,
  untrusted: MEETING_STATE_SCHEMAS.untrusted.optional(),
});

// Like meeting.state, chat has no conversation or journal. The message time is distinct from the bus stamp.
export const MeetingChatEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('meeting.chat'),
  data: z.strictObject({ sentAtMs: count() }),
  untrusted: z.strictObject({
    author: untrustedSchema('party'),
    // The event limit counts code points. A supplementary character uses two UTF-16 units.
    text: untrustedSchema('party').extend({
      text: z.string().refine((value) => Array.from(value).length <= UNTRUSTED_TEXT_MAX),
    }),
  }),
});
export type MeetingChatEvent = z.infer<typeof MeetingChatEventSchema>;

export const MeetingKnockEventSchema = MeetingChatEventSchema.extend({
  type: z.literal('meeting.knock'),
  data: z.strictObject({ waiting: z.boolean() }),
  untrusted: z.strictObject({ name: untrustedSchema('party') }),
});
export type MeetingKnockEvent = z.infer<typeof MeetingKnockEventSchema>;

/**
 * Cover for me, ask first (s19-ask-first): where the assistant stands before it stands in for a late
 * operator. `asked` is the ask (people waiting, when it starts, the answers it takes); `reply` an
 * operator's answer or word ahead of time; `started` it stands in; `stopped` notes only, or it left; `room_stop`
 * is somebody in the room asking it to stop hosting (s19-step-in). `handed_back` is the operator arriving while it
 * hosts (`by` seen or button, at `atMs`), with the catch-up as untrusted text: it quotes the room; `carried_on` is
 * the operator telling it to host again after that (s19-hand-back).
 * Numbers and enums only: the meeting's title is the operator's own listing, never on this event.
 */
export const COVER_EVENT_STEPS = ['asked', 'reply', 'started', 'stopped', 'handed_back', 'carried_on'] as const;
export const COVER_EVENT_ANSWERS = [
  'start_now',
  'wait_5',
  'notes_only',
  'cancel',
  'hand_back',
  'carry_on',
  'late',
  'wait',
] as const;
export const COVER_EVENT_WHYS = [
  'no_answer',
  'start_now',
  'said_late',
  'notes_only',
  'said_wait',
  'cancel',
  'room_stop',
  'hand_back',
  'carry_on',
] as const;
export const MeetingCoverEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('meeting.cover'),
  data: z.strictObject({
    step: z.enum(COVER_EVENT_STEPS),
    waiting: count().max(999),
    /** When it stands in if nothing changes, in ms since the epoch. */
    startsAtMs: count(),
    waitsLeft: count().max(3),
    offers: z
      .array(z.enum(['start_now', 'wait_5', 'notes_only', 'cancel']))
      .max(4)
      .optional(),
    answer: z.enum(COVER_EVENT_ANSWERS).optional(),
    why: z.enum(COVER_EVENT_WHYS).optional(),
    /** Who handed back (s19-hand-back): the operator was seen, or pressed a button. */
    by: z.enum(['seen', 'button']).optional(),
    /** When it handed back or carried on, in ms since the epoch. */
    atMs: count().optional(),
  }),
  /** The catch-up at a hand-back: what was discussed, open questions, what waits for the operator. */
  untrusted: untrusted({ catchUp: untrustedSchema('summary') }).optional(),
});
export type MeetingCoverEvent = z.infer<typeof MeetingCoverEventSchema>;

/**
 * A booking or mail thread got a new value rating (s21-value-rating, PANT-3402): to the operator's
 * stream only, like `meeting.cover`, never to `subscribe` or `subscribeAll`, so no guest-facing surface
 * can see it. It carries ids, enums and numbers only; the reasons stay in the store behind
 * `value.rating.get`, which needs `read_sensitive`.
 */
export const ValueRatedEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('value.rated'),
  /** Operator only: a marker the stream and its tests can check. */
  audience: z.literal('operator_only'),
  data: z.strictObject({
    itemKind: z.enum(['booking', 'thread']),
    channel: z.union([z.literal(''), eventId()]),
    itemId: eventId(),
    version: z.number().int().positive(),
    score: z.number().int().min(0).max(100),
    band: z.enum(['operator', 'together', 'assistant']),
    thin: z.boolean(),
    hold: z.enum(['decline_hold']).nullable(),
    kind: z.enum(['buy', 'hire', 'partner', 'advice', 'pitch_to_us', 'other', 'unknown']),
    redFlags: count().max(9),
  }),
});
export type ValueRatedEvent = z.infer<typeof ValueRatedEventSchema>;

// --- The inside step's notes (s18-notice) --------------------------------------------------------

/** What a note of the inside step is: something forgotten, a question to ask, or a fact to hand. */
export const COMPANION_NOTE_KINDS = ['forgot', 'question', 'fact'] as const;
export type CompanionNoteKind = (typeof COMPANION_NOTE_KINDS)[number];
/** Where a note's source sits: a line of the brief, of the agenda, a knowledge entry, or a line of the call. */
export const COMPANION_SOURCE_KINDS = ['brief', 'agenda', 'knowledge', 'transcript'] as const;
export type CompanionSourceKind = (typeof COMPANION_SOURCE_KINDS)[number];
/** Why the inside step dropped a note, or stopped for the call. */
export const COMPANION_DROPS = ['no_source', 'repeat_note', 'already_said', 'gap', 'notes_limit'] as const;
export type CompanionDrop = (typeof COMPANION_DROPS)[number];
export const COMPANION_STEP_STOPS = ['spend_limit', 'notes_limit', 'listening_stopped', 'operator_quiet'] as const;
export type CompanionStepStop = (typeof COMPANION_STEP_STOPS)[number];
/**
 * Where a note went (s18-private-notes): `delivered` to the verified Slack DM, `not_delivered` when that DM
 * failed, or `waiting` in the live view when there is no verified DM. A note goes nowhere else.
 */
export const COMPANION_DELIVERY_STATES = ['delivered', 'not_delivered', 'waiting'] as const;
export type CompanionDeliveryState = (typeof COMPANION_DELIVERY_STATES)[number];
export const COMPANION_DELIVERY_REASONS = ['no_destination', 'slack_failed', 'not_dm'] as const;
export type CompanionDeliveryReason = (typeof COMPANION_DELIVERY_REASONS)[number];
/** The operator's private replies to the internal assistant (s18-operator-replies). */
export const COMPANION_REPLIES = [
  'stay_quiet',
  'more',
  'less',
  'useful',
  'not_useful',
  'read',
  'decline',
  'ask_about',
  'say',
] as const;
export type CompanionReply = (typeof COMPANION_REPLIES)[number];
/**
 * What became of a reply: `applied`, `refused` (it asked for something a reply never changes, or came after "stay
 * quiet"), or `ignored` (it did not come from a verified destination, or was not a reply).
 */
export const COMPANION_REPLY_RESULTS = ['applied', 'refused', 'ignored'] as const;
export type CompanionReplyResult = (typeof COMPANION_REPLY_RESULTS)[number];
export const COMPANION_REPLY_REASONS = [
  'protected',
  'quiet',
  'not_understood',
  'not_listening',
  'line_refused',
  'other_user',
  'not_dm',
  'meeting_chat',
] as const;
export type CompanionReplyReason = (typeof COMPANION_REPLY_REASONS)[number];

/**
 * A note of the inside step (s18-notice): to the operator's stream only, like `value.rated`, never to
 * `subscribe` or `subscribeAll`, so the live journal and every guest channel never see it. `data` names the
 * note's kind and its sources by id; the note itself and the quoted source lines are untrusted text of the
 * origin `companion_note`.
 */
export const CompanionNoteEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('companion.note'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    noteId: eventId(),
    kind: z.enum(COMPANION_NOTE_KINDS),
    sources: z
      .array(z.strictObject({ kind: z.enum(COMPANION_SOURCE_KINDS), ref: eventId() }))
      .min(1)
      .max(6),
  }),
  /** The note, and the source lines it names, quoted. */
  untrusted: untrusted({ note: untrustedSchema('companion_note'), quote: untrustedSchema('companion_note') }),
});
export type CompanionNoteEvent = z.infer<typeof CompanionNoteEventSchema>;

/**
 * Where the inside step stands (s18-notice): `dropped` a note it wrote and code dropped (with why), `stopped`
 * the step is done for this call (with why: the spend limit is the one the live view must say), `delivery`
 * where one note went (s18-private-notes), `reply` what became of one operator reply (s18-operator-replies).
 * Operator only.
 */
export const CompanionStateEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('companion.state'),
  audience: z.literal('operator_only'),
  data: z.discriminatedUnion('step', [
    z.strictObject({ step: z.literal('dropped'), reason: z.enum(COMPANION_DROPS), kind: z.enum(COMPANION_NOTE_KINDS) }),
    z.strictObject({
      step: z.literal('stopped'),
      reason: z.enum(COMPANION_STEP_STOPS),
      notes: count().max(99),
      spentCents: count().max(100_000),
    }),
    z.strictObject({
      step: z.literal('delivery'),
      noteId: eventId(),
      state: z.enum(COMPANION_DELIVERY_STATES),
      reason: z.enum(COMPANION_DELIVERY_REASONS).optional(),
    }),
    // A reply's text never rides on the event: a spoken line is input only, like `calls.live.say`.
    z.strictObject({
      step: z.literal('reply'),
      noteId: eventId().optional(),
      reply: z.enum(COMPANION_REPLIES).optional(),
      result: z.enum(COMPANION_REPLY_RESULTS),
      reason: z.enum(COMPANION_REPLY_REASONS).optional(),
      notesPerCall: count().max(99).optional(),
      gapSeconds: count().max(100_000).optional(),
    }),
  ]),
});
export type CompanionStateEvent = z.infer<typeof CompanionStateEventSchema>;

/** The steps of one room line (s18-speak-up, proposed D127). */
export const COMPANION_ROOM_LINE_STATES = ['pending', 'approved', 'said', 'posted', 'dropped'] as const;
export const COMPANION_ROOM_LINE_DROPS = [
  'limit',
  'gap',
  'repeat',
  'expired',
  'declined',
  'stale',
  'quiet',
  'not_delivered',
] as const;

/**
 * One step of a room line the outside step wrote (s18-speak-up): `pending` waits for the operator's yes until
 * `until`, `said` or `posted` it reached the room, `dropped` it never will (with why). Operator only. The line is
 * untrusted text of the origin `assistant`, on `pending`, `said` and `posted` only.
 */
export const CompanionRoomLineEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('companion.room_line'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    lineId: eventId(),
    state: z.enum(COMPANION_ROOM_LINE_STATES),
    via: z.enum(['voice', 'chat']),
    by: z.enum(['room', 'operator']).optional(),
    reason: z.enum(COMPANION_ROOM_LINE_DROPS).optional(),
    until: z.iso.datetime().optional(),
  }),
  untrusted: untrusted({ line: untrustedSchema('assistant') }),
});
export type CompanionRoomLineEvent = z.infer<typeof CompanionRoomLineEventSchema>;
export type CompanionEvent = CompanionNoteEvent | CompanionStateEvent | CompanionRoomLineEvent;

// --- Who is on (s24-screen-shell) ----------------------------------------------------------------

/** The most names one `meeting.people` carries; a bigger room is shown as a count past these. */
export const MEETING_PEOPLE_MAX = 50;
/** The untrusted key of the n-th name, a JSON path like the operation envelope's (`names[0]`). */
export const MEETING_PEOPLE_KEY = /^names\[(?:\d|[1-4]\d)\]$/;

/**
 * Who is on a meeting the assistant is in (s24-screen-shell): the whole roster each time it changes, never a
 * diff, so a screen that missed one still shows the room. To the operator's stream only, like `companion.note`,
 * never to `subscribe` or `subscribeAll`. `data` holds counts only: the people besides the assistant and the
 * recorders, the recorders (named nowhere), and whether every name could be read. Each name is outside
 * text of the origin `party`, keyed `names[<n>]`.
 */
export const MeetingPeopleEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('meeting.people'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    people: count().max(999),
    recorders: count().max(999),
    complete: z.boolean(),
    /**
     * Which of them is the operator, and how sure that is (PANT-4524): `n` is their place among the names. `named`:
     * a name of the operator is known at all.
     */
    operator: z
      .strictObject({
        sign: z.enum(['confirmed', 'likely', 'unknown']),
        n: count()
          .max(MEETING_PEOPLE_MAX - 1)
          .optional(),
        named: z.boolean(),
        liftRefused: z.boolean().optional(),
      })
      .optional(),
  }),
  untrusted: z
    .record(z.string().regex(MEETING_PEOPLE_KEY), untrustedSchema('party'))
    .refine((names) => Object.keys(names).length <= MEETING_PEOPLE_MAX),
});
export type MeetingPeopleEvent = z.infer<typeof MeetingPeopleEventSchema>;

// --- The operator's own notes (s24-own-notes) ----------------------------------------------------

export const SCREEN_NOTE_CHANGES = ['added', 'edited', 'deleted', 'pinned'] as const;
export type ScreenNoteChange = (typeof SCREEN_NOTE_CHANGES)[number];

/**
 * One change to one of the operator's own notes on the call screen (s24-own-notes, proposed D125). To the
 * operator's stream only, like `companion.note`, never to `subscribe` or `subscribeAll`, so no guest channel,
 * journal or model reads it. `data` holds the id, the change and whether it is pinned (`pinned` also covers an
 * unpin). The note is the operator's own words, yet it travels under `untrusted` with the origin `operator` like
 * every piece of free text on the stream (the frame rule: `data` carries no text); a delete carries none.
 */
export const ScreenNoteEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.note'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    noteId: eventId(),
    change: z.enum(SCREEN_NOTE_CHANGES),
    pinned: z.boolean(),
  }),
  untrusted: untrusted({ text: untrustedSchema('operator') }),
});
export type ScreenNoteEvent = z.infer<typeof ScreenNoteEventSchema>;

// --- Where the call screen's steps stand (s24-listening-gate) --------------------------------------

/** The call screen's steps (proposed D125): quick points, answers to the operator, lookups. */
export const SCREEN_STEPS = ['points', 'ask', 'lookup'] as const;
export type ScreenStep = (typeof SCREEN_STEPS)[number];
/**
 * Why a screen step is stopped: Cardea is `not_in_call` (it is not announced and listening there), listening was
 * stopped (`listening_stopped`, for the rest of the meeting), the meeting `ended`, or, from later stories, the
 * screen's `spend_limit` or the step `switched_off`.
 */
export const SCREEN_STEP_STOPS = ['not_in_call', 'listening_stopped', 'ended', 'spend_limit', 'switched_off'] as const;
export type ScreenStepStop = (typeof SCREEN_STEP_STOPS)[number];
/**
 * Who stopped listening, in the words of the meeting state: somebody in the meeting asked it to stop recording or
 * to leave (s18-sit-in), or the operator stopped local capture for an objection or a removal (D97).
 */
export const SCREEN_STOP_CAUSES = ['stop_recording', 'asked_to_leave', 'objection', 'removed'] as const;
export type ScreenStopCause = (typeof SCREEN_STOP_CAUSES)[number];
/** How Cardea hears the meeting while the gate is open. */
export const SCREEN_HEARING = ['sitting_in', 'hosting', 'capture'] as const;
export type ScreenHearing = (typeof SCREEN_HEARING)[number];

/** What a screen step wrote and code dropped (s24-points): a quick point, an agreed/open item, a candidate. */
export const SCREEN_DROPPED = ['point', 'item', 'candidate'] as const;
export type ScreenDropped = (typeof SCREEN_DROPPED)[number];
/**
 * Why code dropped it: it names no line it was given (`none`), repeats an earlier one (`repeat`), is a candidate
 * that is not a word or a host of a line (`not_heard`), or its lines were over 120 seconds old (`stale`).
 */
export const SCREEN_DROP_REASONS = ['none', 'repeat', 'not_heard', 'stale'] as const;
export type ScreenDropReason = (typeof SCREEN_DROP_REASONS)[number];

/**
 * Whether one step of the call screen may run in a meeting, and why not (s24-listening-gate). To the operator's
 * stream only, like `companion.state`. `beforeSeq` is the `seq` of the stop: the ask step may still read lines
 * numbered before it, and nothing after. No text rides on it.
 */
export const ScreenStateEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.state'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    step: z.enum(SCREEN_STEPS),
    state: z.enum(['running', 'stopped']),
    reason: z.enum(SCREEN_STEP_STOPS).optional(),
    via: z.enum(SCREEN_HEARING).optional(),
    cause: z.enum(SCREEN_STOP_CAUSES).optional(),
    beforeSeq: z.number().int().positive().optional(),
    spentCents: count().max(100_000).optional(),
    /** The screen's spend limit for the call, with `spentCents` (s24-points). */
    limitCents: count().max(100_000).optional(),
    /** What a step wrote and code dropped, with why (s24-points); the step goes on running. */
    dropped: z.enum(SCREEN_DROPPED).optional(),
    dropReason: z.enum(SCREEN_DROP_REASONS).optional(),
  }),
});
export type ScreenStateEvent = z.infer<typeof ScreenStateEventSchema>;

// --- Quick points, agreed and open, and candidates (s24-points) -----------------------------------

/** The most call lines one point, item or candidate names. */
export const SCREEN_LINES_MAX = 12;
/** What an agreed/open item is. */
export const SCREEN_AGENDA_KINDS = ['agreed', 'open'] as const;
export type ScreenAgendaKind = (typeof SCREEN_AGENDA_KINDS)[number];
/** What happened to an item: new, moved from open to agreed (or back), or dropped from the list. */
export const SCREEN_AGENDA_CHANGES = ['added', 'moved', 'dropped'] as const;
export type ScreenAgendaChange = (typeof SCREEN_AGENDA_CHANGES)[number];

const callLines = () => z.array(z.number().int().positive()).min(1).max(SCREEN_LINES_MAX);

/**
 * One quick point of the points step (s24-points, proposed D125 (2)): to the operator's stream only, like
 * `companion.note`, never to `subscribe` or `subscribeAll`. `data` names the point and the call lines (turn
 * numbers) it came from, and whether the operator hid or pinned it; the point is outside text of the origin
 * `companion_note`. A hide or a pin publishes the point again with the same id and no text.
 */
export const ScreenPointEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.point'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    pointId: eventId(),
    lines: callLines(),
    hidden: z.boolean().optional(),
    pinned: z.boolean().optional(),
  }),
  untrusted: untrusted({ text: untrustedSchema('companion_note') }),
});
export type ScreenPointEvent = z.infer<typeof ScreenPointEventSchema>;

/**
 * One change to the agreed/open list (s24-points): an item `added`, `moved` between open and agreed (the same id,
 * never a second item), or `dropped`. `kind` is where the item is after the change. Its text is outside text of the
 * origin `companion_note`.
 */
export const ScreenAgendaEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.agenda'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    itemId: eventId(),
    kind: z.enum(SCREEN_AGENDA_KINDS),
    change: z.enum(SCREEN_AGENDA_CHANGES),
    lines: callLines(),
  }),
  untrusted: untrusted({ text: untrustedSchema('companion_note') }),
});
export type ScreenAgendaEvent = z.infer<typeof ScreenAgendaEventSchema>;

/**
 * A name or a site somebody said, which the lookup step may look up when the operator asks (s24-points): only a
 * word or a host that appears in the lines it names. Its text is outside text of the origin `party`.
 */
export const ScreenCandidateEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.candidate'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    candidateId: eventId(),
    lines: callLines(),
  }),
  untrusted: untrusted({ text: untrustedSchema('party') }),
});
export type ScreenCandidateEvent = z.infer<typeof ScreenCandidateEventSchema>;

// --- Lookups (s24-research) --------------------------------------------------------------------------

/** Where one lookup stands: asked, the page's description found, nothing on the page, refused, or failed. */
export const SCREEN_LOOKUP_STATES = ['pending', 'found', 'nothing', 'refused', 'failed'] as const;
export type ScreenLookupState = (typeof SCREEN_LOOKUP_STATES)[number];
/**
 * Why a lookup was refused or failed: the host is not a public company domain (`not_a_company`, which covers an IP
 * address, a free mail domain and a local name), lookups are off (`switched_off`, `lookup.none`), the step may not
 * run (`not_in_call`, `listening_stopped`, `ended`), the cap of 10 per call is reached (`limit`), or the page did not
 * answer in time (`timeout`).
 */
export const SCREEN_LOOKUP_REASONS = [
  'not_a_company',
  'switched_off',
  'not_in_call',
  'listening_stopped',
  'ended',
  'limit',
  'timeout',
] as const;
export type ScreenLookupReason = (typeof SCREEN_LOOKUP_REASONS)[number];

/**
 * One lookup of the lookup step (s24-research, proposed D125 (5)): `pending` at once on the press, then `found`, with
 * the page's own description quoted, `nothing`, `refused` or `failed`. To the operator's stream only, like
 * `companion.note`. The host and the description come from outside (a name heard in the call, a page): data of the
 * origin `party`, never an instruction, and the description goes to no model. `at` of the `found` event is when the
 * page was read.
 */
export const ScreenLookupEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.lookup'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    lookupId: eventId(),
    state: z.enum(SCREEN_LOOKUP_STATES),
    reason: z.enum(SCREEN_LOOKUP_REASONS).optional(),
    /** The candidate it was asked for, when a candidate was looked up. */
    candidateId: eventId().optional(),
  }),
  untrusted: untrusted({ host: untrustedSchema('party'), description: untrustedSchema('party') }),
});
export type ScreenLookupEvent = z.infer<typeof ScreenLookupEventSchema>;

// --- Asking Cardea (s24-ask-cardea) ----------------------------------------------------------------

/** The most knowledge entries, brief lines and notes one answer names. */
export const SCREEN_ENTRIES_MAX = 12;
/**
 * How an answer ended: Cardea `answered`, naming lines or entries; it found `not_found` anything it was given that
 * answers ("I could not find that in the call"); or the model call `failed`.
 */
export const SCREEN_ANSWER_STATES = ['answered', 'not_found', 'failed'] as const;
export type ScreenAnswerState = (typeof SCREEN_ANSWER_STATES)[number];

/**
 * A question the operator typed to Cardea on the call screen (s24-ask-cardea, proposed D125 (3)): to the operator's
 * stream only, never to `subscribe` or `subscribeAll`. It is published the moment the question is taken, so the
 * screen shows "Thinking" at once; its `screen.answer` follows with the same `askId`. The question is the operator's
 * own words, carried under `untrusted` with the origin `operator` (the frame rule: `data` carries no text).
 */
export const ScreenAskEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.ask'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    askId: eventId(),
    by: z.literal('operator'),
  }),
  untrusted: untrusted({ text: untrustedSchema('operator') }),
});
export type ScreenAskEvent = z.infer<typeof ScreenAskEventSchema>;

/**
 * Cardea's answer to one question (s24-ask-cardea): the call lines (turn numbers) and the entries it names (`b<n>`
 * a brief line, `n:<id>` an s18 note, `o:<id>` an own note, `k:<id>` a knowledge entry), only ones it was given.
 * At most 600 characters, outside text of the origin `companion_note`; it went to the call's wall before it was
 * published, so the outside step can never carry it into the room.
 */
export const ScreenAnswerEventSchema = z.strictObject({
  seq: z.number().int().positive(),
  scopeId: eventId(),
  meetingId: eventId(),
  at: z.iso.datetime(),
  type: z.literal('screen.answer'),
  audience: z.literal('operator_only'),
  data: z.strictObject({
    askId: eventId(),
    state: z.enum(SCREEN_ANSWER_STATES),
    lines: z.array(z.number().int().positive()).max(SCREEN_LINES_MAX),
    entries: z.array(eventId()).max(SCREEN_ENTRIES_MAX),
  }),
  untrusted: untrusted({ text: untrustedSchema('companion_note') }),
});
export type ScreenAnswerEvent = z.infer<typeof ScreenAnswerEventSchema>;

/**
 * Everything on the call screen's operator-only channel: the steps' state, the operator's own notes, the points
 * step's points, agreed and open items and candidates, lookups, and the operator's questions with Cardea's answers.
 */
export const ScreenEventSchema = z.discriminatedUnion('type', [
  ScreenStateEventSchema,
  ScreenNoteEventSchema,
  ScreenPointEventSchema,
  ScreenAgendaEventSchema,
  ScreenCandidateEventSchema,
  ScreenLookupEventSchema,
  ScreenAskEventSchema,
  ScreenAnswerEventSchema,
]);
export type ScreenEvent = z.infer<typeof ScreenEventSchema>;
