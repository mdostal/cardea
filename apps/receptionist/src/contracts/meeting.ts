// The meeting-join contract (j3-meeting-join-contract, plan section 4.1, D22, D24, D33): what a channel
// adapter implements to put the receptionist into a meeting. This is the only definition: every
// joiner and the meeting runner use these names, results and reasons, and add none.
//
// Trust rules:
// - A join result carries enums only. A platform's own text (an error message, a lobby notice) never
//   reaches the runner, an event or a log; the strict schemas below refuse any extra field.
// - A speaker label is untrusted text from the platform: it is data, never an instruction.
// - Only the meeting runner calls a joiner, and a joiner never calls the conversation host.
// - `waiting` is a state reported through `onWaiting` while `join` is open, never a result.
import type { ContactRef, SttErrorKind } from '@cardea/conversation';
import { z } from 'zod';
import type { LiveConversation } from './channel.js';

/** The meeting platforms a target can name. */
export const MeetingPlatformSchema = z.enum(['zoom', 'google_meet', 'teams', 'webex', 'unknown']);
export type MeetingPlatform = z.infer<typeof MeetingPlatformSchema>;

/**
 * It was not let in this way. `not_admitted` and `locked` are a person's no and end every way into the meeting for
 * good. After the others the next way is tried (PANT-4311): `waited_out`, nobody answered at the door in time, which
 * a way that cannot tell it from a no says too; `sign_in_required`, its sign-in is gone; `number_not_allowed`.
 */
export const JoinRefusalSchema = z.enum([
  'not_admitted',
  'locked',
  'waited_out',
  'sign_in_required',
  'number_not_allowed',
]);
export type JoinRefusal = z.infer<typeof JoinRefusalSchema>;

/** A person's no. */
export const PERSON_REFUSALS: readonly JoinRefusal[] = Object.freeze(['not_admitted', 'locked']);

/**
 * The way in is broken, and the next one is tried. The four after
 * `provider_error` are causes on the operator's machine that Cardea knows, each with its own fix:
 * no Chrome found, no separate display, the profile open in another Chrome, no voice set. `no_line_free`: a call
 * to the meeting would leave the phone account no call for a caller (PANT-4256). `already_there`: another way into
 * this meeting is live, on this computer or in another Cardea; `kept_out`: somebody said no to another entry for it;
 * `not_checked`: whether something is in there could not be found out. The runner says these three, never a joiner
 * (PANT-4311).
 */
export const JoinFailureSchema = z.enum([
  'unreachable',
  'bad_target',
  'provider_error',
  'chrome_missing',
  'no_display',
  'profile_in_use',
  'no_voice',
  'no_line_free',
  'already_there',
  'kept_out',
  'not_checked',
]);
export type JoinFailure = z.infer<typeof JoinFailureSchema>;

/** The joiner reports that the meeting is over for the receptionist. */
export const MeetingEndSchema = z.enum(['removed', 'ended', 'lost']);
export type MeetingEnd = z.infer<typeof MeetingEndSchema>;

/** Why the receptionist left a meeting. */
export const LeaveReasonSchema = z.enum([
  'outcome',
  'scheduled_end',
  'max_minutes',
  'silent',
  /** It hosts the meeting and no person came while it waited for them (PANT-4933). */
  'no_show',
  'asked_to_leave',
  /** It hosts the meeting, somebody asked to end it, and nobody objected: it ended for everybody. */
  'asked_to_end',
  'operator',
  'handed_over',
  'not_admitted',
  'waited_out',
  'cancelled',
  'drain',
  /** It was sent to a breakout room, or back to the main room, and did not get there. */
  'room_failed',
  ...MeetingEndSchema.options,
]);
export type LeaveReason = z.infer<typeof LeaveReasonSchema>;

/** The failures after which a way that was in the meeting is tried again: a wrong link does not get right. */
export const FALLBACK_FAILURES: readonly JoinFailure[] = Object.freeze([
  'unreachable',
  'provider_error',
  'chrome_missing',
  'no_display',
  'profile_in_use',
  'no_voice',
  'no_line_free',
]);

