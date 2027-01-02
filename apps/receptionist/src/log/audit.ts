// The audit writer (B2.5). Rows carry typed columns only: kind, actor, timestamp, receptionist id
// and an opaque row id; an `adapter_selected` row also carries a session id and an adapter id, and a
// settings row (B5.4) carries the key that changed, who changed it and, only for the closed keys
// listed below, the value before and after. Every column is checked against an id grammar or a
// closed list, so a secret, a body or text from outside has nowhere to go; a row with any other
// field is refused.
import { randomUUID } from 'node:crypto';
import { isAdapterId } from '@cardea/conversation';
import { z } from 'zod';
import { AGENT_PEER_ID, AGENT_REQUEST_METHODS, AGENT_REQUEST_RESULTS } from '../contracts/agent-peers.js';
import type { Store } from '../store/sqlite.js';
import { withoutHidden } from '../text/hidden.js';

/** Kinds about a receptionist as a whole. `receptionist_recovered` is an adopted directory (B2.11, B2.16). */
export const LIFECYCLE_AUDIT_KINDS = [
  'receptionist_created',
  'receptionist_recovered',
  'receptionist_blocked',
  'receptionist_ready',
  'receptionist_removing',
] as const;

/** A receptionist was removed (M5-11): tombstone in system_audit with slug, time and counts. */
export const RECEPTIONIST_REMOVED = 'receptionist_removed';

/**
 * The directory of a receptionist that was never registered was removed: a leftover work directory
 * or a rolled-back create. Only `system_audit` holds it, with no receptionist id.
 */
export const UNFINISHED_RECEPTIONIST_REMOVED = 'unfinished_receptionist_removed';

/** The service started with the public listener on (B3.5). An install-level row: it names no receptionist. */
export const PUBLIC_LISTENER_ENABLED = 'public_listener_enabled';

/** An install-level setting changed; the only settings kind `system_audit` holds. */
export const INSTALL_SETTING_CHANGED = 'install_setting_changed';

/** The operator token was rotated (B3.11). An install-level row; it never holds the token or its id. */
export const TOKEN_ROTATED = 'token_rotated';

/**
 * Browser sessions (ui-auth-session): five wrong pairing codes in a minute locked pairing; a browser
 * signed in with a pairing code; a browser session was revoked. Install-level rows; none holds a
 * code, a token or a device label.
 */
export const UI_PAIRING_LOCKED = 'ui_pairing_locked';
export const UI_SESSION_CREATED = 'ui_session_created';
export const UI_SESSION_REVOKED = 'ui_session_revoked';

/** Install-level kinds: rows that name no receptionist. */
export const INSTALL_AUDIT_KINDS = [
  PUBLIC_LISTENER_ENABLED,
  TOKEN_ROTATED,
  UI_PAIRING_LOCKED,
  UI_SESSION_CREATED,
  UI_SESSION_REVOKED,
] as const;
export type InstallAuditKind = (typeof INSTALL_AUDIT_KINDS)[number];

/** Approval lifecycle (F6b, D41): typed fields only (operation, approval_id, requesting_surface, approver). */
export const APPROVAL_REQUESTED = 'approval_requested';
export const APPROVAL_APPLIED = 'approval_applied';
export const APPROVAL_REFUSED = 'approval_refused';
export const APPROVAL_AUDIT_KINDS = [APPROVAL_REQUESTED, APPROVAL_APPLIED, APPROVAL_REFUSED] as const;
export type ApprovalAuditKind = (typeof APPROVAL_AUDIT_KINDS)[number];

/**
 * A terminal approval that did not apply, and why (S13.16, D103): the code typed back was wrong, the
 * approval was already decided (a replay), or what it proposed no longer fits what is stored (a stale
 * base revision, a destination that is gone). A fixed reason code only, never a value.
 */
export const APPROVAL_REJECTED = 'approval_rejected';
export const APPROVAL_REJECTED_REASONS = ['wrong_code', 'replayed', 'stale', 'invalid'] as const;
export type ApprovalRejectedReason = (typeof APPROVAL_REJECTED_REASONS)[number];

/** A control-surface call was denied (B6b.28): 401, 403, confirm_required, or unsupported_surface. */
export const DENIED_AUDIT = 'denied';

/** A mutating operation succeeded over a control surface (B6b.10): typed fields only, never a value or secret. */
export const OPERATION_EXECUTED = 'operation_executed';

export const DENIED_CODES = [
  'unauthorized',
  'forbidden',
  'confirm_required',
  'unsupported_surface',
  'rate_limited',
] as const;
export type DeniedCode = (typeof DENIED_CODES)[number];

/** Every kind `system_audit` holds. */
export const SYSTEM_AUDIT_KINDS = [
  ...LIFECYCLE_AUDIT_KINDS,
  RECEPTIONIST_REMOVED,
  UNFINISHED_RECEPTIONIST_REMOVED,
  ...INSTALL_AUDIT_KINDS,
  INSTALL_SETTING_CHANGED,
  ...APPROVAL_AUDIT_KINDS,
  APPROVAL_REJECTED,
  DENIED_AUDIT,
  OPERATION_EXECUTED,
] as const;
export type SystemAuditKind = (typeof SYSTEM_AUDIT_KINDS)[number];

/** The resolver selected an adapter for a session (B4.34). */
export const ADAPTER_SELECTED = 'adapter_selected';

/** A setting of one receptionist changed, or was seeded when the receptionist was created. */
export const SETTINGS_CHANGED = 'settings_changed';

/** The adapter of one capability of one receptionist changed, or was seeded. */
export const ADAPTER_CHANGED = 'adapter_changed';

/** A call was recorded at call end, and a message was first marked read (s1-call-records-ops). */
export const RECORD_AUDIT_KINDS = ['call_recorded', 'message_read'] as const;

