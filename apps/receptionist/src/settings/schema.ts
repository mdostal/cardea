// The settings document of one receptionist (R0.15) and its validation. The document is stored as
// one JSON value in the receptionist's own file; nothing here reads or writes a file.
//
// `recording` and `safety` are reserved blocks: they are stored, validated and shown, and nothing
// outside src/settings reads them yet (D26, B5.22). Only a person confirming at the CLI prompt
// changes either of them (B5.24, B5.27); see the settings service and src/settings/safety.ts.

import { isSupportedCountry } from 'libphonenumber-js';
import { z } from 'zod';
import { VOICE_RUNTIME_CAPABILITY } from '../capabilities.js';
import { AUTONOMY_MODES } from '../channels/autonomy.js';
import { accountLabel, connectionKey } from '../channels/connection.js';
import { HANDOVER_RINGS, type HandoverRing, type PushKind } from '../contracts/push.js';
import { validRules } from '../meetings/call-tools.js';
import { machineTimeZone } from '../meetings/chat/time.js';
import { OWN_WORDING_MAX } from '../recording/wording.js';
import { houseRulesBlock } from './house-rules.js';

export {
  ACCOUNT_LABEL,
  ACCOUNT_LABEL_MAX,
  accountLabel,
  connectionKey,
  parseConnectionKey,
} from '../channels/connection.js';

import { ACCOUNTS_BLOCK, AccountRulesSchema } from '../answers/account-rules.js';
import { ANSWERS_BLOCK, AnswerRulesSchema } from '../answers/rules.js';
import {
  CHATTINESS,
  type Chattiness,
  SELLER_HANDLING_DEFAULT,
  SELLER_HANDLINGS,
  SELLERS_DEFAULT_SIGNS,
  SELLERS_KEEP_LIMIT,
  SELLERS_SIGN_MAX,
  SELLERS_SIGNS_MAX,
  SELLERS_STANDING_OFFER_MAX,
  type SellerHandling,
} from '../contracts/screening.js';
import { grants } from '../knowledge/catalogue.js';
import { STANCE_SETTINGS } from '../meetings/behaviour/stance.js';
import {
  OLD_ROOM_SOUND_NAMES,
  ROOM_SOUND_CHOICES,
  ROOM_SOUND_DEFAULTS,
  ROOM_SOUND_KINDS,
  ROOM_SOUND_LEVEL,
  type RoomSoundSettings,
  roomSoundNameNow,
} from '../room-sound/kinds.js';
import {
  RING_SECONDS,
  THROUGH_CHOICES,
  type ThroughChoice,
  UNANSWERED_CHOICES,
  type UnansweredChoice,
} from '../screening/through-choice.js';
import {
  PRONUNCIATION_SPOKEN_MAX,
  PRONUNCIATION_TERM_MAX,
  PRONUNCIATIONS_MAX,
  type PronunciationMap,
} from '../speech/pronunciation.js';
import { contextAsksBlock } from './context-asks.js';
import { improveBlock } from './improve.js';
import { personaBlock } from './persona.js';
import { researchBlock } from './research.js';
import { screenBlock } from './screen.js';

export {
  CHATTINESS,
  type Chattiness,
  PRONUNCIATION_SPOKEN_MAX,
  PRONUNCIATION_TERM_MAX,
  PRONUNCIATIONS_MAX,
  type PronunciationMap,
  SELLER_HANDLINGS,
  SELLERS_DEFAULT_SIGNS,
  SELLERS_KEEP_LIMIT,
  SELLERS_SIGN_MAX,
  SELLERS_SIGNS_MAX,
  SELLERS_STANDING_OFFER_MAX,
  type SellerHandling,
};

export const SETTINGS_VERSION = 1;

/** The current version of the `response_rules` block itself. */
export const RESPONSE_RULES_VERSION = 1;

/** The version of the fixed rules a new receptionist starts on. */
export const SAFETY_RULES_VERSION = 1;

export const LEVELS = ['basic', 'responding'] as const;
export type Level = (typeof LEVELS)[number];

export const TYPE_IDS = ['incoming-calls', 'full', 'internal-call-centre', 'cautious-screener'] as const;
export type TypeId = (typeof TYPE_IDS)[number];

/** A failure the operator can fix. The message names the problem and never holds a setting value. */
export class SettingsError extends Error {
  override name = 'SettingsError';
}

const adapterId = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z_]*\.[a-z0-9][a-z0-9_-]*$/, 'an adapter id looks like memory.builtin');

const capabilityId = z.string().regex(/^[a-z][a-z_]{0,31}$/);

/** The name of a rule block inside `response_rules`, for example `screening`. */
export const RULE_BLOCK_NAME = /^[a-z][a-z0-9_]{0,31}$/;

const ruleBlock = z.looseObject({ version: z.number().int().positive() });

/**
 * `version` and `may_respond` are the keys this version knows. Any other key is a rule block owned
 * by a later feature: it is kept as it is and must carry its own `version` (B5.7). `answers` is
 * this version's: it is checked strictly, so a never-say list that cannot be read is never ignored.
 */
const responseRules = z
  .looseObject({ version: z.number().int().positive(), may_respond: z.boolean() })
  .superRefine((rules, ctx) => {
    for (const [name, block] of Object.entries(rules)) {
      if (name === 'version' || name === 'may_respond') continue;
      if (!RULE_BLOCK_NAME.test(name)) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'a rule block name is lower case letters, digits and _',
        });
      } else if (!ruleBlock.safeParse(block).success) {
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'a rule block is an object with its own version number',
        });
      } else if (name === ANSWERS_BLOCK) {
        for (const issue of AnswerRulesSchema.safeParse(block).error?.issues ?? []) {
          ctx.addIssue({ code: 'custom', path: [name, ...issue.path], message: issue.message });
        }
      } else if (name === ACCOUNTS_BLOCK) {
        for (const issue of AccountRulesSchema.safeParse(block).error?.issues ?? []) {
          ctx.addIssue({ code: 'custom', path: [name, ...issue.path], message: issue.message });
        }
      }
    }
  });

const flag = (name: string) => z.boolean({ error: () => `${name} must be true or false` });

const recording = z
  .strictObject({
    audio_default: z.boolean({ error: () => 'recording.audio_default must be true, false or not chosen' }).nullable(),
    per_call_override: flag('recording.per_call_override'),
    announce: flag('recording.announce'),
    // How callers are told (PANT-4294): short, long or an own sentence. Left out, long. What is said is checked as it
    // is said (recording/wording.ts), so a sentence a later check no longer knows is never a broken document.
    wording: z
      .string({ error: () => 'recording.wording must be text' })
      .max(OWN_WORDING_MAX)
      .optional(),
  })
  .superRefine((block, ctx) => {
    if (block.audio_default === true && block.announce === false) {
      ctx.addIssue({
        code: 'custom',
        path: ['announce'],
        message:
          'recording.announce cannot be false while recording.audio_default is true: callers are told when audio is recorded',
      });
    }
  });

const safety = z.strictObject({
  rules_version: z.number().int().positive(),
  operator_segments: z.array(z.string().max(4000)).max(64),
});

/** How many days a period may be. */
export const RETENTION_DAYS_MAX = 3650;

const days = (name: string) =>
  z
    .number({
      error: () => `retention.${name} must be a whole number of days from 1 to ${RETENTION_DAYS_MAX}, or keep`,
    })
    .int()
    .min(1)
    .max(RETENTION_DAYS_MAX)
    .nullable()
    .default(null);

/** How long a receptionist set up from now on keeps the sound of phone calls (PANT-3736). */
export const NEW_RECORDINGS_DAYS = 30;

/** How long what is stored about callers is kept, in days; null keeps it. */
const retention = z.strictObject({
  transcripts_days: days('transcripts_days'),
  contacts_days: days('contacts_days'),
  recordings_days: days('recordings_days'),
  /** When a transcript is deleted, the lines of a caller's card that came only from it go too. Absent means no. */
  card_follows_transcripts: z
    .boolean({ error: () => 'retention.card_follows_transcripts must be true or false' })
    .optional(),
});
/** The periods; `card_follows_transcripts` is not one. */
export type RetentionSettings = Omit<z.infer<typeof retention>, 'card_follows_transcripts'>;

const adapterChoice = z.strictObject({ id: adapterId, settings: z.record(z.string(), z.unknown()) });

/** Who a text channel serves (channels plan 4.3): only the operator, or guests as well. */
export const AUDIENCES = ['operator_only', 'guests'] as const;
export type Audience = (typeof AUDIENCES)[number];

/** At most this many text channels on one receptionist (channels plan 4.2). */
export const CHANNELS_MAX = 8;

/**
 * One connected text channel. `adapters.channel` stays the live phone channel; these run beside it.
 * Whether the id names a `message` channel of this build is checked against the registry
 * (`channelsProblem` in src/settings/channels.ts), which this schema cannot see.
 */
const channelEntry = z.strictObject({
  id: adapterId.refine((id) => id.startsWith('channel.'), 'a connected channel is a channel adapter'),
  /** Absent for the adapter's first (default) account; existing installs keep theirs with no change. */
  account: accountLabel.optional(),
  settings: z.record(z.string(), z.unknown()),
  audience: z.enum(AUDIENCES, { error: () => 'audience must be operator_only or guests' }),
  /**
   * What the connection may do on its own (PANT-2940, D88). Absent: it drafts only once it serves
   * guests, as before modes existed. Set by `settings set <slug> autonomy.<connection> <mode>`.
   */
  autonomy: z.enum(AUTONOMY_MODES).optional(),
  replies_hold: z.boolean().optional(),
});