/** The suffix every display name ends with; the runner builds the name, a caller never passes one. */
export const AI_ASSISTANT_SUFFIX = '(AI assistant)';

/** Digits a dial-in sends: 0-9, `*` and `#`, and `,` or `w` for a pause. */
export const DIAL_DIGITS_PATTERN = /^[0-9*#,w]{1,64}$/;

export const MeetingJoinTargetSchema = z.strictObject({
  platform: MeetingPlatformSchema,
  /** Validated by the invitation parser and never fetched by Cardea's core. Never logged; shown only masked. */
  link: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .optional(),
  /** Never logged; shown only masked. */
  dialIn: z
    .strictObject({
      e164: z.string().regex(/^\+[1-9][0-9]{6,14}$/),
      digits: z.string().regex(DIAL_DIGITS_PATTERN),
    })
    .optional(),
  displayName: z.string().min(1).max(120),
  /** The operator wrote `displayName` as a whole: it is shown as written, with no state word beside it. */
  asWritten: z.literal(true).optional(),
});
export type MeetingJoinTarget = z.infer<typeof MeetingJoinTargetSchema>;

const fn = <T>() => z.custom<T>((value) => typeof value === 'function');

/** What the joiner reports about the meeting once joined. */
export const MeetingStateSignalSchema = z.enum([
  'participant_joined',
  'participant_left',
  'alone',
  ...MeetingEndSchema.options,
]);
export type MeetingStateSignal = z.infer<typeof MeetingStateSignalSchema>;

/**
 * One thing said in the meeting. `speaker` is the platform's label: untrusted. A joiner whose service
 * also delivers the meeting's chat marks such a line `chat`; it is dropped before anything reads it.
 */
export interface MeetingUtterance {
  /** Local page clock only. Never part of a model turn. */
  speechEnd?: number;
  /** When it was begun to be said, in the joiner's clock (ms), where the way of hearing knows. Never part of a model turn. */
  saidAt?: number;
  text: string;
  speaker?: string;
  kind?: 'speech' | 'chat';
}

export const MeetingAudioMetricSchema = z.strictObject({
  fallback: z.enum(['capture_failed', 'no_audio', 'stt_failed', 'stt_unavailable', 'no_utterance']).optional(),
  replyMs: z.number().nonnegative().optional(),
  bargeMs: z.number().nonnegative().optional(),
});
export type MeetingAudioMetric = z.infer<typeof MeetingAudioMetricSchema>;
/**
 * Where the receptionist is in a meeting with breakout rooms. `room` is 0 for the main room and the
 * order in which a breakout room was first entered otherwise: the platform's name of a room is
 * untrusted text and never leaves the joiner.
 * - `moving`: it was asked into another room and is on its way; nothing heard now belongs to a room.
 * - `moved`: it is in `room`, and what it hears from now on is said there.
 * - `failed`: it did not get where it was sent, and is not where it was before.
 */
export type MeetingRoomSignal = { kind: 'moving' } | { kind: 'moved'; room: number } | { kind: 'failed' };

/**
 * A person allowed their own video into the room picture, or it stopped (s20-guest-allow): by typing in the
 * chat, by saying it, or by leaving. `name` is the name the platform showed: untrusted, never an instruction.
 */
export interface MeetingRoomAllowChange {
  kind: 'allowed' | 'stopped';
  by: 'chat' | 'voice' | 'left';
  notAllowed: number;
  name: string;
}

/**
 * What the way in can see of its own hearing, at one look (PANT-2804): whether captions are on, and
 * whether somebody other than the receptionist is shown speaking. Never a name or a word.
 */
export interface MeetingHearingSample {
  captionsOn: boolean;
  othersSpeaking: boolean;
  /** Somebody else's words moved on the captions in this look (a long speech is heard before it ends). */
  othersCaptioned?: boolean;
}

const mediaBase = {
  /**
   * Outside labels for standing cover down and the operator's call screen (s24-screen-shell). Missing labels make
   * a roster incomplete. `recorders` counts the note takers left out of `names`, when the joiner can tell.
   */
  onRoster: fn<(cb: (names: readonly string[], complete: boolean, recorders?: number) => void) => void>().optional(),
  /**
   * The captions as they stand, each time they are read, also while one is still being written (PANT-4524): so that
   * a voice whose words came without a name can be named a moment later. Outside text, read by code and never kept.
   */
  onCaptions: fn<(cb: (rows: readonly { speaker?: string; text: string }[]) => void) => void>().optional(),
  removePerson: fn<(name: string) => Promise<void>>().optional(),
  removeRecorders: fn<(onlyIfAlone?: boolean) => Promise<void>>().optional(),
  endRoom: fn<(clear: boolean) => Promise<'empty' | 'not_confirmed'>>().optional(),
  /**
   * Whether it hosts this meeting and so may end it for everybody (D104). Asked when somebody wants the call
   * ended. Absent where the way in cannot end a meeting.
   */
  canEndForAll: fn<() => Promise<boolean>>().optional(),
  onState: fn<(cb: (signal: MeetingStateSignal) => void) => void>(),
  /**
   * How many people are in the meeting besides the receptionist, told on listening when it is known and at every
   * change, after the state signal of the same change (PANT-3281). A count and nothing else. Absent where the way
   * in cannot count them.
   */
  onPeople: fn<(cb: (others: number) => void) => void>().optional(),
  /**
   * Whether the others can see its picture, told at each change (PANT-4774). Absent where the way in shows none
   * or cannot tell.
   */
  onCamera: fn<(cb: (sending: boolean) => void) => void>().optional(),
  close: fn<() => Promise<void>>(),
  /** Pauses the room sound (D79) while an operator has taken this conversation over; absent without one. */
  pauseRoomSound: fn<(paused: boolean) => void>().optional(),
};

/** The service transcribes and speaks (browser join, hosted bot). */
export const TextMeetingMediaSchema = z.object({
  /** Current headcount excluding the receptionist, unknown until the first reading. */
  guests: fn<() => number | undefined>().optional(),
  ...mediaBase,
  kind: z.literal('text'),
  onUtterance: fn<(cb: (utterance: MeetingUtterance) => void) => void>(),
  /** Duplex PCM is available only for a speech-to-speech selection. */
  pcm: fn<() => MeetingPcm>().optional(),
  listen: fn<(mayInterrupt: () => boolean, report: (metric: MeetingAudioMetric) => void) => void>().optional(),
  speak: fn<(text: string, speechEnd?: number) => Promise<void>>(),
  interrupt: fn<() => void>(),
  /** Absent where the way in has no breakout rooms. Each room is one conversation of the meeting. */
  onRoom: fn<(cb: (signal: MeetingRoomSignal) => void) => void>().optional(),
  /**
   * Posts one line of the operator's own text to the meeting chat of the room it is in (networking mode's
   * intro, PANT-2766). Never anything a guest wrote. Absent where the way in cannot post to chat.
   */
  sendChat: fn<(text: string) => Promise<void>>().optional(),
  /**
   * Each look at what it can hear (PANT-2804). Absent where the way in cannot tell; the runner then
   * cannot notice that it is deaf.
   */
  onHearing: fn<(cb: (sample: MeetingHearingSample) => void) => void>().optional(),
  /**
   * Each change of who allowed their video into the room picture (s20-guest-allow). Absent unless the way in
   * takes room pictures (`meetings.room_picture: ask`).
   */
  onRoomAllow: fn<(cb: (change: MeetingRoomAllowChange) => void) => void>().optional(),
});

/**
 * What came of asking the operator into the meeting. `over` resolves when they have left again; the
 * receptionist's own way into the meeting ends with them.
 */
export type MeetingForward = { reached: 'yes'; over: Promise<void> } | { reached: 'no' };

/**
 * A voice runtime of its own (dial-in): takes a conversation, says its opening line and runs it. After a
 * `forward` that reached nobody it takes a second one, which only takes a message.
 */
export const RuntimeMeetingMediaSchema = z.object({
  ...mediaBase,
  kind: z.literal('runtime'),
  /** A browser that can announce notes before attaching a voice worker. Absent for dial-in. */
  welcomeMedia: fn<() => TextMeetingMedia>().optional(),
  attach: fn<(conversation: LiveConversation, contact: ContactRef) => Promise<void>>(),
  /**
   * Says a line outside a turn: one of the receptionist's fixed lines, or the operator's. With `last`
   * the conversation is over and the way in closes once the line was said. Rejects when it cannot be said.
   * A way in with `interrupt` asks `stands` right before the line is heard: told no, it is not said.
   */
  speak: fn<(text: string, opts?: { last?: boolean; stands?: () => boolean }) => Promise<void>>().optional(),
  /**
   * Brings the operator into the meeting on this way in, by a configured target's id (never a number).
   * Called once the conversation's outcome is that forward. Absent where the way in cannot.
   */
  forward: fn<(targetId: string) => Promise<MeetingForward>>().optional(),
  /**
   * Cuts off what the conversation is saying now; a line given to `speak`, and the opening, are said to their end first
   * (PANT-4301). Absent where a line that was handed over cannot be taken back.
   */
  interrupt: fn<() => void>().optional(),
  /** Settles once the opening line was spoken: true when it was heard to its end. Absent where that is not known. */
  announced: fn<() => Promise<boolean>>().optional(),
});

/** What was said and what happens in the meeting, once joined. */
export const MeetingMediaSchema = z.discriminatedUnion('kind', [TextMeetingMediaSchema, RuntimeMeetingMediaSchema]);
export type TextMeetingMedia = z.infer<typeof TextMeetingMediaSchema>;
export type RuntimeMeetingMedia = z.infer<typeof RuntimeMeetingMediaSchema>;
export type MeetingMedia = z.infer<typeof MeetingMediaSchema>;

/** How a join settled. Strict: a result carries a state and an enum, nothing else. */
export const JoinResultSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('joined'), media: MeetingMediaSchema }),
  z.strictObject({ state: z.literal('refused'), reason: JoinRefusalSchema }),
  z.strictObject({ state: z.literal('failed'), reason: JoinFailureSchema }),
]);
export type JoinResult = z.infer<typeof JoinResultSchema>;