/** A live call's recording was stopped (s1-recording-minimum, D26): who asked, never what was said. */
export const RECORDING_STATE_CHANGED = 'recording_state_changed';

/** Why a recording state changed: the caller asked to stop, or the operator stopped or started it. */
export const RECORDING_CHANGE_REASONS = ['caller_request', 'operator'] as const;
export type RecordingChangeReason = (typeof RECORDING_CHANGE_REASONS)[number];

/** What became of a stop the carrier did not confirm at once: still open, confirmed by a later try, or never confirmed when the call ended. */
export const CARRIER_STOP_REASONS = ['carrier_unconfirmed', 'carrier_confirmed', 'carrier_never_confirmed'] as const;
export type CarrierStopReason = (typeof CARRIER_STOP_REASONS)[number];

/**
 * An operator acted on a live call (ui-takeover-ops): which action, on which session, through which
 * surface and token; never a line. A takeover that went back to the model by itself has actor
 * `system` and no surface. The action is kept in the `reason` column, which holds closed words only.
 */
export const TAKEOVER_ACTION = 'takeover_action';
export const TAKEOVER_ACTIONS = ['say', 'take', 'release', 'forward_now', 'end'] as const;

/**
 * A row of the public projection was not handed out (D38): it was no valid entry, or its node does not
 * give it. The row names the entry's id and the closed reason, never its text.
 */
export const PUBLIC_ENTRY_DROPPED = 'public_entry_dropped';
export const PUBLIC_ENTRY_DROP_REASONS = ['not_valid', 'not_projected'] as const;

/**
 * The operator decided about a meeting or acted in one (j3-meetings-store-policy-ops): which action, on
 * which meeting, through which surface and token; never a title, an organiser or a way in. The action is
 * kept in the `reason` column, like a takeover's.
 */
export const MEETING_ACTION = 'meeting_action';
export const MEETING_ACTIONS = [
  'end_for_all',
  'remove_person',
  'remove_recorders',
  'disruption',
  'overstay',
  'warned',
  'removed',
  'approve',
  // It may take the last call of the phone account (PANT-4256).
  'last_call',
  'decline',
  'join',
  // From the operator's own calendars (PANT-3758): an assistant sent to a meeting, or taken back out.
  'send',
  'unsend',
  'admit',
  'deny',
  'expect',
  'leave',
  'chat_import',
  'chat_live',
  'contacts_extract',
  'contacts_approve',
  'contacts_reject',
  'contacts_edit',
  // Networking mode (PANT-2766): the mode set, and the operator's answer to an intro waiting in a meeting.
  'mode_networking',
  'mode_standard',
  'intro_approve',
  'intro_decline',
  // The follow-up packet (PANT-2767) was built.
  'followup_build',
  // Local capture (PANT-2762): the operator started or stopped hearing a meeting from their own machine.
  'capture_start',
  'start_here',
  'capture_stop',
  // Notetaker fallback (PANT-2763): the operator said the notetaker is out of a meeting, or dismissed the offer.
  'fallback_report',
  'fallback_dismiss',
  /** The meeting service's own transcript was asked for by hand (PANT-4312). */
  'transcript_fetch',
  /** The service was asked to write one of this meeting by itself, or no more (PANT-4313). */
  'transcript_auto_on',
  'transcript_auto_off',
  // Cover for me (s19): one meeting's own cover set to notes or cover, or back to the role's; or only its N.
  'cover_notes',
  'cover_cover',
  'cover_unset',
  'cover_minutes',
  'stance_auto',
  'stance_host',
  'stance_meeting',
  'stance_screen',
  'stance_notes',
  'stance_unset',
  'answers_name_on',
  'answers_name_off',
  'answers_name_unset',
  // Told to be quiet, in the room or on the page (PANT-4524): for the rest, for now, or no longer.
  'quiet_rest',
  'quiet_now',
  'quiet_lifted',
  'cover_here',
  // "This is me", tapped on a person in the live view (PANT-4524); never the name.
  'operator_confirmed',
  // Cover for me, ask first (s19): the operator answered the ask, or said ahead of time how it goes.
  'cover_reply_start_now',
  'cover_reply_wait_5',
  'cover_reply_notes_only',
  'cover_reply_cancel',
  'cover_reply_hand_back',
  'cover_reply_carry_on',
  'cover_say_late',
  'cover_say_wait',
  // The internal assistant sitting in (s18-sit-in): one meeting's switch, or the rule for its series.
  'companion_on',
  'companion_off',
  // On, with where a room line may go in the meeting (s18-speak-up).
  'companion_private',
  'companion_voice',
  'companion_chat',
  'companion_series_on',
  'companion_series_off',
  /** It stayed in the meeting as the internal assistant when the operator came in (s18-sit-in). */
  'companion_sit_in',
  /** The outside step was handed inside text and refused before the model (s18-room-writer, proposed D120). */
  'companion_wall_refused',
  // The operator's private replies to the internal assistant (s18-operator-replies): the reply, never its text.
  'companion_reply_stay_quiet',
  'companion_reply_more',
  'companion_reply_less',
  'companion_reply_useful',
  'companion_reply_read',
  'companion_reply_decline',
  'companion_reply_not_useful',
  'companion_reply_ask_about',
  'companion_reply_say',
  /** A reply that asked for what a reply never changes, came after "stay quiet", or could not be said. */
  'companion_reply_refused',
  /** A reply-like message from anybody but the verified operator, from a channel, or from the meeting chat. */
  'companion_reply_ignored',
  // The room voice (s18-speak-up, proposed D127): one line of the outside step, never its text.
  /** The operator said yes to a line in time. */
  'companion_room_line_approved',
  /** A line was said aloud, or posted to the meeting chat. */
  'companion_room_line_said',
  'companion_room_line_posted',
  /** A line was dropped: no yes in time, a limit, a repeat, the room voice off, or "stay quiet". */
  'companion_room_line_dropped',
] as const;
export type MeetingAction = (typeof MEETING_ACTIONS)[number];