/** Mail and LinkedIn channels start with `replies.hold` on; existing chat channels keep it off (D61). */
const HOLD_BY_DEFAULT = /^channel\.(gmail|imap|mail|email|linkedin)([._-]|$)/;
export const defaultRepliesHold = (adapterIdValue: string): boolean => HOLD_BY_DEFAULT.test(adapterIdValue);

export const REPLIES_EXPIRE_DAYS = { default: 7, min: 1, max: 365 } as const;

const replies = z.strictObject({
  hold: flag('replies.hold').optional(),
  expire_days: z
    .number({
      error: () =>
        `replies.expire_days must be a whole number from ${REPLIES_EXPIRE_DAYS.min} to ${REPLIES_EXPIRE_DAYS.max}`,
    })
    .int(`replies.expire_days must be a whole number from ${REPLIES_EXPIRE_DAYS.min} to ${REPLIES_EXPIRE_DAYS.max}`)
    .min(
      REPLIES_EXPIRE_DAYS.min,
      `replies.expire_days must be a whole number from ${REPLIES_EXPIRE_DAYS.min} to ${REPLIES_EXPIRE_DAYS.max}`,
    )
    .max(
      REPLIES_EXPIRE_DAYS.max,
      `replies.expire_days must be a whole number from ${REPLIES_EXPIRE_DAYS.min} to ${REPLIES_EXPIRE_DAYS.max}`,
    )
    .optional(),
});

/**
 * What waits for an approval in Human Review before it goes out in the owner's name (PANT-3807), per kind of
 * message: `reply` answers a message that came in; `new_message` is one Cardea starts. Absent or off: as before.
 */
const humanReview = z.strictObject({
  reply: flag('human_review.reply').optional(),
  new_message: flag('human_review.new_message').optional(),
});

const channels = z
  .array(channelEntry)
  .max(CHANNELS_MAX, `channels holds at most ${CHANNELS_MAX} text channels`)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
      const key = connectionKey(entry);
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'id'],
          message: `${key} is connected twice; one connection per adapter and account`,
        });
      }
      seen.add(key);
    });
  });

/**
 * The text limits (channels plan 4.1): each key is optional, its default is also its hard upper
 * bound except `idle_minutes`, which defaults to 30 and may go up to 240.
 */
export const TEXT_LIMITS = {
  idle_minutes: { default: 30, max: 240 },
  messages_per_minute: { default: 20, max: 20 },
  sessions_per_contact_day: { default: 10, max: 10 },
  sessions_per_day: { default: 200, max: 200 },
} as const;
export type TextLimitKey = keyof typeof TEXT_LIMITS;

const limit = (key: TextLimitKey) =>
  z
    .number({ error: () => `text.${key} must be a whole number` })
    .int(`text.${key} must be a whole number`)
    .min(1, `text.${key} must be at least 1`)
    .max(TEXT_LIMITS[key].max, `text.${key} must be at most ${TEXT_LIMITS[key].max}`)
    .optional();

const text = z.strictObject({
  idle_minutes: limit('idle_minutes'),
  messages_per_minute: limit('messages_per_minute'),
  sessions_per_contact_day: limit('sessions_per_contact_day'),
  sessions_per_day: limit('sessions_per_day'),
});

/** Notices to the operator's own channels (channels plan 4.3). `include_summary` is a protected key. */
const notices = z.strictObject({
  include_summary: flag('notices.include_summary').optional(),
  include_brief: flag('notices.include_brief').optional(),
});

/**
 * What a receptionist's contact book does without asking (PANT-2881, D81). `auto_send` is off unless an
 * operator turned it on at the terminal: every proposal then waits in the contacts outbox for a send.
 */
const contactsSink = z.strictObject({ auto_send: flag('contacts_sink.auto_send') });

/** What people may do about their own identity (channels plan 4.4). `self_pairing` is a protected key. */
const identity = z.strictObject({ self_pairing: flag('identity.self_pairing') });

/** Push notifications to the operator's browsers (s12-push): every kind is on until it is switched off. */
const push = z.strictObject({
  approval: flag('push.approval').optional(),
  handover: flag('push.handover').optional(),
  booking: flag('push.booking').optional(),
  message: flag('push.message').optional(),
  // PANT-3400: a call's notes and action items are written.
  notes: flag('push.notes').optional(),
  // PANT-3366: people wait in a meeting the operator is late for, and the assistant asks before it starts.
  cover: flag('push.cover').optional(),
  // PANT-3416: a booking was held and waits for the operator's yes.
  request: flag('push.request').optional(),
  // s18-private-notes: the internal assistant wrote a private note; the push says "new note" only.
  companion: flag('push.companion').optional(),
  // PANT-3654: a caller was missed (forward failed, busy, never reached Cardea, hung up before a word).
  missed: flag('push.missed').optional(),
});

/** How long a live conversation that asks for the operator waits for a paired device, in seconds (s12-push). */
export const HANDOVER_WAIT_SECONDS = { default: 20, min: 5, max: 120 } as const;
const HANDOVER_WAIT_RULE = `handover.wait_seconds must be a whole number from ${HANDOVER_WAIT_SECONDS.min} to ${HANDOVER_WAIT_SECONDS.max}`;
const RING_SECONDS_RULE = `handover.ring_seconds must be a whole number from ${RING_SECONDS.min} to ${RING_SECONDS.max}`;
const handover = z.strictObject({
  through: z
    .enum(THROUGH_CHOICES, { error: () => `handover.through must be one of ${THROUGH_CHOICES.join(', ')}` })
    .optional(),
  ring_seconds: z
    .number({ error: () => RING_SECONDS_RULE })
    .int(RING_SECONDS_RULE)
    .min(RING_SECONDS.min, RING_SECONDS_RULE)
    .max(RING_SECONDS.max, RING_SECONDS_RULE)
    .optional(),
  unanswered: z
    .enum(UNANSWERED_CHOICES, { error: () => `handover.unanswered must be one of ${UNANSWERED_CHOICES.join(', ')}` })
    .optional(),
  ring: z.enum(HANDOVER_RINGS, { error: () => `handover.ring must be one of ${HANDOVER_RINGS.join(', ')}` }).optional(),
  wait_seconds: z
    .number({ error: () => HANDOVER_WAIT_RULE })
    .int(HANDOVER_WAIT_RULE)
    .min(HANDOVER_WAIT_SECONDS.min, HANDOVER_WAIT_RULE)
    .max(HANDOVER_WAIT_SECONDS.max, HANDOVER_WAIT_RULE)
    .optional(),
});

/**
 * The numbers of the search through a caller's earlier conversations (m6-recall): how much of them one
 * turn brings along, how much of the last one, both in characters and 0 for nothing, and how long a turn
 * waits for the search.
 */
export const RECALL_LIMITS = {
  recall_max_chars: { default: 6000, min: 0, max: 8000 },
  last_call_max_chars: { default: 2000, min: 0, max: 8000 },
  recall_wait_ms: { default: 150, min: 50, max: 1000 },
} as const;
export type RecallKey = keyof typeof RECALL_LIMITS;
export type RecallSettings = Record<RecallKey, number>;

const recallNumber = (key: RecallKey) => {
  const { min, max } = RECALL_LIMITS[key];
  const error = `memory.${key} must be a whole number from ${min} to ${max}`;
  return z.number({ error }).int(error).min(min, error).max(max, error).optional();
};

/** What is remembered of earlier conversations, and what is said of it. `mention_first` is a protected key. */
const memory = z.strictObject({
  mention_first: flag('memory.mention_first').optional(),
  recall_max_chars: recallNumber('recall_max_chars'),
  last_call_max_chars: recallNumber('last_call_max_chars'),
  recall_wait_ms: recallNumber('recall_wait_ms'),
});

/**
 * The background brain (PANT-2904, PANT-3537): a second, stronger model that thinks while the quick one
 * talks. `mode` is the operator's choice: `layered` or `quick`; without one it is on when the provider has a
 * stronger model than the front one (adapters/llm/deep.ts). The numbers are the brain's own budget.
 */
export const BRAIN_MODES = ['layered', 'quick'] as const;
export type BrainMode = (typeof BRAIN_MODES)[number];
export const BRAIN_LIMITS = {
  timeout_ms: { default: 20_000, min: 2_000, max: 60_000 },
  max_thoughts: { default: 4, min: 1, max: 8 },
} as const;
export type BrainKey = keyof typeof BRAIN_LIMITS;
/** The longest model name `brain.model` takes. */
export const BRAIN_MODEL_MAX = 100;
/** What a model name may look like: provider model ids, with no spaces or control characters. */
export const BRAIN_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;

const brainNumber = (key: BrainKey) => {
  const { min, max } = BRAIN_LIMITS[key];
  const error = `brain.${key} must be a whole number from ${min} to ${max}`;
  return z.number({ error }).int(error).min(min, error).max(max, error).optional();
};

const brain = z.strictObject({
  mode: z.enum(BRAIN_MODES).optional(),
  model: z
    .string()
    .max(BRAIN_MODEL_MAX, `brain.model must be at most ${BRAIN_MODEL_MAX} characters`)
    .regex(BRAIN_MODEL_PATTERN, 'brain.model must be a model name, or llm.<adapter>/<model>')
    .optional(),
  timeout_ms: brainNumber('timeout_ms'),
  max_thoughts: brainNumber('max_thoughts'),
});

/** The brain as a document has it: the choices, undefined where nobody chose, and each number or its default. */
export interface BrainSettings {
  mode: BrainMode | undefined;
  model: string | undefined;
  timeout_ms: number;
  max_thoughts: number;
}