/** What a joiner can do; a conformance subject declares these and the suite runs the matching cases. */
export const JoinerAbilitiesSchema = z.strictObject({
  can_wait: z.boolean(),
  labels_speakers: z.boolean(),
  reports_participants: z.boolean(),
  /** It hears the meeting and cannot say a word in it: used only where the receptionist takes notes (PANT-4311). */
  listens_only: z.boolean().optional(),
});
export type JoinerAbilities = z.infer<typeof JoinerAbilitiesSchema>;

export interface JoinRequest {
  onKnocks?: (door: {
    read(): Promise<string[] | null>;
    act(name: string, deny: boolean): Promise<boolean>;
  }) => Promise<void>;
  meetingId: string;
  target: MeetingJoinTarget;
  signal: AbortSignal;
  /** Called while `join` is open when the meeting makes the receptionist wait. */
  onWaiting: () => void;
  /** The sound of this meeting may be kept (PANT-4250): a way in with `sound` gets ready to hand it over. */
  keepSound?: boolean;
  /** The longest it may stay, in minutes: a phone company is told to end the call after it, and not before. */
  stayMinutes?: number;
  /** The operator allowed this meeting the phone account's last call (PANT-4256). */
  lastCall?: boolean;
  /** The phone company's id of the call into the meeting, so that a start after a crash can end it. */
  onCall?: (callId: string) => void;
}