/**
 * A channel identity was linked to a contact, or a link was undone, or a pairing code was asked for or
 * refused (channels plan 4.4). The row names contact ids and a closed action; never a phone number, an
 * account id or a code. Actor `operator` is an approved or confirmed command, `system` a pairing.
 */
export const CONTACT_LINK_ACTION = 'contact_link_action';
export const CONTACT_LINK_ACTIONS = ['linked', 'unlinked', 'code_issued', 'code_refused', 'pairing_paused'] as const;
export type ContactLinkAction = (typeof CONTACT_LINK_ACTIONS)[number];

/**
 * An agent that may talk to the receptionist was added, given a token, had its token taken away, or was
 * removed (channels plan 4.6). The row names the peer's id; never its label and never a token.
 */
export const A2A_PEER_ACTION = 'a2a_peer_action';
export const A2A_PEER_ACTIONS = ['added', 'token_made', 'rotated', 'removed'] as const;
export type A2aPeerAction = (typeof A2A_PEER_ACTIONS)[number];

/**
 * One request on a receptionist's A2A endpoint: which peer, what it asked for and how it ended, in
 * closed words; never text. A request with no valid token names no peer, and the first one in a minute
 * stands for the rest, so a stranger cannot fill the log.
 */
export const A2A_REQUEST = 'a2a_request';

/**
 * One person was erased, or the retention sweep ran (m5-forget-export-retention). The row holds the time
 * and how many rows of each kind were deleted; never who, and no id of what was erased.
 */
export const CONTACT_ERASED = 'contact_erased';
export const RETENTION_SWEPT = 'retention_swept';
export const DATA_HANDLING_AUDIT_KINDS = [CONTACT_ERASED, RETENTION_SWEPT] as const;
/** What a row of those kinds may count. */
export const AUDIT_COUNTS = [
  'people',
  'knowledge',
  'memory',
  'calls',
  'turns',
  'events',
  'messages',
  'audit',
  'meetings',
  'recordings_deleted',
  'recordings_held',
] as const;

export const AUDIT_KINDS = [
  ...LIFECYCLE_AUDIT_KINDS,
  UNFINISHED_RECEPTIONIST_REMOVED,
  ADAPTER_SELECTED,
  SETTINGS_CHANGED,
  ADAPTER_CHANGED,
  INSTALL_SETTING_CHANGED,
  ...APPROVAL_AUDIT_KINDS,
  ...RECORD_AUDIT_KINDS,
  RECORDING_STATE_CHANGED,
  TAKEOVER_ACTION,
  PUBLIC_ENTRY_DROPPED,
  MEETING_ACTION,
  CONTACT_LINK_ACTION,
  A2A_PEER_ACTION,
  A2A_REQUEST,
  ...DATA_HANDLING_AUDIT_KINDS,
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_ACTORS = ['operator', 'system'] as const;
export type AuditActor = (typeof AUDIT_ACTORS)[number];

/** The surface a change came through. */
export const AUDIT_SURFACES = ['cli', 'api', 'mcp'] as const;
export type AuditSurface = (typeof AUDIT_SURFACES)[number];

/** How a confirmation was given: typed by a person at a prompt, or `--yes`. */
export const CONFIRMED_VIA = ['prompt', 'yes-flag'] as const;
export type ConfirmedVia = (typeof CONFIRMED_VIA)[number];

/**
 * A conversation session started (B5.24). Reserved: the conversation story (E2) writes it, with
 * the hash of the composed rules the session ran under and never their text. It is not one of
 * AUDIT_KINDS yet, so nothing can write it before its column exists.
 */
export const SESSION_STARTED = 'session_started';

/** The SHA-256 hex of a composed rules text. */
const rulesHash = z.string().regex(/^[0-9a-f]{64}$/);

/** The row E2 writes when a session starts: the session and the rules hash, no other field. */
export const sessionStartedRow = z.strictObject({
  kind: z.literal(SESSION_STARTED),
  sessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
  rulesHash,
});
export type SessionStartedRow = z.infer<typeof sessionStartedRow>;

/** What an adapter column holds when a capability has no adapter. */
export const NO_ADAPTER = 'none';

const opaqueId = z.uuid();

/** A record or adapter id (a call, message, runtime or model id): no spaces, no free text. */
const typedId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/);

/** A derived contact id: a hash, never an address. */
const contactIdField = z.string().regex(/^ct_[0-9a-f]{24}$/);

/** A session id: an id, never free text (the shape of an event id). */
const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);

/** An adapter id, `<capability>.<name>`, under the engine's adapter id grammar. */
const adapterId = z.string().max(64).refine(isAdapterId);

const capabilityId = z.string().regex(/^[a-z][a-z_]{0,31}$/);

/** A settings key: dotted lower-case names, for example `response_rules.may_respond`. */
const settingKey = z
  .string()
  .max(96)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,3}$/);

/** An OS account name; the service replaces any other character before the row is written. */
const osUser = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);

/** A dotted operation name, e.g. `settings.adapter` or `token.rotate`. */
const operationName = z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/);

/** A 128-bit base64url approval id. */
const approvalId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

const BOOLEAN_VALUES = ['true', 'false'] as const;

/**
 * The only settings whose value may enter the audit (B5.4), each with the closed set its `from` and
 * `to` are checked against: the type, the level, whether the receptionist may respond, the flags of
 * the reserved recording block, and for the safety block the rules hash before and after (B5.24),
 * never the rule text. A change of any other key is recorded by key alone.
 */