export function brainOf(document: object): BrainSettings {
  const stored = (document as { brain?: Partial<BrainSettings> }).brain;
  return {
    mode: BRAIN_MODES.find((mode) => mode === stored?.mode),
    model: typeof stored?.model === 'string' && stored.model !== '' ? stored.model : undefined,
    timeout_ms: stored?.timeout_ms ?? BRAIN_LIMITS.timeout_ms.default,
    max_thoughts: stored?.max_thoughts ?? BRAIN_LIMITS.max_thoughts.default,
  };
}

/** The model that scores finished calls (PANT-3286): `<model>` of the receptionist's own llm adapter, or `llm.<adapter>/<model>`. */
const judge = z.strictObject({
  model: z
    .string()
    .max(BRAIN_MODEL_MAX, `judge.model must be at most ${BRAIN_MODEL_MAX} characters`)
    .regex(BRAIN_MODEL_PATTERN, 'judge.model must be a model name, or llm.<adapter>/<model>')
    .optional(),
});

/** The judge's model as a document has it; undefined while none is chosen. */
export function judgeModelOf(document: object): string | undefined {
  const model = (document as { judge?: { model?: unknown } }).judge?.model;
  return typeof model === 'string' && model !== '' ? model : undefined;
}

/** Which invitations the receptionist joins with no person involved (meetings plan 4.6, 4.7). */
export const AUTO_JOIN = ['trusted_organisers', 'anyone', 'off'] as const;
/** Which calendar events are invitations: those that list `invite_address`, or every event. */
export const MEETING_SELECT = ['attendee', 'every_event'] as const;
/** The ways into a meeting, in the order they are tried by default (D33). */
export const JOIN_KINDS = ['dial_in', 'browser', 'hosted'] as const;
export type JoinKind = (typeof JOIN_KINDS)[number];
/** The meeting services that have an order of their own (PANT-4311, D182); any other link goes by `meetings.order`. */
export const MEETING_SERVICES = ['google_meet', 'zoom', 'teams', 'webex'] as const;
export type MeetingService = (typeof MEETING_SERVICES)[number];
/**
 * Every way to a meeting's words. Live in it: `browser`, `dial_in`, `hosted`. Live beside it, hearing only: `feed`, and
 * `this_computer`, which never starts by itself and only asks. `afterwards`: the service's own transcript.
 */
export const WAY_KINDS = ['browser', 'dial_in', 'hosted', 'feed', 'this_computer', 'afterwards'] as const;
export type WayKind = (typeof WAY_KINDS)[number];
export const MEETING_STT = ['captions', 'stt.google', VOICE_RUNTIME_CAPABILITY] as const;
/** What is a turn in a meeting: everything said, or only what is said to the receptionist. */
export const MEETING_LISTEN = ['conversation', 'addressed'] as const;
/**
 * How the receptionist is in a meeting (PANT-2716, PANT-3281): `host` runs the conversation, `meeting` takes part
 * as a guest that answers and keeps notes, `screen` runs the screening of a call, and `auto` hosts a meeting its
 * own account organises or one with a single other person, and is a guest in any other. Calls always screen.
 */
export const MEETING_STANCE = STANCE_SETTINGS;
/**
 * How it is in a meeting the operator is in, or expected in (PANT-4525): `polite` answers its name and seldom adds
 * something, `listen` only answers its name, and `take_part` is as in any other meeting. The operator speaks for
 * themselves there.
 */
export const MEETING_WITH_OPERATOR = ['polite', 'listen', 'take_part'] as const;
export type MeetingWithOperator = (typeof MEETING_WITH_OPERATOR)[number];
/** The one place that says which it is where nobody chose. */
export const WITH_OPERATOR_DEFAULT: MeetingWithOperator = 'polite';

/** What becomes of a meeting whose receptionist is not ready (PANT-3284): `join` tells the operator and goes in. */
export const WHEN_NOT_READY = ['join', 'hold'] as const;
/** Whether the seat sends the operator a picture of the meeting room (PANT-3375): never, or on the operator's ask. */
export const ROOM_PICTURE = ['off', 'ask'] as const;