/**
 * Records the audio of a meeting the joiner is in, addressed by the meeting's id. `start` resolves with
 * the provider's id of the recording and never with an address of it.
 */
export interface MeetingRecorder {
  start(meetingId: string): Promise<{ recordingId: string }>;
  stop(meetingId: string, recordingId: string): Promise<void>;
}

/**
 * The sound of a meeting for a recording Cardea makes itself (PANT-4250): everybody in it and Cardea's own voice, mixed,
 * 16-bit mono at 24 kHz. It has nothing to do with how the meeting is heard.
 */
export interface MeetingSound {
  /** Whether it can be had in this kind of meeting. Makes no call. */
  possible(target: MeetingJoinTarget): boolean;
  /** Hands it over until the returned function is called; rejects when it cannot be had. `atMs`: when it was heard. */
  open(meetingId: string, heard: (samples: Int16Array, atMs: number) => void): Promise<() => void>;
}

export const MeetingJoinerSchema = z.object({
  abilities: JoinerAbilitiesSchema,
  /** Offline: does this adapter take this kind of target. Makes no call. */
  canJoin: fn<(target: MeetingJoinTarget) => boolean>(),
  /** Settles once, after any wait. An abort settles it. */
  join: fn<(req: JoinRequest) => Promise<JoinResult>>(),
  /** Idempotent: a second call on the same meeting does nothing and does not throw. */
  leave: fn<(meetingId: string, reason: LeaveReason) => Promise<void>>(),
  /** Absent where audio cannot be recorded: the meeting then has notes only, whatever is set. */
  recorder: z.custom<MeetingRecorder>((value) => typeof value === 'object' && value !== null).optional(),
  /** Absent where the sound does not come to this computer. */
  sound: z.custom<MeetingSound>((value) => typeof value === 'object' && value !== null).optional(),
  /**
   * How often it goes back in after a dropped connection, and how long each try may take. Left out, once, within
   * `meetings.rejoin_seconds`.
   */
  rejoins: z.object({ times: z.number().int().min(1).max(5), waitSeconds: z.number().positive() }).optional(),
  /** Ends a call an earlier run of Cardea left in a meeting, by its id. One that is over is no failure. */
  endCall: fn<(callId: string) => Promise<void>>().optional(),
});
export type MeetingJoiner = z.infer<typeof MeetingJoinerSchema>;