const AUDITED_SETTING_VALUES: readonly (readonly [RegExp, z.ZodType<string>])[] = [
  [/^type$/, z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)],
  [/^level$/, z.enum(['basic', 'responding'])],
  [/^response_rules\.may_respond$/, z.enum(BOOLEAN_VALUES)],
  // How callers are told: which wording, never the operator's own sentence.
  [/^recording\.wording$/, z.enum(['short', 'long', 'own'])],
  [/^recording\.[a-z_]+$/, z.enum([...BOOLEAN_VALUES, 'not_chosen'])],
  [/^retention\.card_follows_transcripts$/, z.enum(BOOLEAN_VALUES)],
  // A period in days, or not chosen: keep.
  [/^retention\.[a-z_]+$/, z.string().regex(/^(not_chosen|[1-9][0-9]{0,3})$/)],
  [/^safety\.(rules_version|operator_segments)$/, rulesHash],
  // A connected text channel (channels plan 4.2): its adapter id added or removed, never its settings.
  // Another account of the same adapter is `<adapter>:<account>` (PANT-2937): a label, never an address.
  [
    /^channels$/,
    z.union([
      adapterId,
      z
        .string()
        .regex(/^channel\.[a-z0-9][a-z0-9_-]*:[a-z][a-z0-9]*(_[a-z0-9]+)*$/)
        .max(64),
      z.literal(NO_ADAPTER),
    ]),
  ],
  [/^channels\.audience$/, z.enum(['operator_only', 'guests'])],
  // What a connection may do on its own (PANT-2940): one of the modes, never the connection's address.
  [/^channels\.autonomy$/, z.enum(['observe_only', 'draft_only', 'approve_before_send', 'auto_screen'])],
  [/^notices\.include_(summary|brief)$/, z.enum(BOOLEAN_VALUES)],
  [/^replies\.hold(\.channel\.[a-z0-9][a-z0-9_-]*)?$/, z.enum(BOOLEAN_VALUES)],
  [/^replies\.expire_days$/, z.string().regex(/^[1-9][0-9]{0,2}$/)],
  [/^identity\.self_pairing$/, z.enum(BOOLEAN_VALUES)],
  [/^memory\.mention_first$/, z.enum(BOOLEAN_VALUES)],
  // The companion's choices (s18-sit-in); its two lines are operator wording and never recorded.
  // `ask_first` and `within_limits` are rows from before the room voice existed (s18-speak-up).
  [/^meetings\.companion\.room_voice$/, z.enum(['off', 'ask', 'auto', 'ask_first', 'within_limits'])],
  [/^meetings\.companion\.ask_about$/, z.enum(['own_line', 'word_for_word'])],
  [/^meetings\.companion\.sit_in$/, z.enum(['switched_on', 'every_attended'])],
  [/^meetings\.companion\.slack$/, z.enum(['full_note', 'link_only'])],
  [/^chattiness$/, z.enum(['brief', 'normal', 'chatty', 'not_chosen'])],
  // Persona text (offers, examples, department, purpose) is operator wording and never recorded; fillers is a flag.
  [/^persona\.fillers$/, z.enum(BOOLEAN_VALUES)],
  // Who a role serves (PANT-3336): one of the two audiences, or none set before.
  [/^persona\.audience$/, z.enum(['outside', 'inside', 'not_chosen'])],
  // Research in calls it hosts (PANT-3342): when, how deep, and whether it may steer; never a finding.
  [/^research\.in_calls$/, z.enum(['off', 'when_hosting', 'always'])],
  [/^research\.depth$/, z.enum(['basic', 'deep'])],
  [/^research\.drive$/, z.enum(BOOLEAN_VALUES)],
  [/^memory\.[a-z_]+$/, z.string().regex(/^(0|[1-9][0-9]{0,3})$/)],
  [/^text\.[a-z_]+$/, z.string().regex(/^[1-9][0-9]{0,2}$/)],
  // Meetings (meetings plan 4.6). An address (invite_address, operator_address, trusted_organisers) is never recorded.
  [/^meetings\.auto_join$/, z.enum(['trusted_organisers', 'anyone', 'off'])],
  [/^meetings\.select$/, z.enum(['attendee', 'every_event'])],
  [/^meetings\.hearing$/, z.enum(['captions', 'stt.google', 'voice_runtime'])],
  [/^meetings\.listen$/, z.enum(['conversation', 'addressed'])],
  [/^meetings\.stance$/, z.enum(['auto', 'host', 'meeting', 'screen', 'notes'])],
  [/^meetings\.answer_to_name$/, z.enum(BOOLEAN_VALUES)],
  [/^meetings\.with_operator$/, z.enum(['polite', 'listen', 'take_part'])],
  [/^meetings\.record_audio$/, z.enum(BOOLEAN_VALUES)],
  [/^meetings\.ai_clients_may_join$/, z.enum(BOOLEAN_VALUES)],
  [/^meetings\.say_title$/, z.enum(BOOLEAN_VALUES)],
  [/^meetings\.when_not_ready$/, z.enum(['join', 'hold'])],
  [/^meetings\.few_entries_ok$/, z.enum(BOOLEAN_VALUES)],
  [/^meetings\.room_picture$/, z.enum(['off', 'ask'])],
  // Networking mode (PANT-2766): how the intro is posted; its text and links are operator wording, never recorded.
  [/^meetings\.networking\.intro_post$/, z.enum(['ask', 'auto'])],
  [/^meetings\.networking\.chat_invites$/, z.enum(BOOLEAN_VALUES)],
  // Cover for me (s19): the mode and N; the operator's names are operator wording, never recorded.
  [/^meetings\.cover\.mode$/, z.enum(['notes', 'cover'])],
  [/^meetings\.cover\.after_minutes$/, z.string().regex(/^[1-9][0-9]?$/)],
  // How many of the operator's own calendars are shown (PANT-3758), never which.
  [/^meetings\.(?:your|notes)_calendars$/, z.string().regex(/^(0|[1-9][0-9]?)$/)],
  // A joiner's adapter id added or removed, never its settings.
  [/^meetings\.joiners$/, z.union([adapterId, z.literal(NO_ADAPTER)])],
  [/^meetings\.order$/, z.string().regex(/^(dial_in|browser|hosted)(,(dial_in|browser|hosted)){0,2}$/)],
  // The order for one service, and the services notes are taken in (PANT-4311); `not_chosen` where nobody chose.
  [
    /^meetings\.orders\.(google_meet|zoom|teams|webex)$/,
    z
      .string()
      .regex(
        /^(not_chosen|(browser|dial_in|hosted|feed|this_computer|afterwards)(,(browser|dial_in|hosted|feed|this_computer|afterwards)){0,5})$/,
      ),
  ],
  [
    /^meetings\.notes_services$/,
    z.string().regex(/^(none|not_chosen|(google_meet|zoom|teams|webex)(,(google_meet|zoom|teams|webex)){0,3})$/),
  ],
  // Whether it may call a meeting's phone number: not chosen until the operator says.
  [/^meetings\.dial_in\.allowed$/, z.enum([...BOOLEAN_VALUES, 'not_chosen'])],
  // How long a past meeting stays: days, or no period chosen (PANT-4255).
  [/^meetings\.keep_days$/, z.string().regex(/^(not_chosen|[1-9][0-9]{0,3})$/)],
  // How long a host waits for the guest: minutes, or until the booked end when none is set (PANT-4933).
  [/^meetings\.guest_wait_minutes$/, z.string().regex(/^(not_chosen|[1-9][0-9]{0,2})$/)],
  [/^meetings\.dial_in\.notes$/, z.enum(BOOLEAN_VALUES)],
  [/^meetings\.dial_in\.allowed_countries$/, z.string().regex(/^(own|[A-Z]{2}(,[A-Z]{2}){0,19})$/)],
  [
    /^meetings\.(dial_in\.settle_seconds|[a-z_]+_(seconds|minutes|days|per_day)|max_minutes)$/,
    z.string().regex(/^(0|[1-9][0-9]{0,3})$/),
  ],
];