export const TRUSTED_ORGANISERS_MAX = 100;
export const JOINERS_MAX = 8;
/** The operator's own calendars listed on the Meetings page (PANT-3758). */
export const YOUR_CALENDARS_MAX = 20;
/** A calendar's id as its account names it: one word, and never shown as text of ours. */
export const CALENDAR_ID = /^[^\s/?#]{1,254}$/;
export const DIAL_IN_COUNTRIES_MAX = 20;
export const MEETING_OPENING_LINE_MAX = 300;
export const MEETING_DISPLAY_NAME_MAX = 120;
/** Networking mode's intro (PANT-2766): the blurb and its links, posted to a meeting chat. */
export const INTRO_TEXT_MAX = 500;
export const INTRO_LINKS_MAX = 5;
export const INTRO_LINK_MAX = 300;
/** Whether the intro is approved by the operator first (the default, draft / hold) or posted by itself. */
export const INTRO_POST = ['ask', 'auto'] as const;
/**
 * Cover for me (s19): whether the role only takes notes when the operator is late (the default) or may
 * stand in for them, after how many whole minutes, and the names the operator joins under.
 */
export const COVER_MODES = ['notes', 'cover'] as const;
export type CoverMode = (typeof COVER_MODES)[number];
export const COVER_AFTER_MINUTES = { default: 5, min: 1, max: 30 } as const;
export const COVER_OPERATOR_NAMES_MAX = 5;
export const COVER_OPERATOR_NAME_MAX = 60;
export const COVER_SPOKEN_NAME_MAX = 40;
/**
 * The internal assistant in a meeting the operator attends (s18-sit-in, proposed D118). The two lines are
 * the operator's own text; the four choices are the plan's open decisions, each a setting with the plan's
 * default first.
 */
export const COMPANION_LINE_MAX = 300;
/**
 * Whether the assistant sitting in may speak or post to the room (s18-speak-up, proposed D127): `off` (the default),
 * `ask` (the operator says yes to each line first) or `auto` (within the limits, its own step up). Every move is
 * approved at the terminal (D41).
 */
export const COMPANION_ROOM_VOICE = ['off', 'ask', 'auto'] as const;
export type CompanionRoomVoice = (typeof COMPANION_ROOM_VOICE)[number];
/** The values stored before the room voice existed: both read as `off`. */
const COMPANION_ROOM_VOICE_STORED = [...COMPANION_ROOM_VOICE, 'ask_first', 'within_limits'] as const;
/** What "ask about ..." does: the outside step writes its own line, or the words are said as they are. */
export const COMPANION_ASK_ABOUT = ['own_line', 'word_for_word'] as const;
/** Which meetings it sits in on: only those switched on, or every meeting the operator attends. */
export const COMPANION_SIT_IN = ['switched_on', 'every_attended'] as const;
/** What a verified Slack direct message gets: the full note, or only that there is one and a link. */
export const COMPANION_PRIVATE_NOTE = ['full_note', 'link_only'] as const;
/**
 * The inside step's limits (s18-notice, proposed D121), each a whole number in its range: notes per call (0 is off),
 * seconds between notes, and spend per call in cents.
 */
export const COMPANION_NOTES_PER_CALL = { default: 5, min: 0, max: 12 } as const;
export const COMPANION_NOTE_GAP_SECONDS = { default: 90, min: 30, max: 600 } as const;
export const COMPANION_SPEND_CENTS = { default: 25, min: 5, max: 200 } as const;
/**
 * The room voice's limits (s18-speak-up, plan section 5): lines said or posted per call (0 is none), minutes between
 * two of them, and seconds of silence before one. The length of a line is fixed (`ROOM_LINE_MAX_CHARS`).
 */
export const COMPANION_ROOM_LINES_PER_CALL = { default: 2, min: 0, max: 4 } as const;
export const COMPANION_ROOM_LINE_GAP_MINUTES = { default: 5, min: 2, max: 30 } as const;
export const COMPANION_ROOM_PAUSE_SECONDS = { default: 2, min: 1, max: 5 } as const;

const SINGLE_LINE = /^[^\p{Cc}]+$/u;

/** The whole-number meeting settings: default and limits. Every one is finite (D42). */
export const MEETING_NUMBERS = {
  'dial_in.settle_seconds': { default: 8, min: 1, max: 60 },
  sync_minutes: { default: 5, min: 1, max: 60 },
  join_before_seconds: { default: 30, min: 0, max: 600 },
  late_join_minutes: { default: 10, min: 0, max: 60 },
  admit_wait_seconds: { default: 300, min: 30, max: 900 },
  operator_wait_seconds: { default: 120, min: 30, max: 600 },
  max_minutes: { default: 60, min: 1, max: 240 },
  max_joins_per_day: { default: 8, min: 1, max: 50 },
  max_concurrent_meetings: { default: 1, min: 1, max: 10 },
  /** Null keeps meetings, with their title and page, until the operator sets a period (PANT-4255). */
  keep_days: { default: null, min: 1, max: RETENTION_DAYS_MAX },
  /** How long nothing may be heard while people are there before it says it cannot hear anyone; 0 never. */
  deaf_notice_seconds: { default: 90, min: 0, max: 600 },
  /** How long the one rejoin after a dropped connection may take before it gives up (PANT-2764); 0 never rejoins. */
  rejoin_seconds: { default: 30, min: 0, max: 300 },
  /**
   * Hosting, how long after it was let in it waits for the first person (PANT-4933); null, the default, waits until
   * the booked end. Recorders and note-takers are nobody. Its longest stay (`max_minutes`) still ends the wait.
   */
  guest_wait_minutes: { default: null, min: 1, max: 240 },
  /** Hosting, how many minutes without a person before the operator is told once that the guest has not come; 0 never. */
  guest_alert_minutes: { default: 5, min: 0, max: 240 },
} as const;
export type MeetingNumberKey = keyof typeof MEETING_NUMBERS;

export const meetingNumberAllowed = (key: MeetingNumberKey): string =>
  `a whole number from ${MEETING_NUMBERS[key].min} to ${MEETING_NUMBERS[key].max}`;

const meetingNumber = (key: MeetingNumberKey) => {
  const error = () => `meetings.${key} must be ${meetingNumberAllowed(key)}`;
  const { min, max } = MEETING_NUMBERS[key];
  return z.number({ error }).int({ error }).min(min, { error }).max(max, { error }).optional();
};

const meetingChoice = <const T extends readonly [string, ...string[]]>(key: string, values: T) =>
  z.enum(values, { error: () => `meetings.${key} must be ${values.join(', ')}` }).optional();

/**
 * An address as it is stored and compared: lower case and ASCII only, so an organiser's address that
 * merely looks like a trusted one never equals it.
 */
export const MEETING_ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/;

const meetingAddress = (key: string) =>
  z
    .string()
    .max(254, `meetings.${key} must be an email address in lower case`)
    .regex(MEETING_ADDRESS, `meetings.${key} must be an email address in lower case`);

const noRepeats = (values: readonly string[]): boolean => new Set(values).size === values.length;

const companionNumber = (key: string, range: { min: number; max: number }) => {
  const error = `meetings.companion.${key} must be a whole number from ${range.min} to ${range.max}`;
  return z.number({ error }).int({ error }).min(range.min, { error }).max(range.max, { error }).optional();
};

const coverAfter = () =>
  `meetings.cover.after_minutes must be a whole number from ${COVER_AFTER_MINUTES.min} to ${COVER_AFTER_MINUTES.max}`;
const coverName = `meetings.cover.operator_names must be at most ${COVER_OPERATOR_NAMES_MAX} names, each 1 to ${COVER_OPERATOR_NAME_MAX} characters on one line without a comma`;
const coverSpoken = `meetings.cover.operator_spoken_name must be 1 to ${COVER_SPOKEN_NAME_MAX} characters on one line`;
const companionLine = (key: string) =>
  z
    .string()
    .min(1, `meetings.companion.${key} must be 1 to ${COMPANION_LINE_MAX} characters on one line`)
    .max(COMPANION_LINE_MAX, `meetings.companion.${key} must be 1 to ${COMPANION_LINE_MAX} characters on one line`)
    .regex(SINGLE_LINE, `meetings.companion.${key} must be 1 to ${COMPANION_LINE_MAX} characters on one line`)
    .optional();

const joinOrder = `meetings.order must be one or more of ${JOIN_KINDS.join(', ')}, each at most once`;
export const WAY_ORDER_RULE = `one or more of ${WAY_KINDS.join(', ')}, each at most once; this_computer only asks, so nothing but afterwards comes after it, and afterwards is last`;
/**
 * The order each service gets by default (PANT-4311, D183): what a person in the meeting sees least of a stranger's
 * browser for, and what costs least, first; a hosted bot last of the live ones. Written into a receptionist when it is
 * made; one made before goes on as it did, and the operator is offered these.
 */
export const RECOMMENDED_ORDERS: Readonly<Record<MeetingService, readonly WayKind[]>> = Object.freeze({
  google_meet: ['browser', 'dial_in', 'hosted', 'afterwards'],
  zoom: ['dial_in', 'hosted', 'this_computer', 'afterwards'],
  teams: ['dial_in', 'browser', 'hosted', 'this_computer', 'afterwards'],
  webex: ['dial_in', 'hosted', 'this_computer'],
});
/** Whether every way in an order can have its turn. */
export const isWayOrder = (order: readonly WayKind[]): boolean => {
  const after = order.indexOf('afterwards');
  const here = order.indexOf('this_computer');
  return (
    order.length > 0 &&
    noRepeats(order) &&
    (after < 0 || after === order.length - 1) &&
    (here < 0 || order.slice(here + 1).every((kind) => kind === 'afterwards'))
  );
};
const wayOrder = z
  .array(z.enum(WAY_KINDS, { error: () => `meetings.orders must hold ${WAY_ORDER_RULE}` }))
  .refine(isWayOrder, `meetings.orders must hold ${WAY_ORDER_RULE}`)
  .optional();
const countries = `meetings.dial_in.allowed_countries must be at most ${DIAL_IN_COUNTRIES_MAX} two-letter country codes, each once`;

/**
 * Meetings (meetings plan 4.6). Every key is optional and only what was changed is stored;
 * `meetingsOf` fills in the defaults. `joiners` is written by the `meetings.joiners.*` operations
 * only, and whether an id names a joiner of this build is checked there, against the registry.
 */
const meetings = z.strictObject({
  auto_join: meetingChoice('auto_join', AUTO_JOIN),
  trusted_organisers: z
    .array(meetingAddress('trusted_organisers'))
    .max(TRUSTED_ORGANISERS_MAX, `meetings.trusted_organisers must be at most ${TRUSTED_ORGANISERS_MAX} addresses`)
    .refine(noRepeats, 'meetings.trusted_organisers must hold each address once')
    .optional(),
  select: meetingChoice('select', MEETING_SELECT),
  invite_address: meetingAddress('invite_address').optional(),
  operator_address: meetingAddress('operator_address').optional(),
  joiners: z
    .array(adapterChoice)
    .max(JOINERS_MAX, `meetings.joiners must be at most ${JOINERS_MAX} joiners`)
    .refine((entries) => noRepeats(entries.map((entry) => entry.id)), 'meetings.joiners must name each adapter once')
    .optional(),
  /** Written by `meetings.yours.choose` only (PANT-3758). */
  your_calendars: z
    .array(z.string().regex(CALENDAR_ID, 'meetings.your_calendars must hold calendar ids'))
    .max(YOUR_CALENDARS_MAX, `meetings.your_calendars must be at most ${YOUR_CALENDARS_MAX} calendars`)
    .refine(noRepeats, 'meetings.your_calendars must hold each calendar once')
    .optional(),
  /** Written by `meetings.yours.notes` only (PANT-4248). */
  notes_calendars: z
    .array(z.string().regex(CALENDAR_ID, 'meetings.notes_calendars must hold calendar ids'))
    .max(YOUR_CALENDARS_MAX, `meetings.notes_calendars must be at most ${YOUR_CALENDARS_MAX} calendars`)
    .refine(noRepeats, 'meetings.notes_calendars must hold each calendar once')
    .optional(),
  order: z
    .array(z.enum(JOIN_KINDS, { error: () => joinOrder }))
    .min(1, joinOrder)
    .refine(noRepeats, joinOrder)
    .optional(),
  orders: z.strictObject({ google_meet: wayOrder, zoom: wayOrder, teams: wayOrder, webex: wayOrder }).optional(),
  notes_services: z
    .array(z.enum(MEETING_SERVICES))
    .refine(noRepeats, 'meetings.notes_services must name each service once')
    .optional(),
  record_audio: flag('meetings.record_audio').optional(),
  hearing: meetingChoice('hearing', MEETING_STT),
  listen: meetingChoice('listen', MEETING_LISTEN),
  tools: z.string().refine(validRules).optional(),
  stance: meetingChoice('stance', MEETING_STANCE),
  dial_in: z
    .strictObject({
      allowed: flag('meetings.dial_in.allowed').optional(),
      notes: flag('meetings.dial_in.notes').optional(),
      allowed_countries: z
        .array(z.string().refine((code): boolean => isSupportedCountry(code), countries))
        .max(DIAL_IN_COUNTRIES_MAX, countries)
        .refine(noRepeats, countries)
        .optional(),
      settle_seconds: meetingNumber('dial_in.settle_seconds'),
    })
    .optional(),
  sync_minutes: meetingNumber('sync_minutes'),
  join_before_seconds: meetingNumber('join_before_seconds'),
  late_join_minutes: meetingNumber('late_join_minutes'),
  admit_wait_seconds: meetingNumber('admit_wait_seconds'),
  operator_wait_seconds: meetingNumber('operator_wait_seconds'),
  max_minutes: meetingNumber('max_minutes'),
  max_joins_per_day: meetingNumber('max_joins_per_day'),
  max_concurrent_meetings: meetingNumber('max_concurrent_meetings'),
  keep_days: meetingNumber('keep_days'),
  deaf_notice_seconds: meetingNumber('deaf_notice_seconds'),
  rejoin_seconds: meetingNumber('rejoin_seconds'),
  guest_wait_minutes: meetingNumber('guest_wait_minutes'),
  guest_alert_minutes: meetingNumber('guest_alert_minutes'),
  opening_line: z
    .string()
    .min(1, `meetings.opening_line must be 1 to ${MEETING_OPENING_LINE_MAX} characters on one line`)
    .max(
      MEETING_OPENING_LINE_MAX,
      `meetings.opening_line must be 1 to ${MEETING_OPENING_LINE_MAX} characters on one line`,
    )
    .regex(SINGLE_LINE, `meetings.opening_line must be 1 to ${MEETING_OPENING_LINE_MAX} characters on one line`)
    .optional(),
  display_name: z
    .string()
    .min(1, `meetings.display_name must be 1 to ${MEETING_DISPLAY_NAME_MAX} characters on one line`)
    .max(
      MEETING_DISPLAY_NAME_MAX,
      `meetings.display_name must be 1 to ${MEETING_DISPLAY_NAME_MAX} characters on one line`,
    )
    .regex(SINGLE_LINE, `meetings.display_name must be 1 to ${MEETING_DISPLAY_NAME_MAX} characters on one line`)
    .optional(),
  ai_clients_may_join: flag('meetings.ai_clients_may_join').optional(),
  say_title: flag('meetings.say_title').optional(),
  when_not_ready: meetingChoice('when_not_ready', WHEN_NOT_READY),
  few_entries_ok: flag('meetings.few_entries_ok').optional(),
  answer_to_name: flag('meetings.answer_to_name').optional(),
  with_operator: meetingChoice('with_operator', MEETING_WITH_OPERATOR),
  greet_arrivals: flag('meetings.greet_arrivals').optional(),
  wait_for_people: flag('meetings.wait_for_people').optional(),
  room_picture: meetingChoice('room_picture', ROOM_PICTURE),
  networking: z
    .strictObject({
      intro_text: z
        .string()
        .min(1, `meetings.networking.intro_text must be 1 to ${INTRO_TEXT_MAX} characters on one line`)
        .max(INTRO_TEXT_MAX, `meetings.networking.intro_text must be 1 to ${INTRO_TEXT_MAX} characters on one line`)
        .regex(SINGLE_LINE, `meetings.networking.intro_text must be 1 to ${INTRO_TEXT_MAX} characters on one line`)
        .optional(),
      intro_links: z
        .array(
          z.string().max(INTRO_LINK_MAX).refine(isIntroLink, 'meetings.networking.intro_links must be https links'),
        )
        .max(INTRO_LINKS_MAX, `meetings.networking.intro_links must be at most ${INTRO_LINKS_MAX} links`)
        .refine(noRepeats, 'meetings.networking.intro_links must hold each link once')
        .optional(),
      intro_post: z.enum(INTRO_POST).optional(),
      chat_invites: flag('meetings.networking.chat_invites').optional(),
    })
    .optional(),
  cover: z
    .strictObject({
      mode: meetingChoice('cover.mode', COVER_MODES),
      after_minutes: z
        .number({ error: coverAfter })
        .int({ error: coverAfter })
        .min(COVER_AFTER_MINUTES.min, { error: coverAfter })
        .max(COVER_AFTER_MINUTES.max, { error: coverAfter })
        .optional(),
      operator_names: z
        .array(
          z
            .string()
            .min(1, coverName)
            .max(COVER_OPERATOR_NAME_MAX, coverName)
            .regex(SINGLE_LINE, coverName)
            .refine((name) => !name.includes(','), coverName),
        )
        .max(COVER_OPERATOR_NAMES_MAX, coverName)
        .refine(noRepeats, 'meetings.cover.operator_names must hold each name once')
        .optional(),
      operator_spoken_name: z
        .string()
        .min(1, coverSpoken)
        .max(COVER_SPOKEN_NAME_MAX, coverSpoken)
        .regex(SINGLE_LINE, coverSpoken)
        .optional(),
    })
    .optional(),
  companion: z
    .strictObject({
      announcement: companionLine('announcement'),
      not_person_line: companionLine('not_person_line'),
      room_voice: meetingChoice('companion.room_voice', COMPANION_ROOM_VOICE_STORED),
      ask_about: meetingChoice('companion.ask_about', COMPANION_ASK_ABOUT),
      sit_in: meetingChoice('companion.sit_in', COMPANION_SIT_IN),
      private_note: meetingChoice('companion.private_note', COMPANION_PRIVATE_NOTE),
      notes_per_call: companionNumber('notes_per_call', COMPANION_NOTES_PER_CALL),
      note_gap_seconds: companionNumber('note_gap_seconds', COMPANION_NOTE_GAP_SECONDS),
      spend_cents: companionNumber('spend_cents', COMPANION_SPEND_CENTS),
      room_lines_per_call: companionNumber('room_lines_per_call', COMPANION_ROOM_LINES_PER_CALL),
      room_line_gap_minutes: companionNumber('room_line_gap_minutes', COMPANION_ROOM_LINE_GAP_MINUTES),
      room_pause_seconds: companionNumber('room_pause_seconds', COMPANION_ROOM_PAUSE_SECONDS),
      capture_feed: flag('meetings.companion.capture_feed').optional(),
      phone_calls: flag('meetings.companion.phone_calls').optional(),
      role_max_notes: companionNumber('role_max_notes', COMPANION_NOTES_PER_CALL),
      role_gap_seconds: companionNumber('role_gap_seconds', COMPANION_NOTE_GAP_SECONDS),
      role_spend_cents: companionNumber('role_spend_cents', COMPANION_SPEND_CENTS),
    })
    .optional(),
});

/** Booking mode (D41, d4-booking-contract): off, hold (default) or book. */
export const BOOKING_MODES = ['off', 'hold', 'book'] as const;
export type BookingMode = (typeof BOOKING_MODES)[number];

/** What `booking.create` does with a meeting the operator sets up (PANT-2718): hold (default) or book. */
export const BOOKING_CREATE_MODES = ['hold', 'book'] as const;
export type BookingCreateMode = (typeof BOOKING_CREATE_MODES)[number];

export const BOOKING_DAYS_AHEAD_DEFAULT = 14;
export const BOOKING_DAYS_AHEAD_MAX = 90;
export const BOOKING_DAILY_LIMIT_DEFAULT = 10;
export const BOOKING_DAILY_LIMIT_MAX = 50;
export const BOOKING_NOTICE_HOURS_DEFAULT = 4;
export const BOOKING_NOTICE_HOURS_MAX = 168;

const booking = z.strictObject({
  mode: z.enum(BOOKING_MODES, { error: () => 'booking.mode must be off, hold or book' }).optional(),
  event_type: z.string().min(1).max(128).optional(),
  days_ahead: z
    .number({ error: () => `booking.days_ahead must be a whole number from 1 to ${BOOKING_DAYS_AHEAD_MAX}` })
    .int()
    .min(1)
    .max(BOOKING_DAYS_AHEAD_MAX)
    .optional(),
  daily_limit: z
    .number({ error: () => `booking.daily_limit must be a whole number from 1 to ${BOOKING_DAILY_LIMIT_MAX}` })
    .int()
    .min(1)
    .max(BOOKING_DAILY_LIMIT_MAX)
    .optional(),
  notice_hours: z
    .number({ error: () => `booking.notice_hours must be a whole number from 0 to ${BOOKING_NOTICE_HOURS_MAX}` })
    .int()
    .min(0)
    .max(BOOKING_NOTICE_HOURS_MAX)
    .optional(),
  time_zone: z.string().min(1).max(80).optional(),
  hold_in_meetings: flag('booking.hold_in_meetings').optional(),
  meet_link: flag('booking.meet_link').optional(),
  create_mode: z.enum(BOOKING_CREATE_MODES, { error: () => 'booking.create_mode must be hold or book' }).optional(),
  reschedule_mode: z
    .enum(BOOKING_CREATE_MODES, { error: () => 'booking.reschedule_mode must be hold or book' })
    .optional(),
});

const sellers = z.strictObject({
  signs: z
    .array(
      z
        .string()
        .min(1, `sellers.signs entries must be 1 to ${SELLERS_SIGN_MAX} characters on one line`)
        .max(SELLERS_SIGN_MAX, `sellers.signs entries must be 1 to ${SELLERS_SIGN_MAX} characters on one line`)
        .regex(SINGLE_LINE, `sellers.signs entries must be 1 to ${SELLERS_SIGN_MAX} characters on one line`),
    )
    .max(SELLERS_SIGNS_MAX, `sellers.signs holds at most ${SELLERS_SIGNS_MAX} signs`)
    .optional(),
  standing_offer: z
    .string()
    .max(
      SELLERS_STANDING_OFFER_MAX,
      `sellers.standing_offer must be at most ${SELLERS_STANDING_OFFER_MAX} characters on one line`,
    )
    .regex(/^[^\p{Cc}]*$/u, 'sellers.standing_offer must not contain control characters')
    .optional(),
  keep_limit: z
    .number({
      error: () =>
        `sellers.keep_limit must be a whole number from ${SELLERS_KEEP_LIMIT.min} to ${SELLERS_KEEP_LIMIT.max}`,
    })
    .int(`sellers.keep_limit must be a whole number from ${SELLERS_KEEP_LIMIT.min} to ${SELLERS_KEEP_LIMIT.max}`)
    .min(
      SELLERS_KEEP_LIMIT.min,
      `sellers.keep_limit must be a whole number from ${SELLERS_KEEP_LIMIT.min} to ${SELLERS_KEEP_LIMIT.max}`,
    )
    .max(
      SELLERS_KEEP_LIMIT.max,
      `sellers.keep_limit must be a whole number from ${SELLERS_KEEP_LIMIT.min} to ${SELLERS_KEEP_LIMIT.max}`,
    )
    .optional(),
  handling: z
    .enum(SELLER_HANDLINGS, { error: () => `sellers.handling must be one of ${SELLER_HANDLINGS.join(', ')}` })
    .optional(),
});

const speech = z.strictObject({
  /** Start the model on the words heard so far when the caller goes quiet (PANT-3435). Off until it is set. */
  early_answer: flag('speech.early_answer').optional(),
  pronunciations: z
    .record(
      z
        .string()
        .min(1, `speech.pronunciations term must be 1 to ${PRONUNCIATION_TERM_MAX} characters on one line`)
        .max(
          PRONUNCIATION_TERM_MAX,
          `speech.pronunciations term must be 1 to ${PRONUNCIATION_TERM_MAX} characters on one line`,
        )
        .regex(SINGLE_LINE, `speech.pronunciations term must be 1 to ${PRONUNCIATION_TERM_MAX} characters on one line`),
      z
        .string()
        .min(1, `speech.pronunciations spoken form must be 1 to ${PRONUNCIATION_SPOKEN_MAX} characters on one line`)
        .max(
          PRONUNCIATION_SPOKEN_MAX,
          `speech.pronunciations spoken form must be 1 to ${PRONUNCIATION_SPOKEN_MAX} characters on one line`,
        )
        .regex(
          SINGLE_LINE,
          `speech.pronunciations spoken form must be 1 to ${PRONUNCIATION_SPOKEN_MAX} characters on one line`,
        ),
    )
    .refine(
      (map) => Object.keys(map).length <= PRONUNCIATIONS_MAX,
      `speech.pronunciations holds at most ${PRONUNCIATIONS_MAX} entries`,
    )
    .optional(),
});

/**
 * The quiet room sound under the receptionist's voice (D79). Each field is optional (`roomSoundOf`). What an
 * install stored before PANT-4293 is read as what it is now: an old name as the nearest bed, a level that was
 * louder than is allowed today as the loudest one. The document changes with the next setting that is saved.
 */
const roomSoundKind = z.enum([...ROOM_SOUND_KINDS, ...OLD_ROOM_SOUND_NAMES]).transform(roomSoundNameNow);
const roomSound = z.strictObject({
  choice: z
    .enum([...ROOM_SOUND_CHOICES, ...OLD_ROOM_SOUND_NAMES])
    .transform(roomSoundNameNow)
    .optional(),
  /** The kinds `random` picks from, one per call. */
  kinds: z
    .array(roomSoundKind)
    .min(1, 'room_sound.kinds must name at least one kind')
    .max(ROOM_SOUND_KINDS.length + OLD_ROOM_SOUND_NAMES.length)
    .transform((kinds) => ROOM_SOUND_KINDS.filter((kind) => kinds.includes(kind)))
    .optional(),
  level_dbfs: z
    .number()
    .int()
    .min(ROOM_SOUND_LEVEL.min, `room_sound.level_dbfs must be ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max}`)
    .max(ROOM_SOUND_LEVEL.oldMax, `room_sound.level_dbfs must be ${ROOM_SOUND_LEVEL.min} to ${ROOM_SOUND_LEVEL.max}`)
    .transform((level) => Math.min(level, ROOM_SOUND_LEVEL.max))
    .optional(),
  /** The one sound `own` plays; not stored for any of them, which is also what it meant before there was a name. */
  own: z
    .string()
    .regex(/^[a-z0-9_-]{1,48}\.wav$/, 'room_sound.own must be the name of a sound')
    .optional(),
});

export const settingsDocument = z.strictObject({
  settings_version: z.literal(SETTINGS_VERSION),
  type: z.enum(TYPE_IDS),
  level: z.enum(LEVELS),
  response_rules: responseRules,
  recording,
  safety,
  /** Optional: a document without it keeps everything (`retentionOf`). */
  retention: retention.optional(),
  adapters: z.record(capabilityId, adapterChoice.nullable()),
  // Optional, so a document stored before them parses unchanged; the version is not bumped.
  channels: channels.optional(),
  text: text.optional(),
  notices: notices.optional(),
  contacts_sink: contactsSink.optional(),
  identity: identity.optional(),
  push: push.optional(),
  handover: handover.optional(),
  knowledge: z
    .strictObject({
      levels: grants.optional(),
      elevation: z
        .strictObject({
          passphrase: flag('knowledge.elevation.passphrase').default(false),
          internal_call: flag('knowledge.elevation.internal_call').default(false),
        })
        .optional(),
    })
    .optional(),
  memory: memory.optional(),
  /** The background brain (PANT-2904). Absent or without a model: off. `brain.model` is a protected key (D41). */
  brain: brain.optional(),
  /** What scores finished calls (PANT-3286). Absent: calls are not scored. `judge.model` is a protected key (D41). */
  judge: judge.optional(),
  meetings: meetings.optional(),
  booking: booking.optional(),
  replies: replies.optional(),
  human_review: humanReview.optional(),
  sellers: sellers.optional(),
  /** The operator's own rules for calls (PANT-3530); absent means every default (`houseRulesOf`). */
  house_rules: houseRulesBlock.optional(),
  speech: speech.optional(),
  room_sound: roomSound.optional(),
  /**
   * How much the receptionist chats (PANT-2720): `brief`, `normal` or `chatty`. Absent: the character's, else
   * `normal`. A protected key, since it changes the fixed rules text (D41).
   */
  chattiness: z.enum(CHATTINESS, { error: () => 'chattiness must be brief, normal or chatty' }).optional(),
  /**
   * How it answers "what can you do" (PANT-3003): offers, fillers, internal example tasks, department and
   * purpose. Operator text below the fixed rules; protected keys (D41), since they change what callers hear.
   */
  persona: personaBlock.optional(),
  /** The operator's lines a context-first ask is built from (PANT-2946, S13.8, G29). Protected (D41). */
  context_asks: contextAsksBlock.optional(),
  /** The improvement loop (PANT-3316, D106). `improve.auto.*` are protected keys (D41). */
  improve: improveBlock.optional(),
  /**
   * The research brief in calls it hosts (PANT-3342): when the public part reaches the conversation, how much,
   * and whether it may steer. Absent: `when_hosting`, `basic`, no steering. `research.*` are protected keys (D41).
   */
  research: researchBlock.optional(),
  /** The operator's call screen (s24-points): its spend per call. Absent: 40. `screen.spend_cents` is protected (D41). */
  screen: screenBlock.optional(),
});

export type SettingsDocument = z.infer<typeof settingsDocument>;
export interface ScriptedChoices {
  meetings?: SettingsDocument['meetings'];
  booking?: z.infer<typeof booking>;
  level?: SettingsDocument['level'];
  may_respond?: boolean;
}

export type AdapterChoice = z.infer<typeof adapterChoice>;
export type ChannelEntry = z.infer<typeof channelEntry>;

export interface ElevationSettings {
  passphrase: boolean;
  internal_call: boolean;
}

/** Per-receptionist in-call knowledge elevation settings (D56: both off by default). */
export function elevationOf(document: Pick<SettingsDocument, 'knowledge'>): ElevationSettings {
  return {
    passphrase: document.knowledge?.elevation?.passphrase ?? false,
    internal_call: document.knowledge?.elevation?.internal_call ?? false,
  };
}

/** Effective `replies.hold` for a connected channel: its own flag, then receptionist default, then channel default. */
export function effectiveRepliesHold(
  entry: Pick<ChannelEntry, 'id' | 'replies_hold'>,
  document?: Pick<SettingsDocument, 'replies'>,
): boolean {
  if (entry.replies_hold !== undefined) return entry.replies_hold;
  if (document?.replies?.hold !== undefined) return document.replies.hold;
  return defaultRepliesHold(entry.id);
}

/** How many days a held reply waits before it is dropped and the conversation is marked for the operator. */
export function repliesExpireDaysOf(document: Pick<SettingsDocument, 'replies'>): number {
  return document.replies?.expire_days ?? REPLIES_EXPIRE_DAYS.default;
}
/** Whether a push of `kind` goes for this receptionist (s12-push). On until it is switched off. */
export function pushKindOn(document: Pick<SettingsDocument, 'push'>, kind: PushKind): boolean {
  return document.push?.[kind] ?? true;
}
/**
 * Where a caller is put through. The phone unless it was chosen otherwise; `push.handover` only says whether
 * a browser may be asked at all.
 */
export function handoverRingOf(document: object): HandoverRing {
  const { handover } = document as Partial<Pick<SettingsDocument, 'handover'>>;
  return handover?.ring ?? 'phone';
}
/** Who is put through, how long a phone rings and what follows when nobody answers (PANT-3738), defaults filled in. */
export function putThroughOf(document: object): {
  through: ThroughChoice;
  ring_seconds: number;
  unanswered: UnansweredChoice;
} {
  const { handover } = document as Partial<Pick<SettingsDocument, 'handover'>>;
  return {
    through: handover?.through ?? 'fit',
    ring_seconds: handover?.ring_seconds ?? RING_SECONDS.default,
    unanswered: handover?.unanswered ?? 'message',
  };
}
/** How long a handover waits for a paired device before the phone rings or a message is taken, in seconds. */
export function handoverWaitSecondsOf(document: object): number {
  const { handover } = document as Partial<Pick<SettingsDocument, 'handover'>>;
  return handover?.wait_seconds ?? HANDOVER_WAIT_SECONDS.default;
}
/** Whether the receptionist may speak of an earlier conversation before the caller does. Off until it is set. */
/** The receptionist's own `chattiness`, or undefined when it sets none (the character's or `normal` applies). */
export function chattinessSettingOf(document: object): Chattiness | undefined {
  const value = (document as { chattiness?: unknown }).chattiness;
  return (CHATTINESS as readonly unknown[]).includes(value) ? (value as Chattiness) : undefined;
}

export function mentionFirstOf(document: object): boolean {
  return (document as { memory?: { mention_first?: unknown } }).memory?.mention_first === true;
}

/** The numbers of the search through earlier conversations; the default for each one that is not set. */
export function recallOf(document: object): RecallSettings {
  const stored = (document as { memory?: Partial<RecallSettings> }).memory;
  return {
    recall_max_chars: stored?.recall_max_chars ?? RECALL_LIMITS.recall_max_chars.default,
    last_call_max_chars: stored?.last_call_max_chars ?? RECALL_LIMITS.last_call_max_chars.default,
    recall_wait_ms: stored?.recall_wait_ms ?? RECALL_LIMITS.recall_wait_ms.default,
  };
}

export type TextLimits = { [K in TextLimitKey]: number };

/** The text limits of a document, each stored value or its default. */
export function textLimitsOf(document: SettingsDocument): TextLimits {
  const stored = document.text ?? {};
  return {
    idle_minutes: stored.idle_minutes ?? TEXT_LIMITS.idle_minutes.default,
    messages_per_minute: stored.messages_per_minute ?? TEXT_LIMITS.messages_per_minute.default,
    sessions_per_contact_day: stored.sessions_per_contact_day ?? TEXT_LIMITS.sessions_per_contact_day.default,
    sessions_per_day: stored.sessions_per_day ?? TEXT_LIMITS.sessions_per_day.default,
  };
}

/** The meeting settings of a receptionist with every default filled in. */
/** What setup was told about which events are invitations. Without an address the one in use, if any, stands. */
export interface InvitationsChoice {
  hearing?: (typeof MEETING_STT)[number];
  /** Whether it joins meetings at all (PANT-3161): no turns auto_join off, yes turns an 'off' back on. */
  join?: boolean;
  /** Left out with a no to joining: which events are invitations was not asked. */
  select?: MeetingSettings['select'];
  invite_address?: string;
  opening_line?: string;
  record_audio?: boolean;
}

export interface MeetingSettings {
  auto_join: (typeof AUTO_JOIN)[number];
  /** Lower case; empty until the operator adds one. */
  trusted_organisers: readonly string[];
  select: (typeof MEETING_SELECT)[number];
  /** Lower case. Not set until the calendar's wizard step asked for it. */
  invite_address?: string;
  /** Lower case: the operator's own, so that nobody phones them about a meeting they are invited to. */
  operator_address?: string;
  joiners: readonly AdapterChoice[];
  /** Ids of the operator's own calendars whose meetings are offered to them (PANT-3758); none are read otherwise. */
  your_calendars: readonly string[];
  /**
   * Ids of the operator's own calendars whose meetings it takes notes in by itself (PANT-4248): only those they
   * organised or accepted. Empty: "Take notes in my meetings" is off.
   */
  notes_calendars: readonly string[];
  order: readonly JoinKind[];
  /** The services whose order the operator chose; one that is not in here goes by `order` (PANT-4311). */
  orders: Readonly<Partial<Record<MeetingService, readonly WayKind[]>>>;
  /**
   * The services whose meetings "Take notes in my meetings" is for, each approved by itself. Undefined where nobody
   * chose: Google Meet, and what `dial_in.notes` allows by phone.
   */
  notes_services?: readonly MeetingService[];
  record_audio: boolean;
  /** Whether anybody has answered that question; until then no sound is kept (PANT-4250). */
  record_audio_chosen: boolean;
  hearing: (typeof MEETING_STT)[number];
  listen: (typeof MEETING_LISTEN)[number];
  /**
   * `auto` (the default) decides between `host` and `meeting` for each meeting; `screen` screens it as a call; `notes`
   * only takes notes and answers only its name (s29-just-take-notes).
   */
  tools?: string;
  stance: (typeof MEETING_STANCE)[number];
  dial_in: {
    /** Whether it may call a meeting's phone number (PANT-4256). Not chosen: joiners.ts says it per phone company. */
    allowed?: boolean;
    /** "Take notes in my meetings" also takes meetings that have only a number. */
    notes: boolean;
    /** Empty means the country of the receptionist's own number and no other, never any country. */
    allowed_countries: readonly string[];
    settle_seconds: number;
  };
  sync_minutes: number;
  join_before_seconds: number;
  late_join_minutes: number;
  admit_wait_seconds: number;
  operator_wait_seconds: number;
  max_minutes: number;
  max_joins_per_day: number;
  max_concurrent_meetings: number;
  /** Days a past meeting is kept; null, the default, keeps it. */
  keep_days: number | null;
  /** Seconds of hearing nothing while people are there before it says so; 0 never says it. */
  deaf_notice_seconds: number;
  /** Seconds the one rejoin after a dropped connection may take; 0 never rejoins (PANT-2764). */
  rejoin_seconds: number;
  /** Hosting, minutes it waits for the first person; null waits until the booked end (PANT-4933). */
  guest_wait_minutes: number | null;
  /** Hosting, minutes without a person before the operator is told once; 0 never (PANT-4933). */
  guest_alert_minutes: number;
  /** Operator's own first words in a meeting, up to 300 characters; undefined uses the default fixed line. */
  opening_line?: string;
  /** Name the receptionist joins meetings under; undefined uses `<receptionist name> (AI assistant)`. */
  display_name?: string;
  /** Whether an MCP client with write access may run `meetings.approve` and `meetings.join`. */
  ai_clients_may_join: boolean;
  /** Whether the opening names the title of this meeting's invitation, when it reads as a plain title (PANT-3003). */
  say_title: boolean;
  /** What happens to a meeting the receptionist is not ready for (PANT-3284): joined all the same, or held. */
  when_not_ready: (typeof WHEN_NOT_READY)[number];
  /** The operator's waiver: fewer public entries than the readiness check asks for are enough. */
  few_entries_ok: boolean;
  /** Only listening (`stance` `notes`): whether it answers when it is spoken to by name (PANT-4301). */
  answer_to_name: boolean;
  /** How it is in a meeting the operator is in, or expected in (PANT-4525). */
  with_operator: MeetingWithOperator;
  greet_arrivals: boolean;
  wait_for_people: boolean;
  /** Whether the live view may show the meeting room, drawn only from tiles it may show (PANT-3375). */
  room_picture: (typeof ROOM_PICTURE)[number];
  /** Networking mode's intro (PANT-2766): the operator's own text, never anything from a meeting. */
  networking: {
    intro_text?: string;
    intro_links: readonly string[];
    intro_post: (typeof INTRO_POST)[number];
    /** Whether a chat line can invite the intro too; captions always can. Off: chat text never triggers a post. */
    chat_invites: boolean;
  };
  /** Cover for me (s19): the role's own mode and N; a meeting may override them (`meeting_cover`). */
  cover: {
    mode: CoverMode;
    after_minutes: number;
    operator_names: readonly string[];
    /** The name it says aloud for the operator; undefined uses the first operator name. */
    operator_spoken_name?: string;
  };
  /** The internal assistant sitting in (s18-sit-in): undefined lines use the built-in ones. */
  companion: {
    announcement?: string;
    not_person_line?: string;
    room_voice: (typeof COMPANION_ROOM_VOICE)[number];
    ask_about: (typeof COMPANION_ASK_ABOUT)[number];
    sit_in: (typeof COMPANION_SIT_IN)[number];
    private_note: (typeof COMPANION_PRIVATE_NOTE)[number];
    /** The inside step's limits (s18-notice). */
    notes_per_call: number;
    note_gap_seconds: number;
    spend_cents: number;
    /** The room voice's limits (s18-speak-up). */
    room_lines_per_call: number;
    room_line_gap_minutes: number;
    room_pause_seconds: number;
    /** Local capture feeds the inside step too (opt-in; capture keeps its own confirmation and notice, D97). */
    capture_feed: boolean;
    /**
     * The inside assistant also sits in on phone calls Cardea put through to the operator (s18-phone-sit-in, opt-in),
     * on carriers whose listening proof passed only; the caller hears a notice first.
     */
    phone_calls: boolean;
    /**
     * The internal role's own inside step limits (PANT-3493): read only on the internal role, where each one set
     * overrides the meeting receptionist's value; undefined when not set.
     */
    role_max_notes?: number;
    role_gap_seconds?: number;
    role_spend_cents?: number;
  };
}

/** An intro link: https, a host, no credentials, one line. */
export function isIntroLink(value: string): boolean {
  if (value.length > INTRO_LINK_MAX || !SINGLE_LINE.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.includes('.') && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** The meeting settings of a document, each stored value or its default. */
export function meetingsOf(document: Pick<SettingsDocument, 'meetings'>): MeetingSettings {
  const stored = document.meetings ?? {};
  const number = (key: Exclude<MeetingNumberKey, 'dial_in.settle_seconds' | 'keep_days' | 'guest_wait_minutes'>) =>
    stored[key] ?? MEETING_NUMBERS[key].default;
  return {
    auto_join: stored.auto_join ?? 'anyone',
    trusted_organisers: stored.trusted_organisers ?? [],
    select: stored.select ?? 'attendee',
    ...(stored.invite_address === undefined ? {} : { invite_address: stored.invite_address }),
    ...(stored.operator_address === undefined ? {} : { operator_address: stored.operator_address }),
    joiners: stored.joiners ?? [],
    your_calendars: stored.your_calendars ?? [],
    notes_calendars: stored.notes_calendars ?? [],
    order: stored.order ?? JOIN_KINDS,
    orders: Object.fromEntries(Object.entries(stored.orders ?? {}).filter(([, order]) => order !== undefined)),
    ...(stored.notes_services === undefined ? {} : { notes_services: stored.notes_services }),
    record_audio: stored.record_audio ?? false,
    record_audio_chosen: stored.record_audio !== undefined,
    hearing: stored.hearing ?? 'captions',
    listen: stored.listen ?? 'conversation',
    ...(stored.tools ? { tools: stored.tools } : {}),
    stance: stored.stance ?? 'auto',
    dial_in: {
      ...(stored.dial_in?.allowed === undefined ? {} : { allowed: stored.dial_in.allowed }),
      notes: stored.dial_in?.notes ?? false,
      allowed_countries: stored.dial_in?.allowed_countries ?? [],
      settle_seconds: stored.dial_in?.settle_seconds ?? MEETING_NUMBERS['dial_in.settle_seconds'].default,
    },
    sync_minutes: number('sync_minutes'),
    join_before_seconds: number('join_before_seconds'),
    late_join_minutes: number('late_join_minutes'),
    admit_wait_seconds: number('admit_wait_seconds'),
    operator_wait_seconds: number('operator_wait_seconds'),
    max_minutes: number('max_minutes'),
    max_joins_per_day: number('max_joins_per_day'),
    max_concurrent_meetings: number('max_concurrent_meetings'),
    keep_days: stored.keep_days ?? null,
    deaf_notice_seconds: number('deaf_notice_seconds'),
    rejoin_seconds: number('rejoin_seconds'),
    guest_wait_minutes: stored.guest_wait_minutes ?? null,
    guest_alert_minutes: number('guest_alert_minutes'),
    ...(stored.opening_line === undefined ? {} : { opening_line: stored.opening_line }),
    ...(stored.display_name === undefined ? {} : { display_name: stored.display_name }),
    ai_clients_may_join: stored.ai_clients_may_join ?? true,
    say_title: stored.say_title ?? true,
    when_not_ready: stored.when_not_ready ?? 'join',
    few_entries_ok: stored.few_entries_ok ?? false,
    answer_to_name: stored.answer_to_name ?? true,
    with_operator: stored.with_operator ?? WITH_OPERATOR_DEFAULT,
    greet_arrivals: stored.greet_arrivals ?? true,
    wait_for_people: stored.wait_for_people ?? true,
    room_picture: stored.room_picture ?? 'off',
    networking: {
      ...(stored.networking?.intro_text === undefined ? {} : { intro_text: stored.networking.intro_text }),
      intro_links: stored.networking?.intro_links ?? [],
      intro_post: stored.networking?.intro_post ?? 'ask',
      chat_invites: stored.networking?.chat_invites ?? false,
    },
    cover: {
      mode: stored.cover?.mode ?? 'notes',
      after_minutes: stored.cover?.after_minutes ?? COVER_AFTER_MINUTES.default,
      operator_names: stored.cover?.operator_names ?? [],
      ...(stored.cover?.operator_spoken_name === undefined
        ? {}
        : { operator_spoken_name: stored.cover.operator_spoken_name }),
    },
    companion: {
      ...(stored.companion?.announcement === undefined ? {} : { announcement: stored.companion.announcement }),
      ...(stored.companion?.not_person_line === undefined ? {} : { not_person_line: stored.companion.not_person_line }),
      room_voice: roomVoiceOf(stored.companion?.room_voice),
      ask_about: stored.companion?.ask_about ?? 'own_line',
      sit_in: stored.companion?.sit_in ?? 'switched_on',
      private_note: stored.companion?.private_note ?? 'full_note',
      notes_per_call: stored.companion?.notes_per_call ?? COMPANION_NOTES_PER_CALL.default,
      note_gap_seconds: stored.companion?.note_gap_seconds ?? COMPANION_NOTE_GAP_SECONDS.default,
      spend_cents: stored.companion?.spend_cents ?? COMPANION_SPEND_CENTS.default,
      room_lines_per_call: stored.companion?.room_lines_per_call ?? COMPANION_ROOM_LINES_PER_CALL.default,
      room_line_gap_minutes: stored.companion?.room_line_gap_minutes ?? COMPANION_ROOM_LINE_GAP_MINUTES.default,
      room_pause_seconds: stored.companion?.room_pause_seconds ?? COMPANION_ROOM_PAUSE_SECONDS.default,
      capture_feed: stored.companion?.capture_feed ?? false,
      phone_calls: stored.companion?.phone_calls ?? false,
      ...(stored.companion?.role_max_notes === undefined ? {} : { role_max_notes: stored.companion.role_max_notes }),
      ...(stored.companion?.role_gap_seconds === undefined
        ? {}
        : { role_gap_seconds: stored.companion.role_gap_seconds }),
      ...(stored.companion?.role_spend_cents === undefined
        ? {}
        : { role_spend_cents: stored.companion.role_spend_cents }),
    },
  };
}

/** The room voice as stored: a value from before it existed is `off`, as is none. */
const roomVoiceOf = (stored: (typeof COMPANION_ROOM_VOICE_STORED)[number] | undefined) =>
  stored === 'ask' || stored === 'auto' ? stored : 'off';

/** The name it says aloud for the operator: the one set, else the first operator name, else none. */
export const coverSpokenName = (cover: MeetingSettings['cover']): string | undefined =>
  cover.operator_spoken_name ?? cover.operator_names[0];

/** The retention periods of a document; every one is null, keep, unless the operator set it. */
export function retentionOf(document: Pick<SettingsDocument, 'retention'>): RetentionSettings {
  const { transcripts_days = null, contacts_days = null, recordings_days = null } = document.retention ?? {};
  return { transcripts_days, contacts_days, recordings_days };
}

/** The booking settings of a receptionist with every default filled in. */
export interface BookingSettings {
  mode: BookingMode;
  event_type?: string;
  days_ahead: number;
  daily_limit: number;
  notice_hours: number;
  time_zone: string;
  hold_in_meetings: boolean;
  /** Add a video meeting link (Google Meet) unless a request says otherwise. */
  meet_link: boolean;
  /** `booking.create`: hold the meeting for approval, or book it straight away. */
  create_mode: BookingCreateMode;
  reschedule_mode: BookingCreateMode;
}

/** The booking settings of a document, each stored value or its default (`mode: 'hold'`). */
export function bookingOf(document: { booking?: z.infer<typeof booking> }): BookingSettings {
  const stored = document.booking ?? {};
  return {
    mode: stored.mode ?? 'hold',
    ...(stored.event_type === undefined ? {} : { event_type: stored.event_type }),
    days_ahead: stored.days_ahead ?? BOOKING_DAYS_AHEAD_DEFAULT,
    daily_limit: stored.daily_limit ?? BOOKING_DAILY_LIMIT_DEFAULT,
    notice_hours: stored.notice_hours ?? BOOKING_NOTICE_HOURS_DEFAULT,
    time_zone: stored.time_zone ?? machineTimeZone(),
    hold_in_meetings: stored.hold_in_meetings ?? true,
    meet_link: stored.meet_link ?? true,
    create_mode: stored.create_mode ?? 'hold',
    reschedule_mode: stored.reschedule_mode ?? 'hold',
  };
}

/** The seller-handling settings of a receptionist with every default filled in (D62, s6-pitch-or-chance). */
export interface SellersSettings {
  signs: readonly string[];
  standing_offer?: string;
  keep_limit: number;
  /** Hear them out and ask for one page by default (PANT-3540). */
  handling: SellerHandling;
}

/** The seller-handling settings of a document, each stored value or its default. */
export function sellersOf(document: { sellers?: z.infer<typeof sellers> }): SellersSettings {
  const stored = document.sellers ?? {};
  const offer = stored.standing_offer?.trim();
  return {
    signs: stored.signs ?? SELLERS_DEFAULT_SIGNS,
    ...(offer ? { standing_offer: offer } : {}),
    keep_limit: stored.keep_limit ?? SELLERS_KEEP_LIMIT.default,
    handling: stored.handling ?? SELLER_HANDLING_DEFAULT,
  };
}

/** The operator-configured pronunciation hints of a document, or an empty map when none are set. */
/** `speech.early_answer`: whether a voice turn starts the model before the caller's pause is over. Off by default. */
export function earlyAnswerOf(document: object): boolean {
  return (document as { speech?: { early_answer?: unknown } }).speech?.early_answer === true;
}

export function pronunciationsOf(document: { speech?: z.infer<typeof speech> }): PronunciationMap {
  return document.speech?.pronunciations ?? {};
}

/** The room sound of a document with the defaults filled in: none, every kind ticked, the low level. */
export function roomSoundOf(document: { room_sound?: z.infer<typeof roomSound> }): RoomSoundSettings {
  const stored = document.room_sound ?? {};
  return {
    choice: stored.choice ?? ROOM_SOUND_DEFAULTS.choice,
    kinds: [...(stored.kinds ?? ROOM_SOUND_DEFAULTS.kinds)],
    level_dbfs: stored.level_dbfs ?? ROOM_SOUND_DEFAULTS.level_dbfs,
    ...(stored.own === undefined ? {} : { own: stored.own }),
  };
}

/** The problems of a rejected document: the key each one is at and the rule, never a value. */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const at = issue.path.join('.');
      if (issue.code === 'unrecognized_keys') {
        return `${at === '' ? 'settings' : at}: unknown key ${issue.keys.map((key) => JSON.stringify(key)).join(', ')}`;
      }
      // A rule written above already names its key; any other message gets the path in front.
      return at === '' || issue.message.startsWith(at) ? issue.message : `${at}: ${issue.message}`;
    })
    .join('; ');
}

/** Parses a settings document; throws a SettingsError naming each key that is wrong. */
export function parseSettingsDocument(value: unknown): SettingsDocument {
  const result = settingsDocument.safeParse(value);
  if (!result.success) throw new SettingsError(`the settings are not valid: ${describeIssues(result.error)}`);
  return result.data;
}