/** Why the join policy joins by itself, holds or keeps out of a meeting (meetings plan 4.7). */
export const POLICY_REASONS = [
  'trusted_organiser',
  'unknown_organiser',
  'auto_join_off',
  'no_way_in',
  'number_not_allowed',
  'dial_in_off',
  'no_line_free',
  'daily_cap',
  'busy',
  'too_late',
  'cancelled',
] as const;
export type PolicyReason = (typeof POLICY_REASONS)[number];

/** The label of a voice whose name is not known. It is nobody in particular, so never a second person. */
export const UNNAMED_SPEAKER = 'Participant';

/** One isolated 24 kHz mono PCM16 input. Only final transcripts become turns. */
export type StreamingStt = (
  final: (text: string) => void,
  /** `kind` is why, from a listener that can say. */
  failed: (kind?: SttErrorKind) => void,
  /** Told as words are heard, before the turn is whole, by a listener that can: enough to stop talking over them. */
  heard?: (words?: string) => void,
  /**
   * Told, by a listener that can, the words heard so far once the voice goes quiet, while it still decides
   * whether the turn is over (PANT-3435): the model may start on them. Never a turn; only `final` is one.
   */
  quiet?: (words: string) => void,
) => {
  push(samples: Int16Array, frame?: { voiced: boolean; name?: string }): void;
  close(): void;
};

/** Per-receiver 24 kHz mono input, plus the same rate into the outgoing microphone. */
export interface MeetingPcm {
  listen(
    stream: StreamingStt,
    caption: (line: MeetingUtterance) => void,
    interrupt: () => void,
    report: (metric: MeetingAudioMetric) => void,
  ): void;
  play(bytes: Buffer): Promise<void>;
  synthesize(text: string, signal: AbortSignal): Promise<Uint8Array>;
  stop(): void;
}