const auditedValues = (key: string): z.ZodType<string> | undefined =>
  AUDITED_SETTING_VALUES.find(([pattern]) => pattern.test(key))?.[1];

/** True when a change of `key` records its value before and after; false when it records the key alone. */
export const recordsValue = (key: string): boolean => auditedValues(key) !== undefined;

/** Maximum length of a stored MCP `clientInfo.name` in audit rows (B6b.28). */
export const MAX_AUDIT_CLIENT_LENGTH = 64;

/** Strips control characters and caps an outside-supplied client name at 64 characters (B6b.28). */
export function sanitizeClientName(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of control chars from untrusted clientInfo.
  const cleaned = withoutHidden(raw, 'control').trim();
  if (cleaned === '') return undefined;
  return cleaned.slice(0, MAX_AUDIT_CLIENT_LENGTH);
}

/** A token id in audit rows: opaque id (e.g. `sha256:...` or `tok_...`), never a token value. */
const auditTokenId = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);

/** A sanitized client name in audit rows (capped at 64 chars, no control chars). */
const auditClientName = z
  .string()
  .min(1)
  .max(MAX_AUDIT_CLIENT_LENGTH)
  .regex(/^[^\p{Cc}]+$/u);

const surfaceMeta = {
  via: z.enum(AUDIT_SURFACES).optional(),
  client: auditClientName.optional(),
  tokenId: auditTokenId.optional(),
};

const base = {
  actor: z.enum(AUDIT_ACTORS),
  receptionistId: opaqueId,
  at: z.iso.datetime().optional(),
  id: opaqueId.optional(),
  ...surfaceMeta,
};

const changedBy = {
  surface: z.enum(AUDIT_SURFACES).optional(),
  osUser: osUser.optional(),
  confirmedVia: z.enum(CONFIRMED_VIA).optional(),
  /** True for a value written when the receptionist was created, from its type preset. */
  seeded: z.boolean().optional(),
};

const adapterOrNone = z.union([adapterId, z.literal(NO_ADAPTER)]);

const auditRow = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.enum(LIFECYCLE_AUDIT_KINDS), ...base }),
    z.strictObject({ kind: z.literal(ADAPTER_SELECTED), ...base, sessionId, adapterId }),
    z.strictObject({
      kind: z.literal(SETTINGS_CHANGED),
      ...base,
      ...changedBy,
      key: settingKey,
      from: z.string().max(64).optional(),
      to: z.string().max(64).optional(),
    }),
    z.strictObject({
      kind: z.literal(ADAPTER_CHANGED),
      ...base,
      ...changedBy,
      capability: capabilityId,
      from: adapterOrNone,
      to: adapterOrNone,
    }),
    z.strictObject({
      kind: z.enum(RECORD_AUDIT_KINDS),
      ...base,
      /** The call or message the row is about (migration 0004). */
      subjectId: typedId,
      outcomeKind: z.enum(['forwarded', 'message_taken', 'ended']).optional(),
      runtimeId: typedId.optional(),
      modelId: typedId.optional(),
    }),
    z.strictObject({
      kind: z.literal(RECORDING_STATE_CHANGED),
      ...base,
      sessionId,
      /** To `recording` only by the operator's start (D26); a caller can only stop (D42). */
      from: z.enum(['recording', 'transcript_only', 'stopped']),
      to: z.enum(['recording', 'stopped']),
      reason: z.enum([...RECORDING_CHANGE_REASONS, ...CARRIER_STOP_REASONS]),
      /** The surface an operator's stop or start came through; absent for a caller's request. */
      surface: z.enum(AUDIT_SURFACES).optional(),
    }),
    z.strictObject({
      kind: z.literal(TAKEOVER_ACTION),
      ...base,
      sessionId,
      action: z.enum(TAKEOVER_ACTIONS),
      surface: z.enum(AUDIT_SURFACES).optional(),
    }),
    z.strictObject({
      kind: z.literal(PUBLIC_ENTRY_DROPPED),
      ...base,
      subjectId: typedId.optional(),
      reason: z.enum(PUBLIC_ENTRY_DROP_REASONS),
    }),
    z.strictObject({
      kind: z.literal(MEETING_ACTION),
      ...base,
      /** The meeting. */
      subjectId: opaqueId,
      action: z.enum(MEETING_ACTIONS),
      surface: z.enum(AUDIT_SURFACES).optional(),
    }),
    z.strictObject({
      kind: z.literal(CONTACT_LINK_ACTION),
      ...base,
      /** The identity on the channel, or the phone contact that keyed a refused code. */
      subjectId: contactIdField,
      /** The contact it was linked to or unlinked from. */
      contactId: contactIdField.optional(),
      action: z.enum(CONTACT_LINK_ACTIONS),
      surface: z.enum(AUDIT_SURFACES).optional(),
    }),
    z.strictObject({
      kind: z.literal(A2A_PEER_ACTION),
      ...base,
      subjectId: z.string().regex(AGENT_PEER_ID),
      action: z.enum(A2A_PEER_ACTIONS),
      surface: z.enum(AUDIT_SURFACES).optional(),
    }),
    z.strictObject({
      kind: z.literal(A2A_REQUEST),
      ...base,
      /** The peer whose token the request carried; absent without a valid one. */
      subjectId: z.string().regex(AGENT_PEER_ID).optional(),
      method: z.enum(AGENT_REQUEST_METHODS),
      result: z.enum(AGENT_REQUEST_RESULTS),
    }),
    z.strictObject({
      kind: z.enum(DATA_HANDLING_AUDIT_KINDS),
      ...base,
      counts: z.partialRecord(z.enum(AUDIT_COUNTS), z.number().int().nonnegative()),
    }),
  ])
  .superRefine((row, ctx) => {
    if (row.kind !== SETTINGS_CHANGED) return;
    const allowed = auditedValues(row.key);
    for (const field of ['from', 'to'] as const) {
      const value = row[field];
      if (value === undefined) continue;
      if (allowed === undefined || !allowed.safeParse(value).success) {
        ctx.addIssue({ code: 'custom', path: [field], message: 'not a value this key may record' });
      }
    }
  });

/** One `audit_log` row in a receptionist's own file. */
export type AuditRow = z.infer<typeof auditRow>;

const systemAuditRow = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum([...LIFECYCLE_AUDIT_KINDS, UNFINISHED_RECEPTIONIST_REMOVED]),
    receptionistId: opaqueId.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.literal(INSTALL_SETTING_CHANGED),
    key: settingKey,
    surface: z.enum(AUDIT_SURFACES).optional(),
    osUser: osUser.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.enum(APPROVAL_AUDIT_KINDS),
    operation: operationName,
    approvalId,
    requestingSurface: z.enum(AUDIT_SURFACES),
    approver: osUser.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.literal(APPROVAL_REJECTED),
    operation: operationName,
    approvalId,
    reason: z.enum(APPROVAL_REJECTED_REASONS),
    approver: osUser.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.enum(INSTALL_AUDIT_KINDS),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.literal(DENIED_AUDIT),
    deniedCode: z.enum(DENIED_CODES),
    operation: operationName.optional(),
    droppedCount: z.number().int().positive().optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.literal(OPERATION_EXECUTED),
    operation: operationName,
    receptionistId: opaqueId.optional(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
  z.strictObject({
    kind: z.literal(RECEPTIONIST_REMOVED),
    receptionistId: opaqueId.optional(),
    receptionistSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
    removedCalls: z.number().int().nonnegative(),
    removedMessages: z.number().int().nonnegative(),
    removedTurns: z.number().int().nonnegative(),
    removedEvents: z.number().int().nonnegative(),
    at: z.iso.datetime().optional(),
    id: opaqueId.optional(),
    ...surfaceMeta,
  }),
]);

/** One `system_audit` row in the registry. */
export type SystemAuditRow = z.infer<typeof systemAuditRow>;

export const newOpaqueId = (): string => randomUUID();

function parse<T>(schema: z.ZodType<T>, row: unknown): T {
  const result = schema.safeParse(row);
  if (!result.success) {
    // Name the fields only; a value may be the very thing that must not be written.
    const fields = result.error.issues.map((issue) => issue.path.join('.') || '(row)').join(', ');
    throw new Error(`audit row refused: ${fields} not allowed or not typed as expected`);
  }
  return result.data;
}

/** Writes an `audit_log` row through a receptionist's Store (or a transaction on it). */
export async function writeAudit(store: Store, row: AuditRow): Promise<void> {
  const r = parse(auditRow, row);
  const via: AuditSurface = r.via ?? ('surface' in r && r.surface ? r.surface : 'cli');
  const client = r.client ?? null;
  const tokenId = r.tokenId ?? null;
  const base = [r.id ?? newOpaqueId(), r.kind, r.actor, r.at ?? new Date().toISOString(), r.receptionistId];
  const meta = [via, client, tokenId];
  if (r.kind === ADAPTER_SELECTED) {
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, session_id, adapter_id, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.sessionId, r.adapterId, ...meta],
    );
    return;
  }
  if (r.kind === SETTINGS_CHANGED || r.kind === ADAPTER_CHANGED) {
    await store.run(
      `insert into audit_log
         (id, kind, actor, at, receptionist_id, setting_key, from_value, to_value, surface, os_user, confirmed_via, seeded, via, client, token_id)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        ...base,
        r.kind === ADAPTER_CHANGED ? `adapters.${r.capability}` : r.key,
        r.from ?? null,
        r.to ?? null,
        r.surface ?? null,
        r.osUser ?? null,
        r.confirmedVia ?? null,
        r.seeded === true ? 1 : null,
        ...meta,
      ],
    );
    return;
  }
  if (r.kind === 'call_recorded' || r.kind === 'message_read') {
    // The typed record columns exist from receptionist migration 0004 on.
    if (r.via === undefined && r.client === undefined && r.tokenId === undefined) {
      await store.run(
        'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, outcome_kind, runtime_id, model_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [...base, r.subjectId, r.outcomeKind ?? null, r.runtimeId ?? null, r.modelId ?? null],
      );
      return;
    }
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, outcome_kind, runtime_id, model_id, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId, r.outcomeKind ?? null, r.runtimeId ?? null, r.modelId ?? null, ...meta],
    );
    return;
  }
  if (r.kind === RECORDING_STATE_CHANGED) {
    // The `reason` column exists from receptionist migration 0006 on.
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, session_id, from_value, to_value, reason, surface, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.sessionId, r.from, r.to, r.reason, r.surface ?? null, ...meta],
    );
    return;
  }
  if (r.kind === PUBLIC_ENTRY_DROPPED) {
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, reason, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId ?? null, r.reason, ...meta],
    );
    return;
  }
  if (r.kind === MEETING_ACTION) {
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, reason, surface, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId, r.action, r.surface ?? null, ...meta],
    );
    return;
  }
  if (r.kind === CONTACT_LINK_ACTION) {
    // The `contact_id` column exists from receptionist migration 0013 on.
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, contact_id, reason, surface, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId, r.contactId ?? null, r.action, r.surface ?? null, ...meta],
    );
    return;
  }
  if (r.kind === A2A_PEER_ACTION) {
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, reason, surface, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId, r.action, r.surface ?? null, ...meta],
    );
    return;
  }
  if (r.kind === A2A_REQUEST) {
    // The `method` column exists from receptionist migration 0014 on.
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, subject_id, method, reason, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.subjectId ?? null, r.method, r.result, ...meta],
    );
    return;
  }
  if (r.kind === CONTACT_ERASED || r.kind === RETENTION_SWEPT) {
    // The `counts_json` column exists from receptionist migration 0010 on.
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, counts_json, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, JSON.stringify(r.counts), ...meta],
    );
    return;
  }
  if (r.kind === TAKEOVER_ACTION) {
    await store.run(
      'insert into audit_log (id, kind, actor, at, receptionist_id, session_id, reason, surface, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [...base, r.sessionId, r.action, r.surface ?? null, ...meta],
    );
    return;
  }
  if (r.via === undefined && r.client === undefined && r.tokenId === undefined) {
    await store.run('insert into audit_log (id, kind, actor, at, receptionist_id) values (?, ?, ?, ?, ?)', base);
    return;
  }
  await store.run(
    'insert into audit_log (id, kind, actor, at, receptionist_id, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?)',
    [...base, ...meta],
  );
}

/** Writes a `system_audit` row through the registry Store (or a transaction on it). */
export async function writeSystemAudit(store: Store, row: SystemAuditRow): Promise<void> {
  const r = parse(systemAuditRow, row);
  const id = r.id ?? newOpaqueId();
  const at = r.at ?? new Date().toISOString();
  const client = r.client ?? null;
  const tokenId = r.tokenId ?? null;
  if (r.kind === INSTALL_SETTING_CHANGED) {
    const via: AuditSurface = r.via ?? r.surface ?? 'cli';
    await store.run(
      'insert into system_audit (id, kind, at, setting_key, surface, os_user, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, r.kind, at, r.key, r.surface ?? null, r.osUser ?? null, via, client, tokenId],
    );
    return;
  }
  if (r.kind === APPROVAL_REQUESTED || r.kind === APPROVAL_APPLIED || r.kind === APPROVAL_REFUSED) {
    // Approval audit kinds copy `requesting_surface` into `via` (B6b.10).
    const via: AuditSurface = r.via ?? r.requestingSurface;
    await store.run(
      'insert into system_audit (id, kind, at, operation, approval_id, requesting_surface, approver, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, r.kind, at, r.operation, r.approvalId, r.requestingSurface, r.approver ?? null, via, client, tokenId],
    );
    return;
  }
  if (r.kind === APPROVAL_REJECTED) {
    // Only the terminal decides an approval, so a rejection is always seen there.
    const via: AuditSurface = r.via ?? 'cli';
    await store.run(
      'insert into system_audit (id, kind, at, operation, approval_id, rejected_reason, approver, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, r.kind, at, r.operation, r.approvalId, r.reason, r.approver ?? null, via, client, tokenId],
    );
    return;
  }
  if (r.kind === DENIED_AUDIT) {
    const via: AuditSurface = r.via ?? 'api';
    await store.run(
      'insert into system_audit (id, kind, at, operation, denied_code, dropped_count, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, r.kind, at, r.operation ?? null, r.deniedCode, r.droppedCount ?? null, via, client, tokenId],
    );
    return;
  }
  if (r.kind === OPERATION_EXECUTED) {
    const via: AuditSurface = r.via ?? 'cli';
    await store.run(
      'insert into system_audit (id, kind, at, operation, receptionist_id, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, r.kind, at, r.operation, r.receptionistId ?? null, via, client, tokenId],
    );
    return;
  }
  if (r.kind === RECEPTIONIST_REMOVED) {
    const via: AuditSurface = r.via ?? 'cli';
    await store.run(
      `insert into system_audit
         (id, kind, at, receptionist_id, receptionist_slug, removed_calls, removed_messages, removed_turns, removed_events, via, client, token_id)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        r.kind,
        at,
        r.receptionistId ?? null,
        r.receptionistSlug,
        r.removedCalls,
        r.removedMessages,
        r.removedTurns,
        r.removedEvents,
        via,
        client,
        tokenId,
      ],
    );
    return;
  }
  if (r.via === undefined && r.client === undefined && r.tokenId === undefined) {
    await store.run('insert into system_audit (id, kind, at, receptionist_id) values (?, ?, ?, ?)', [
      id,
      r.kind,
      at,
      'receptionistId' in r ? (r.receptionistId ?? null) : null,
    ]);
    return;
  }
  const via: AuditSurface = r.via ?? 'cli';
  await store.run(
    'insert into system_audit (id, kind, at, receptionist_id, via, client, token_id) values (?, ?, ?, ?, ?, ?, ?)',
    [id, r.kind, at, 'receptionistId' in r ? (r.receptionistId ?? null) : null, via, client, tokenId],
  );
}

/** Default max denied-call audit rows per minute per token or address (B6b.28). */
export const DEFAULT_DENIED_AUDIT_LIMIT = 60;

export interface DeniedAuditEvent {
  /** Rate-limit bucket key: token id or remote address. */
  bucketKey: string;
  via: AuditSurface;
  deniedCode: DeniedCode;
  operation?: string;
  client?: string;
  tokenId?: string;
}

export interface DeniedAuditLimiter {
  /**
   * Records a denied call if under the per-minute limit for `bucketKey`.
   * Returns `'recorded'` when written, `'dropped'` when suppressed by the rate limit.
   * When a minute window rolls over (or `flush()` is called) with dropped rows, writes one summary row.
   */
  record(store: Store, event: DeniedAuditEvent): Promise<'recorded' | 'dropped'>;
  /** Flushes any pending dropped-row summary rows for all buckets. */
  flush(store: Store): Promise<void>;
}

/**
 * Rate-limits `denied` audit rows to `maxPerMinute` per token or address (default 60/min)
 * so a flood cannot fill the audit log (B6b.28). Excess rows are dropped and counted in
 * one summary row per minute.
 */
export function createDeniedAuditLimiter(opts?: { maxPerMinute?: number; now?: () => number }): DeniedAuditLimiter {
  const maxPerMinute = opts?.maxPerMinute ?? DEFAULT_DENIED_AUDIT_LIMIT;
  const now = opts?.now ?? (() => Date.now());
  const windowMs = 60_000;

  interface Bucket {
    windowStart: number;
    count: number;
    dropped: number;
    lastMeta: { via: AuditSurface; client?: string; tokenId?: string };
  }
  const buckets = new Map<string, Bucket>();

  async function writeSummary(store: Store, bucket: Bucket): Promise<void> {
    if (bucket.dropped <= 0) return;
    const droppedCount = bucket.dropped;
    bucket.dropped = 0;
    const client = sanitizeClientName(bucket.lastMeta.client);
    await writeSystemAudit(store, {
      kind: DENIED_AUDIT,
      deniedCode: 'rate_limited',
      droppedCount,
      via: bucket.lastMeta.via,
      ...(client !== undefined ? { client } : {}),
      ...(bucket.lastMeta.tokenId !== undefined ? { tokenId: bucket.lastMeta.tokenId } : {}),
      at: new Date(now()).toISOString(),
    });
  }

  return {
    async record(store: Store, event: DeniedAuditEvent): Promise<'recorded' | 'dropped'> {
      const ts = now();
      let bucket = buckets.get(event.bucketKey);
      if (bucket !== undefined && ts - bucket.windowStart >= windowMs) {
        await writeSummary(store, bucket);
        bucket = undefined;
      }
      if (bucket === undefined) {
        bucket = {
          windowStart: ts,
          count: 0,
          dropped: 0,
          lastMeta: {
            via: event.via,
            ...(event.client !== undefined ? { client: event.client } : {}),
            ...(event.tokenId !== undefined ? { tokenId: event.tokenId } : {}),
          },
        };
        buckets.set(event.bucketKey, bucket);
      }
      bucket.lastMeta = {
        via: event.via,
        ...(event.client !== undefined ? { client: event.client } : {}),
        ...(event.tokenId !== undefined ? { tokenId: event.tokenId } : {}),
      };
      if (bucket.count >= maxPerMinute) {
        bucket.dropped += 1;
        return 'dropped';
      }
      bucket.count += 1;
      const client = sanitizeClientName(event.client);
      await writeSystemAudit(store, {
        kind: DENIED_AUDIT,
        deniedCode: event.deniedCode,
        ...(event.operation !== undefined ? { operation: event.operation } : {}),
        via: event.via,
        ...(client !== undefined ? { client } : {}),
        ...(event.tokenId !== undefined ? { tokenId: event.tokenId } : {}),
        at: new Date(ts).toISOString(),
      });
      return 'recorded';
    },

    async flush(store: Store): Promise<void> {
      for (const bucket of buckets.values()) {
        await writeSummary(store, bucket);
      }
    },
  };
}

/**
 * Records a creation (or, with `kind`, the adoption of a directory) in both audits. Two files cannot share a transaction, so the `audit_log` row
 * commits first in the receptionist's file and then one registry transaction runs `inRegistry`
 * (the caller's registry insert) and writes the `system_audit` row: the registry is the commit point.
 */
export async function recordReceptionistCreated(
  receptionist: Store,
  registry: Store,
  event: {
    receptionistId: string;
    actor: AuditActor;
    at?: string;
    kind?: 'receptionist_created' | 'receptionist_recovered';
  },
  inRegistry?: (tx: Store) => Promise<void>,
): Promise<void> {
  const at = event.at ?? new Date().toISOString();
  const kind = event.kind ?? 'receptionist_created';
  await receptionist.transaction((tx) =>
    writeAudit(tx, { kind, actor: event.actor, receptionistId: event.receptionistId, at }),
  );
  await registry.transaction(async (tx) => {
    if (inRegistry) await inRegistry(tx);
    await writeSystemAudit(tx, { kind, receptionistId: event.receptionistId, at });
  });
}
