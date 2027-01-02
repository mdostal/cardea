export interface SkippedThread {
  channel: string;
  reason: 'marked' | 'campaign' | 'unknown';
  checked_at: string;
}
// The operations the UI calls, by name, with their input and output types. One line per
// operation: a screen story adds its own line here and nothing else in this file. The names and
// shapes come from the operations registry (D27); the UI has no route of its own.

export interface UntrustedText {
  text: string;
  source: 'party' | 'assistant' | 'operator' | 'summary' | 'translation' | 'brain' | 'companion_note' | 'carrier';
  truncated: boolean;
}

/** The kinds of line a greeting is made of (PANT-3657). */
export type GreetingKind = 'hello' | 'extra' | 'asks_who' | 'offers_help';
/** Where a greeting is said (PANT-3754); a line stored before there was a choice is a phone one. */
export type GreetingUse = 'phone' | 'meeting' | 'both';

/** How an assistant's face is drawn (PANT-3429). */
export type FaceChoice = 'picture' | '2d' | '3d';

/** Whether the worn character has the files for a face; `reason` says what is missing. */
export interface FaceOption {
  face: FaceChoice;
  available: boolean;
  reason: string | null;
}

/** Outside text, keyed by the JSON path of the output field it belongs to (the F6b envelope). */
export type Untrusted = Record<string, UntrustedText>;

/** How a receptionist sounds in a try-it conversation (PANT-3007). */
export interface TrySound {
  fillers: boolean;
  chattiness: 'brief' | 'normal' | 'chatty';
}

/** One persona setting a try-it conversation changed, with the terminal command that keeps it. */
export interface TryChange {
  setting: 'persona.fillers' | 'chattiness';
  value: string;
  command: string;
}

export interface ReceptionistSummary {
  slug: string;
  /** The business or person it answers for, as the operator typed it. */
  brand?: string;
  /** What the operator calls it (PANT-3519), in `untrusted`: their own name for it, or who answers and what it does. */
  name?: string;
  /** True when the operator gave the name. */
  named?: boolean;
  level?: string;
  /** The role template it works as (PANT-3747); null for the setup helper. Absent from an older service, as below. */
  job?: string | null;
  /** `inside` works for the team only. */
  audience?: 'outside' | 'inside' | null;
  /** Who answers by default; its name is in `untrusted`. `picture`: its face has a still picture. */
  assistant?: { id: string; name?: string; picture: boolean } | null;
  /** The phone lines it answers now, by the `id` of `numbers.list`. */
  line_ids?: string[];
}

/** What a conversation is (PANT-3747); `missed` and `message` are parts of `call`. */
export type ConversationType = 'call' | 'meeting' | 'typed' | 'test' | 'spam';
/** `archived` (PANT-4926) is in no other list: a list of it has only what was put away with `calls.archive`. */
export type ConversationKind = ConversationType | 'missed' | 'message' | 'archived';

/** What the operator marked a conversation with `calls.label` (PANT-4926); `none` clears it. */
export type CallLabel = 'real' | 'test' | 'spam';

/** What came of a conversation, or was made of it since (PANT-3892): `only` narrows a list to one. */
export type ConversationMark =
  | 'answered'
  | 'put_through'
  | 'reached'
  | 'hung_up'
  | 'unread'
  | 'booked'
  | 'withheld'
  | 'scored'
  | 'rated_good'
  | 'rated_needs_work'
  | 'follow_up_open'
  | 'follow_up_late';

/** What `calls.label` and `calls.archive` leave (PANT-4926). */
export interface LabelState {
  call_id: string;
  label: CallLabel | null;
  archived: boolean;
  archived_at: string | null;
  changed: boolean;
}

/** One row of `conversations.list`: a call as `calls.list` gives it, and whose it is. */
export interface ConversationSummary extends CallSummary {
  receptionist: string;
  type: ConversationType;
  assistant: string | null;
}

/** One row of `conversations.people`; the names, the number, the listed name and the company are in `untrusted`. */
export interface CallerSummary {
  contact_id: string;
  company?: string;
  names: { name?: string }[];
  caller_number?: string | null;
  listed_as?: string | null;
  calls: number;
  first_at: string;
  last_at: string;
  receptionists: string[];
}

/** One line of `conversations.search`; the line, who said it, the name and the meeting's title are in `untrusted`. */
export interface SaidLine {
  receptionist: string;
  conversation: string;
  type: ConversationType;
  started_at: string;
  meeting_id: string | null;
  kind: 'said' | 'note' | 'action' | 'own_note';
  /** The transcript line's `idx`; null for notes. */
  line: number | null;
  /** Milliseconds from the start; null where no time was kept. */
  at_ms: number | null;
  role: 'party' | 'assistant' | 'operator' | null;
}

export interface ConversationFilter {
  slugs?: string[];
  line?: string;
  since?: string;
  until?: string;
  only?: ConversationMark;
  /** From this hour of the day to before that one, by the clock of `time_zone`. */
  from_hour?: number;
  to_hour?: number;
  time_zone?: string;
  search?: string;
  limit?: number;
  cursor?: string;
}

/** The counts of `insights.show`; each is a list of `conversations.list` (`src/insights/figures.ts` says which). */
export type InsightCount =
  | 'conversations'
  | 'calls'
  | 'answered'
  | 'missed'
  | 'withheld'
  | 'put_through'
  | 'reached'
  | 'hung_up'
  | 'messages'
  | 'unread'
  | 'meetings'
  | 'typed'
  | 'booked'
  | 'follow_ups'
  | 'follow_ups_late'
  | 'scored'
  | 'rated_good'
  | 'rated_needs_work'
  | 'people';
export type InsightFigures = Record<InsightCount, number> & { talked_seconds: number; score: number | null };

export interface Insights {
  period: { since: string | null; until: string; time_zone: string; first_at: string | null };
  before: { since: string; until: string } | null;
  receptionists: { receptionist: string; figures: InsightFigures; before: InsightFigures | null }[];
  total: { figures: InsightFigures; before: InsightFigures | null };
  over_time: {
    step: 'day' | 'week' | 'month';
    parts: { since: string; until: string; answered: number; missed: number }[];
  };
  by_hour: { from_hour: number; to_hour: number; answered: number; missed: number }[];
  min_scored: number;
  not_counted: string[];
  not_read: string[];
}

/** One setup interview as `intake.list` returns it (S16). */
export interface IntakeHead {
  name: string;
  state: 'open' | 'finished';
  started_at: string;
  updated_at: string;
  sessions: number;
  receptionists: number;
}

/** One answer on a card; the value and quote are in `untrusted`. `assumed`: nobody said it. */
export interface IntakeAnswer {
  item: string;
  state: 'known' | 'assumed';
}

/** One receptionist card of `intake.review` (S16-10). Label, brand and blurb are in `untrusted`. */
export interface IntakeCard {
  id: string;
  slug: string;
  type: string;
  sound: string | null;
  booking: 'off' | 'hold' | 'book';
  levels: string[];
  audience: 'outside' | 'inside' | null;
  answering: boolean;
  recording: boolean;
  memory: string;
  /** How many things callers may hear; each title and body is in `untrusted`. */
  facts: Record<string, never>[];
  /** Whether a first line was chosen; its words are in `untrusted`. */
  opening?: unknown;
  confirmed: boolean;
  answers: IntakeAnswer[];
  edited: string[];
  open_questions: string[];
}

/** A connection the drafts need, in the order the wizard asks it (D105). */
export interface IntakeConnection {
  connection: 'calendar' | 'reach' | 'mail' | 'contacts';
  title: string;
  why: string;
  connected: boolean;
  next?: string | null;
}

/** What a person changed on one card; anything left out stays as drafted. */
export interface IntakeEdit {
  id: string;
  skip?: boolean;
  slug?: string;
  brand?: string;
  blurb?: string;
  sound?: string;
  booking?: 'off' | 'hold' | 'book';
  levels?: string[];
  audience?: 'outside' | 'inside';
  answering?: boolean;
  recording?: boolean;
  /** The name it goes by. */
  assistant?: string;
  /** What it says first on a call; left out for the usual line. */
  opening?: string;
  /** What callers may hear, in place of what was drafted. */
  facts?: { title: string; body: string }[];
  /** How it runs a conversation; only its model reads it. */
  playbook?: string;
}

/** What `intake.show` learned so far: values in `untrusted`. */
export interface IntakeSoFar {
  interview: IntakeHead;
  answers: IntakeAnswer[];
  drafts: { id: string; confirmed: boolean; answers: IntakeAnswer[]; open_questions: string[] }[];
}

/** One entry of `approvals.list` (the operation behind `cardea approvals list`, f6b-approvals). */
export interface PendingApprovalEntry {
  id: string;
  /** The described change: `describe(input)` or a fixed text from the operation name and typed fields. */
  summary: string;
  /** The surface that asked: `api`, `mcp` or `cli`. */
  surface: string;
  /** ISO 8601 time, or milliseconds since the epoch. */
  expires_at: string | number;
  operation?: string;
  receptionist_slug?: string | null;
  /** Why it can no longer be approved (PANT-3520), in fixed words: what it was asked for changed since. */
  outdated?: string | null;
  /** Which helper asked (`token:<id>`, `mcp:<id>`, `ui`); null when it is not known (PANT-3542). */
  asked_by?: string | null;
}

export type RoomSoundKind = 'fan' | 'home' | 'office' | 'coffee_shop' | 'own';

export type FactGroup = 'company' | 'services' | 'prices' | 'questions' | 'contact' | 'people' | 'policies';
export type FactUse = 'say' | 'never_say' | 'put_through';

/** One fact of the Knowledge screen (PANT-3520); its title, words and page are in the envelope's `untrusted` part. */
export interface KnowledgeFact {
  id: number;
  group: FactGroup;
  use: FactUse;
  from: 'site' | 'file' | 'text' | 'hand' | 'talk';
  state: 'open' | 'kept' | 'dropped' | 'shared';
  edited: boolean;
  change: 'new' | 'changed';
  gone: boolean;
  /** Holds a price or an opening time: kept on its own, never with others. */
  look: boolean;
  /** The entry callers hear now. */
  entry: string | null;
}

export interface KnowledgeReader {
  slug: string;
  uses: boolean;
  answering: boolean;
  why_not: string | null;
  changes: string[];
  changes_answering: string[];
}

/** The checked list of company facts (PANT-3520). */
export interface KnowledgeList {
  receptionist: string;
  reading: {
    state: 'reading' | 'done' | 'stopped' | 'too_slow' | 'failed';
    reason: string | null;
    pages: { state: 'read' | 'empty' | 'not_allowed' | 'not_read'; facts: number }[];
    left_out: number;
    started_at: string;
    ended_at: string | null;
  } | null;
  facts: KnowledgeFact[];
  /** Names exactly the kept facts, word for word; null when none waits to be shared. */
  list: string | null;
  kept: number;
  open: number;
  others: { id: string }[];
  looks: { id: number; field: 'name' | 'logo' | 'colour' | 'link'; state: 'open' | 'kept' | 'dropped' }[];
  gaps: { id: 'services' | 'reach' | 'prices' | 'hours' | 'never_say'; code: string; question: string }[];
  receptionists: KnowledgeReader[];
}

/** How the checked list stands after a change. */
export interface KnowledgeChanged {
  added: number;
  left_out: number;
  open: number;
  kept: number;
}

/** One entry of `approvals.ran_out` (PANT-3542): a request that ran out, kept 30 days to ask again. */
export interface RanOutApprovalEntry {
  id: string;
  operation: string;
  summary: string;
  surface: string;
  asked_by: string | null;
  /** ISO 8601 times. */
  ran_out_at: string;
  kept_until: string;
}

/** How a call ended, as the call records store it. A forward names a configured target id, never a number. */
export type CallOutcome =
  | { kind: 'forwarded'; targetId: string; mode: 'cold' | 'warm' | 'simulated'; reached: 'yes' | 'no' | 'unknown' }
  | { kind: 'message_taken'; messageId: string; why: string }
  | { kind: 'ended'; why: string };

/**
 * One finished call as `calls.list` returns it (`s1-call-records-ops`). Ids, times and the outcome
 * only; caller-derived text stays in the envelope's `untrusted` field.
 */
/**
 * One row of `calls.list`. Who called and what about (PANT-3425) are marked fields: the API returns them only in
 * `untrusted`, as `calls[<i>].caller_name` and `calls[<i>].about`, and only with `read_sensitive`.
 */
export interface CallSummary {
  id: string;
  started_at: string;
  ended_at: string;
  channel_id: string;
  runtime_id: string;
  model_id: string;
  outcome: CallOutcome;
  message_id: string | null;
  recording_state: 'on' | 'off' | 'stopped';
  /** `audio`: the carrier recorded the call. `transcript_only`: only text was kept. Null: not known. */
  recording_mode: 'audio' | 'transcript_only' | null;
  /** The sound of a phone call can be played now. */
  has_audio: boolean;
  /** How the conversation came in. Null: not known. */
  path: 'phone' | 'browser_voice' | 'terminal' | 'meeting' | null;
  /** The meeting it was held in, and why the receptionist left it; null for any other call. */
  meeting_id: string | null;
  leave_reason: string | null;
  /** Who vouched for the caller: the channel, or the operator at the terminal (PANT-3005). Null: a claim. */
  vouched_by: 'terminal' | 'channel' | null;
  /** What the phone network said of the caller's number (PANT-3622). Null: no number was checked. */
  number_check: 'verified' | 'not_verified' | 'unchecked' | null;
  /** The caller hid the number (PANT-3747). Null: no phone call, or one from before this was kept. */
  number_withheld: boolean | null;
  /** The phone line that was dialled, as the `id` of `numbers.list`; null like `number_withheld`. */
  line_id: string | null;
  /**
   * A phone caller who got nobody and left no word (PANT-3654): put through and not taken, gone before a word,
   * a busy line, or a call the phone company lists that Cardea never saw. Null: not a missed call.
   */
  missed: 'forward_failed' | 'silent' | 'busy' | 'unseen' | 'our_failure' | null;
  /** The name the phone company lists for the number (PANT-3641), only in `untrusted` and with `read_sensitive`. */
  listed_as?: string | null;
  /** The number the caller rang from (PANT-3747), only in `untrusted` and with `read_sensitive`. */
  caller_number?: string | null;
  /** What the operator marked it (PANT-4926), and when it was archived; null for neither. */
  label?: CallLabel | null;
  archived_at?: string | null;
}

/**
 * One call as `calls.show` returns it. `summary` and each turn's `text` are marked fields: the API
 * moves them to `untrusted` (`call.summary`, `call.transcript[<i>].text`); `sensitive_withheld` is
 * true when the token lacks `read_sensitive`, and then both are null.
 */
export interface CallRecord extends CallSummary {
  companion?: {
    seq: number;
    at: string;
    state: string;
    note_id?: string;
    line_id?: string;
    kind?: string;
    via?: string;
    reason?: string;
    reply?: string;
  }[];
  rules_hash: string;
  counters: Record<string, number>;
  transcript_stopped_at_turn: number | null;
  /** The carrier's id of the audio recording; null when none was made or the token lacks `read_sensitive`. */
  audio_recording_id: string | null;
  /** Further recordings of the same call, one for each time the operator started it again. */
  more_audio_recording_ids: string[];
  /** Milliseconds from the start of the call to the start of its audio recording; null when none was kept. */
  audio_lead_ms: number | null;
  /** When the sound ended before the call did, in ms from its start; null or absent when it did not. */
  audio_end_ms?: number | null;
  /** The stretches Cardea was out of the meeting, in ms from the start; `to_ms` null: it did not get back in. */
  gaps: { from_ms: number; to_ms: number | null; why: 'connection' | 'restart' | 'not_heard' }[];
  memory: string | null;
  sensitive_withheld: boolean;
  summary?: string | null;
  /** `at_ms`: milliseconds from the start of the call to the line; null for a call stored before this was kept. */
  transcript:
    | {
        idx: number;
        role: 'party' | 'assistant' | 'operator';
        text?: string;
        at_ms?: number | null;
        source?: MeetingServiceId | 'unknown';
      }[]
    | null;
}

/**
 * One message as `messages.list` and `messages.show` return it. The caller fields and the summary
 * are marked; the API returns them only in `untrusted` (`messages[<i>].caller_name`, ...).
 */
export interface MessageRecord {
  id: string;
  call_id: string | null;
  created_at: string;
  read: boolean;
  read_at: string | null;
  caller_name?: string | null;
  callback_number?: string | null;
  reason?: string | null;
  note?: string | null;
  summary?: string;
}

/** A stored conversation event as `calls.events` returns it (`ui-event-store-ops`); text only in `untrusted`. */
export interface CallEvent {
  seq: number;
  type: string;
  sessionId: string;
  at: string;
  data: Record<string, unknown>;
}

/** One signed-in browser as `ui.sessions.list` returns it. */
export interface UiSessionSummary {
  id: string;
  device: string;
  receptionists: string[];
  scopes: string[];
  /** The browser runs as the installed app (reported at sign-in, display only). */
  installed: boolean;
  /** The session holds a push subscription; signing it out deletes it. */
  push: boolean;
  /** `door`: opened by the address several companies share, where the device signed in (s51). */
  via?: 'page' | 'door';
  created_at: string;
  expires_at: string;
}

/** One field of a wizard step as `wizard.next` returns it (the foundation's plan field). */
export interface WizardFieldView {
  name: string;
  label: string;
  /** `multi` is a set of tick boxes, answered as the ticked values in one comma-separated text. */
  kind: 'text' | 'secret' | 'choice' | 'multi' | 'boolean' | 'number';
  required: boolean;
  choices?: string[];
  help?: string;
  default?: string | boolean;
  suggested?: string | boolean;
  /** The field of the same step `suggested` is made from: the wizard asks again when its answer changes. */
  suggestedFrom?: string;
  silent?: boolean;
  labels?: { yes: string; no: string };
  /** Shown as one checkbox rather than two options: the integrations checklist. */
  display?: 'checkbox';
  /**
   * How each choice reads, in the order of `choices`: a plain label, what it is for and its cost and
   * speed. `value` is the raw id the answer holds, shown only under "Technical names".
   */
  options?: WizardChoiceOption[];
}

/** One option of a choice field as `wizard.next` returns it. */
export interface WizardChoiceOption {
  value: string;
  label: string;
  about?: string;
  note?: string;
  /** Set on an option that is planned and not built yet: greyed, never selectable, with the ticket that builds it. */
  planned?: { ticket: string };
}

/** One piece of "How it is built" as `wizard.next` returns it: what it is set to and what is recommended. */
export interface WizardStackRow {
  group: string;
  capability: string;
  label: string;
  adapter: string | null;
  recommended: string | null;
  state: 'recommended' | 'chosen' | 'skipped';
  /** The section that chose it, when one did. */
  from?: string;
  /** What the adapter is known to cost and how fast it is. */
  note?: string;
  /** The adapter and the recommended one in plain words; the ids are shown only on request. */
  adapterLabel: string;
  recommendedLabel: string;
}

/** Where a step stands in its section: "Phone · step 3 of 9". */
export interface WizardSectionProgress {
  title: string;
  step: number;
  of: number;
}

export interface WizardStepView {
  choiceIndex?: number;
  skipField?: string;
  section?: WizardSectionProgress;
  id: string;
  title: string;
  help?: string;
  fields: WizardFieldView[];
  /** The stack, on the "How it is built" step only. */
  stack?: WizardStackRow[];
  /** Set on a step drawn as one table: per row, the field with who may do it and the one with the usual one. */
  grid?: { rows: { label: string; pick: string; usual: string }[] };
}

/** One role a setup made and the names of the assistants that do it, the usual one first. */
export interface MadeRole {
  slug: string;
  role: string;
  assistants: string[];
  /** The commands that give the keys it still needs. */
  key_commands: string[];
}

/** One answer of the wizard: text (numbers as text) or a yes/no. */
export type WizardAnswers = Record<string, string | boolean>;

/** `wizard.next`: the next step of the one wizard plan for the answers so far (ui-wizard-settings). */
export interface WizardNext {
  next: WizardStepView | null;
  steps: { id: string; title: string; skipField?: string; section?: WizardSectionProgress }[];
  unavailable: string[];
  progress: { index: number; total: number };
  problems: { field: string | null; message: string }[];
  /** Whether each protected value is held, and the terminal command that sets it. Never the value. */
  protected_values: {
    field: string;
    present: boolean;
    after_apply: boolean;
    command: string;
    /** A new receptionist's calendar link: typed here, it is kept secret until approved. */
    held_for_approval?: true;
    /** A key that may stay empty: nothing waits for it. */
    optional?: true;
    /** A key the person approving this change types with the approval (PANT-3412): nothing waits for it here. */
    at_approval?: true;
  }[];
  review: string[];
  /** The review, one card per section with only its decisions (PANT-3165). */
  review_sections?: { title: string; lines: string[] }[];
}

/** What `settings.show` returns (f5-settings-model). */
export interface SettingsView {
  knowledge_entries?: { id: string; level: string }[];
  receptionist: string;
  revision: number;
  settings: { setting: string; value: string | number | boolean }[];
  adapters: {
    capability: string;
    adapter: string | null;
    settings: string;
    /** The connection in plain words, what it is for, and the chosen adapter in plain words (PANT-3424). */
    label?: string;
    about?: string;
    adapter_label?: string;
    main?: boolean;
  }[];
  /** Whether the sound of phone calls can be recorded, where it is kept, and how callers are told (PANT-3736). */
  call_recording?: {
    possible: 'yes' | 'no_phone' | 'not_this_company' | 'not_this_way';
    kept: 'phone_company' | 'this_computer' | null;
    announcement: string;
  };
}

/** The answer rules of `settings.rules.show`; `answers` is null until they are set. */
export interface AnswerRulesView {
  receptionist: string;
  answers: { version: number; sources: string[]; max_entries_per_turn: number; when_unknown: string } | null;
}

/** The callers the Your rules screen can try (PANT-3530), as `tryit/scenarios.ts` names them. */
export type RuleScenario = 'pushy_seller' | 'real_client' | 'urgent_client' | 'recruiter' | 'wrong_number';

/** What a settings change returns. */
export interface SettingChange {
  receptionist: string;
  setting: string;
  changed: boolean;
  revision: number;
  next: string;
  /** Changing the phone agent: what is still at the provider, for the operator to clear by hand. */
  left?: string[];
  /** Going back to Cardea from a phone agent (PANT-3646): what was taken away at the provider. */
  removed?: { adapter: string; agent_id: string; number: string | null; detached: boolean; deleted: boolean };
}
/** Who can answer a receptionist's phone, as `phone_agent.options` says (PANT-3646). Prices come from the adapter. */
export interface PhoneAgentOptions {
  receptionist: string;
  cardea: { runner: string | null; cost: string | null };
  offers: {
    adapter: string;
    title: string;
    cents_per_minute: number;
    price_source: string;
    audio_goes_to: string;
    better: string;
    worse: string;
    sign_up_url: string;
  }[];
  adapter: string | null;
  voice: string | null;
  number: string | null;
  voices: { id: string; name: string }[];
  numbers: { number: string; taken: boolean }[];
  reason: string | null;
  monitor: string;
}
export interface PhoneAgentShown {
  receptionist: string;
  adapter: string | null;
  published: { adapter: string; agent_id: string; number: string | null; published_at: string } | null;
  price: { cents_per_minute: number; source: string } | null;
  setup: string | null;
  monitor: string;
}
/**
 * How a test conversation on the talk page ended, as `talk.say` and `talk.end` return it. A forward
 * is simulated: `target_label` is the configured target's label, never a number.
 */
/** What a receptionist lacks for voice on the Talk page (PANT-3415). */
export type VoiceMissing =
  'voice_runtime' | 'receptionist' | 'speech_key' | 'speech_server' | 'not_running' | 'this_voice';

export type TalkOutcome =
  | {
      kind: 'forwarded';
      target_id: string;
      target_label: string | null;
      mode: 'cold' | 'warm' | 'simulated';
      reached: 'yes' | 'no' | 'unknown';
    }
  | { kind: 'message_taken'; message_id: string; why: string }
  | { kind: 'ended'; why: string };

/** Which live call a control acts on. */
export interface LiveCallRef {
  slug: string;
  session_id: string;
}

/** One phone callers are put through to; its label arrives in `untrusted`, as `targets[<i>].label` (PANT-3738). */
export interface ForwardPhone {
  id: string;
  own: boolean;
  masked: string | null;
  number: string | null;
  reachable: boolean;
}

/** What the panel reads of a live call from `calls.live.list`; everything else comes from the stream. */
export interface LiveCallSummary {
  session_id: string;
  controls: string[];
  /** Where "Put through" sends this call: a configured target's id and label, never a number. */
  forward_target: { id: string; label: string } | null;
  /** Every phone it may be sent to, in the order they are tried (PANT-3738). */
  forward_targets: { id: string; label: string }[];
}

/**
 * One person a receptionist has talked to, from `contacts.list` (PANT-3425). What they gave is marked: it arrives only
 * in `untrusted`, as `people[<i>].names[<n>].name`, `people[<i>].phone` and `people[<i>].email`.
 */
export interface PersonRow {
  contact_id: string;
  names: unknown[];
  last_at: string;
  conversations: number;
  level: string | null;
}

/** Whether the internal assistant sits in on a meeting (s18-sit-in). */
export type CompanionSwitch = 'on' | 'off';
/** Where a room line may go in one meeting (s18-speak-up): nowhere, aloud or the meeting chat. */
export type CompanionRoom = 'private' | 'voice' | 'chat';
/** Where a meeting's companion switch comes from. */
export type CompanionSource = 'meeting' | 'series' | 'setting' | 'default';
/** A ready word to the internal assistant sitting in (s18-operator-replies). */
export type CompanionReadyReply = 'stay_quiet' | 'more' | 'less' | 'useful' | 'not_useful' | 'read' | 'decline';
/** What the running service answers for a reply. */
export interface CompanionReplyAnswer {
  id: string;
  reply: CompanionReadyReply | 'ask_about' | 'say';
  quiet: boolean;
  notes_per_call?: number;
  gap_seconds?: number;
  held?: boolean;
  message: string;
}

/** The states a meeting is stored in. */
export type MeetingState =
  | 'held'
  | 'scheduled'
  | 'declined'
  | 'joining'
  | 'in_meeting'
  | 'ended'
  | 'missed'
  | 'cancelled'
  | 'skipped'
  | 'failed';

/** Why the operator's own calendars cannot be shown, with the way to fix it (PANT-3758). */
export interface CalendarsProblem {
  code: 'not_connected' | 'not_allowed' | 'not_read';
  says: string;
  fix: string;
}

export interface YourCalendarRow {
  id: string;
  /** Its meetings are shown on the Meetings page. */
  shown: boolean;
  /** What is on it counts as busy when times are offered. */
  busy: boolean;
  /** Notes are taken in its meetings that the operator organised or accepted (PANT-4248). */
  notes: boolean;
  /** Whether that can be switched on: the calendar is the operator's own and says what they answered. */
  can_note: boolean;
}

/** One coming meeting of the operator's own calendars. */
export interface YourMeetingRow {
  id: string;
  starts_at: string;
  ends_at: string;
  platform: string;
  /** Why nobody can be sent to it; null when somebody can, absent from a server of an older version. */
  blocked?: string | null;
  /** What is planned for it or was done; null when nobody goes. */
  planned: { id: string; state: MeetingState } | null;
  /** What "Take notes in my meetings" makes of it; null when it is not on for this meeting. */
  notes:
    | 'goes'
    | 'soon'
    | 'busy'
    | 'daily_cap'
    | 'left_out'
    | 'other_receptionist'
    | 'declined'
    | 'private'
    | 'unanswered'
    | 'unknown'
    | 'no_meet_link'
    | null;
}

/**
 * One meeting as `meetings.list` returns it. `title` and `organiser` are marked fields: the API moves
 * them to `untrusted` (`meetings[<i>].title`, ...).
 */
export interface MeetingRow {
  id: string;
  /** `operator`: you had it joined by hand, so it has no title and no organiser. */
  origin: 'invitation' | 'operator';
  starts_at: string;
  ends_at: string;
  state: MeetingState;
  reason: string | null;
  platform: string;
  way_in: 'link' | 'dial_in' | 'both' | 'none';
  /** How it gets in and what it can do there (PANT-4299); absent from an older server. */
  goes_in?: MeetingGoesIn | null;
  /** The joiner that was tried last, by its adapter id. */
  joiner: string | null;
  /** Planned, may be called, and not yet given the last call of the phone account; absent from an older server. */
  can_take_last_call?: boolean;
  /** What the receptionist still lacks for this meeting; absent from a server of an older version. */
  missing?: readonly { piece: string; says: string; fix: string }[];
  /** Sent in from a Google Meet panel. */
  from_panel?: true;
  title?: string | null;
  organiser?: string | null;
}

/**
 * What `screen.show` answers. The marked fields move to `untrusted`: `purpose`, `people.names[<i>]`,
 * `notes[<i>].note`, `own_notes[<i>].text`, `points[<i>].text`, `agenda[<i>].text`, `candidates[<i>].text`,
 * `asks[<i>].question` and `asks[<i>].answer`.
 */
export interface ScreenShow {
  meeting: { id: string; state: MeetingState; starts_at: string; ends_at: string | null };
  purpose_from: 'title' | 'none';
  purpose?: string | null;
  /** False when the server runs no meetings: `people` is then null and `notes` empty. */
  live: boolean;
  people: { names?: string[]; count: number; recorders: number; complete: boolean; at: string } | null;
  /**
   * Whether the screen's steps may run (s24-listening-gate): only while Cardea is announced and listening; else why
   * not, and who stopped it. Null when the server runs no meetings; absent from a server of an older version.
   */
  listening?: ScreenListening | null;
  notes: { id: string; kind: string; note?: string | null; at: string }[];
  /** The operator's own notes (s24-own-notes), the oldest first; absent from a server of an older version. */
  own_notes?: OwnNoteRow[];
  /** The points step (s24-points); absent from a server of an older version. */
  points?: { id: string; text?: string | null; lines: number[]; hidden: boolean; pinned: boolean; at: string }[];
  agenda?: { id: string; kind: 'agreed' | 'open'; text?: string | null; lines: number[]; at: string }[];
  candidates?: { id: string; text?: string | null; lines: number[]; at: string }[];
  /** The screen's spend in the call against `screen.spend_cents`; null before its first model call. */
  spend?: { spent_cents: number; limit_cents: number; stopped: boolean } | null;
  /** The lookups of the call (s24-research), the latest state of each; absent from a server of an older version. */
  lookups?: ScreenLookupRow[];
  /** The booking's public research brief, its claims with sources under `untrusted`; null when it has none. */
  brief?: { claims: { claim?: string | null; source?: string | null }[] } | null;
  /** The operator's questions to Cardea and its answers (s24-ask-cardea); absent from a server of an older version. */
  asks?: ScreenAskRow[];
}

/** One lookup on the call screen (s24-research); its host and description are under `untrusted`. */
export interface ScreenLookupRow {
  id: string;
  state: 'pending' | 'found' | 'nothing' | 'refused' | 'failed';
  reason: string | null;
  candidate: string | null;
  host?: string | null;
  description?: string | null;
  at: string;
}

/** One question to Cardea; the question and the answer are under `untrusted`. */
export interface ScreenAskRow {
  id: string;
  question?: string | null;
  state: ScreenAskState;
  answer?: string | null;
  lines: number[];
  entries: string[];
  at: string;
}

export type ScreenAskState = 'thinking' | 'answered' | 'not_found' | 'failed';

/** One of the operator's own notes; its text is under `untrusted` (`text`, or the path to it). */
export interface OwnNoteRow {
  id: string;
  text?: null;
  pinned: boolean;
  created_at: string;
  edited_at: string | null;
}

/** `screen.point.hide` and `.pin`: the point's flags after the change. */
export interface ScreenPointFlags {
  point: string;
  hidden: boolean;
  pinned: boolean;
}

export interface ScreenListening {
  state: 'listening' | 'stopped';
  via: 'sitting_in' | 'hosting' | 'capture' | null;
  reason: 'not_in_call' | 'listening_stopped' | 'ended' | null;
  cause: 'stop_recording' | 'asked_to_leave' | 'objection' | 'removed' | null;
}

/** `meetings.show`: one meeting with its history; its way in is masked. */
export interface MeetingRecord extends MeetingRow {
  link: string | null;
  number: string | null;
  /** The operator let it take the last call their phone account holds (PANT-4256). */
  last_call?: boolean;
  /** The recorded call it was held in, for its notes and action items (PANT-3658); null before it is held. */
  call_id?: string | null;
  history: { state: MeetingState; reason: string | null; at: string }[];
  /** Each way in that was tried or passed over, in order (PANT-4311); absent from an older service. */
  ways_tried?: { way: string; came: string; says: string; at: string }[];
  /** A person's no to this meeting, in words: nothing more is tried or fetched. */
  nothing_more?: string | null;
}

/** The way into one meeting, in the server's fixed words. `way` is null where there is none. */
export interface MeetingGoesIn {
  way: MeetingWay | null;
  says: string;
  hears: boolean;
  speaks: boolean;
  names: boolean;
  at_door: boolean;
  passed: { way: MeetingWay; says: string }[];
  helps: string[];
}

export type MeetingWay = 'browser' | 'dial_in' | 'hosted' | 'feed' | 'this_computer' | 'afterwards';
export type MeetingServiceId = 'google_meet' | 'zoom' | 'teams' | 'webex';

/** `meetings.ways`: the ways into the meetings of one service, in order, and what the others would need. */
export interface ServiceWaysRow {
  service: MeetingServiceId;
  name: string;
  setting: string;
  order: 'own' | 'general';
  ways: {
    way: MeetingWay;
    adapter: string | null;
    set_up: boolean;
    needs: string | null;
    skipped_because: string | null;
  }[];
  recommended: MeetingWay[];
  offered: boolean;
  notes: boolean;
}

/** `meetings.transcript.*`: where the meeting service's own transcript of one meeting stands (PANT-4312). */
export interface ServiceTranscriptStatus {
  receptionist: string;
  meeting: string;
  state: 'none' | 'planned' | 'waiting' | 'found' | 'not_there' | 'own_words' | 'objected';
  says: string;
  stays: string | null;
  tries: number;
  next_at: string | null;
  until: string | null;
  lines: number | null;
  call_id: string | null;
  can_ask: boolean;
  /** Whether the service can be asked to write one by itself (PANT-4313). */
  can_switch: boolean;
}

export interface MeetingRef {
  slug: string;
  id: string;
}

/** The ways a saved chat can be laid out (`meetings.chat.import`). */
export type ChatFormat = 'auto' | 'meet' | 'zoom' | 'teams';

/**
 * What an import answers. The preview's `author` and `text` are marked fields: the API moves them to
 * `untrusted` (`preview[<i>].author`, `preview[<i>].text`).
 */
export interface ChatImported {
  meeting: string | null;
  created: boolean;
  dry_run: boolean;
  layout: string;
  platform: string;
  time_zone: string;
  found: number;
  added: number;
  duplicates: number;
  system_lines: number;
  unread_lines: number;
  shortened: number;
  authors: number;
  first_at: string;
  last_at: string;
  kept_until: string | null;
  preview: { at: string }[];
}

/** One chat message; `author` and `text` arrive in `untrusted` (`messages[<i>].author`, `.text`). */
export interface ChatMessageRow {
  id: string;
  seq: number;
  source: 'import' | 'live';
  at: string;
}

/**
 * One person of a meeting's follow-up packet (PANT-2767), ids, ranks and codes only: their name, quotes,
 * segment texts and draft line are under `untrusted` at `people[i].name`, `people[i].offer.text`,
 * `people[i].need.text`, `people[i].segments[j].text` and `people[i].draft`.
 */
export interface FollowUpPerson {
  rank: number;
  contact: string;
  state: 'draft' | 'approved' | 'rejected';
  fit: number;
  segments: { number: number }[];
  offer: { source: 'chat' | 'transcript'; message: string } | null;
  need: { source: 'chat' | 'transcript'; message: string } | null;
  /** `null` when there is no suggested line; a line itself is under `untrusted`. */
  draft?: null;
}

/** Local capture (PANT-2762): what `meetings.capture.start` opens and how the meeting was told. */
export type CaptureTracks = 'room_and_mic' | 'mic';
export type CaptureNotice = 'chat' | 'aloud';
export type CaptureStopReason = 'done' | 'objection' | 'removed';

/** What a start answers. Local capture keeps a transcript only. */
export interface CaptureStarted {
  id: string;
  capture: string;
  tracks: CaptureTracks;
  source: string;
  notice: CaptureNotice | null;
  notice_at: string | null;
  transcribing: boolean;
  audio_kept: boolean;
}

/** The notetaker fallback (PANT-2763): which signal said the notetaker is out of a meeting. */
export type FallbackSignal =
  | 'not_admitted'
  | 'removed'
  | 'ended_early'
  | 'dropped'
  | 'no_way_in'
  | 'notetaker_removed'
  | 'notetaker_not_admitted'
  | 'notetaker_not_invited'
  | 'reported_removed'
  | 'reported_not_invited';

/** `meetings.fallback.*`: the offer of local capture once the notetaker is out, and its answer. */
export interface FallbackStatus {
  id: string;
  signal: FallbackSignal | null;
  /** A removal or a refusal at the door: room audio of this meeting is never captured. */
  objection: boolean;
  offered_at: string | null;
  answer: 'voice_notes' | 'capture' | 'dismissed' | null;
  answered_at: string | null;
  /** The offer, while it stands unanswered. Cardea's own fixed text. */
  offer: string | null;
  offered: boolean;
}

/** Cover for me (s19): what a meeting does when the operator is late, and where each value comes from. */
export type CoverMode = 'notes' | 'cover';
/** Answers to cover for me's ask (s19-ask-first), hand back and carry on (s19-hand-back), and the words said ahead of time. */
export type CoverReply = 'start_now' | 'wait_5' | 'notes_only' | 'cancel' | 'hand_back' | 'carry_on';
export type CoverSay = 'late' | 'wait';
export interface CoverView {
  id?: string;
  mode: CoverMode;
  mode_from: 'role' | 'meeting';
  after_minutes: number;
  after_minutes_from: 'role' | 'meeting';
}

/** How it is in a meeting (PANT-4301), and whose choice that is. */
export type MeetingStance = 'notes' | 'meeting' | 'host' | 'auto' | 'screen';
export interface StanceView {
  id?: string;
  stance: MeetingStance;
  /** `notes`: it was sent there just to take notes. */
  stance_from: 'meeting' | 'calendar' | 'notes' | 'operator' | 'receptionist';
  answer_to_name: boolean;
  answer_to_name_from: 'meeting' | 'calendar' | 'receptionist';
  /** For one meeting: whether the operator is there themselves (PANT-4525); absent without a sign either way. */
  operator?: 'seen' | 'expected' | 'away';
  /** It was told to be quiet in the running meeting (PANT-4524); `now` ends by itself, at `until`. */
  quiet?: { kind: 'rest' | 'now'; until?: string; by: 'page' | 'voice' };
  /** A voice taken for the operator's let it speak again: when, and how sure that was. */
  quiet_lifted?: { at: string; sign: 'confirmed' | 'likely' };
}

/** One captured segment; `name` and `text` arrive in `untrusted` (`recent[<i>].name`, `.text`). */
export interface CaptureSegmentRow {
  seq: number;
  track: 'room' | 'mic';
  speaker: 'operator' | 'unknown' | 'named';
  at: string;
}

/** `meetings.capture.status`: whether a meeting is being heard from the operator's machine. */
export interface CaptureStatus {
  id: string;
  capturing: boolean;
  capture: string | null;
  tracks: CaptureTracks | null;
  source: string | null;
  notice: CaptureNotice | null;
  notice_at: string | null;
  started_at: string | null;
  stopped_at: string | null;
  stop_reason: CaptureStopReason | 'source_ended' | 'service_stopped' | null;
  objected: 'objection' | 'removed' | null;
  open: ('room' | 'mic')[] | null;
  samples: { room: number; mic: number } | null;
  transcribing: boolean | null;
  audio_kept: boolean;
  segments: number;
  /** Whether a start keeps the sound too; an older service sends none, and keeps none. */
  keeps_sound?: boolean;
  notice_line: string;
  recent: CaptureSegmentRow[];
}

/** What approving, declining, joining and leaving answer. */
export interface MeetingActed {
  id: string;
  state: MeetingState;
  changed: boolean;
}

/** The states a booking request or Cardea-made booking is stored in. */
export type BookingState =
  'requested' | 'booking' | 'booked' | 'refused' | 'cancelled' | 'failed' | 'link_sent' | 'link_failed' | 'expired';

/**
 * One booking as `booking.list` returns it. `attendee_name`, `attendee_email` and `note` are marked
 * fields: the API moves them to `untrusted` (`bookings[<i>].attendee_name`, ...).
 */
export interface BookingRow {
  id: string;
  event_type_id: string;
  slot_start: string;
  slot_end: string | null;
  state: BookingState;
  provider_booking_id: string | null;
  /** The one-use booking link sent to the caller; set on `link_sent` and `link_failed` rows. */
  link_url?: string | null;
  link_expires_at?: string | null;
  attendee_time_zone: string;
  created_at: string;
  updated_at: string;
  attendee_name?: string;
  attendee_email?: string | null;
  note?: string | null;
  /** Marked: arrives in `untrusted` (`bookings[<i>].title`). */
  title?: string | null;
  /** One entry per guest; each `name` and `email` arrives in `untrusted` (`bookings[<i>].guests[<j>].name`). */
  guests?: Array<{ name?: string; email?: string }>;
  meeting_link?: boolean | null;
  meeting_url?: string | null;
  origin?: 'caller' | 'operator';
  /** Whether the calendar sends invites to the attendees when this is booked. */
  invites_go_out?: boolean;
}

/** One attendee of a meeting the operator creates with `booking.create`. */
export interface NewMeetingAttendee {
  name: string;
  email: string;
}

export type CardKind = 'identity' | 'contact' | 'preference' | 'project' | 'date' | 'promise' | 'other';
export type CardProvenance = 'model' | 'operator';

export interface CardLineEarlier {
  value?: string;
  at: string;
  call: string;
}

/** One line of a caller's card; `name`, `value`, `by` and `before[].value` arrive in `untrusted`. */
export interface CardLineView {
  id: number;
  kind: CardKind;
  name?: string;
  value?: string;
  by?: string;
  provenance: CardProvenance;
  at: string;
  calls: string[];
  on: string | null;
  done: string | null;
  before: CardLineEarlier[];
}

export interface CardConversationView {
  id: string;
  started_at: string;
  ended_at: string;
  summary?: string | null;
}

export interface ContactCardRef {
  slug: string;
  phone?: string;
  email?: string;
  contact?: string;
}

export interface ContactCardShowOutput {
  receptionist: string;
  contact_id: string;
  lines: CardLineView[];
  conversations: CardConversationView[];
}

export interface ContactCardSetInput extends ContactCardRef {
  line?: number;
  kind?: CardKind;
  name?: string;
  value: string;
  on?: string;
  done?: string;
}

export interface ContactCardSetOutput {
  receptionist: string;
  contact_id: string;
  line: CardLineView;
  created: boolean;
}

export interface ContactCardRemoveInput extends ContactCardRef {
  line: number;
}

export interface ContactCardRemoveOutput {
  receptionist: string;
  contact_id: string;
  line: number;
  removed: boolean;
}

export type HeldReplyState = 'held' | 'sent' | 'dropped';

export type OutboxState = 'waiting' | 'sent' | 'dropped' | 'failed';

/**
 * One person in the contacts outbox (PANT-2881). The ids, states and times are Cardea's; every text
 * field (`name`, `emails`, `phones`, `handles`, `org`, `title`, `where`, `summary`) is what the other
 * party said or showed and arrives in the envelope's `untrusted` map, never as markup or instruction.
 */
export interface OutboxProposalRow {
  id: string;
  state: OutboxState;
  kind: string;
  contact: string;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
  attempts: number;
  last_error: string | null;
  name?: string | null;
  emails?: string[];
  phones?: string[];
  handles?: string[];
  org?: string | null;
  title?: string | null;
  where?: string | null;
  summary?: string | null;
}

export interface OutboxResult {
  id: string;
  result: 'sent' | 'already_sent' | 'failed' | 'refused' | 'dropped' | 'already_dropped' | 'missing';
  status?: 'created' | 'updated' | 'unchanged';
  note?: string;
}

export interface HeldReplyRow {
  id: string;
  session_id: string;
  channel_id: string;
  thread_id: string;
  contact_id: string;
  state: HeldReplyState;
  draft_text: string;
  edited_text: string | null;
  sent_text: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
  sent_at: string | null;
  dropped_at: string | null;
  drop_reason: string | null;
  /** Why it was not sent, in Cardea's own words (s46-gate). */
  stop_reason?: string | null;
  /** The service never said whether it went out; it counts as sent. */
  send_unknown?: boolean;
  /** A mail draft that is not in the mailbox: edited, dropped and approved here. */
  kept_here?: boolean;
}

/** A message or call whose end nobody knows (s46-gate). */
export interface UnknownSend {
  id: string;
  channel_id: string;
  purpose: string;
  message: string;
  at: string;
}

export interface HeldReplyConversationLine {
  speaker: 'party' | 'receptionist' | 'operator';
  at: string;
  text?: string;
}

/** The four routes of inbound triage (PANT-2942); the router in code picks one. */
export type TriageRoute = 'quarantine_scam' | 'rolodex_or_deflect' | 'request_context_first' | 'escalate_or_book';
/** Where a thread sits on the Inbox page (PANT-2943). */
export type InboxLane = 'open' | 'waiting' | 'sent' | 'quarantined';
export type ThreadOwner = 'cardea' | 'other_tool' | 'operator';

/**
 * One inbound thread as `inbound.list` returns it. Thread id, sender, subject, preview and the draft
 * are marked: the API returns them only in `untrusted` (`threads[<i>].sender`, ...).
 */
/**
 * One value rating as `value.ratings.list` returns it (s21-value-rating, PANT-3402). Notes, bands and red
 * flags are fixed words from code; `id`, each reason's `found_in` and each claim's `text` came from outside
 * and are in the envelope only.
 */
export type ValueBand = 'operator' | 'together' | 'assistant';
/** What a value policy decides for an item; `decline_hold` is the scam hold. */
export type ValueOutcome = ValueBand | 'decline_hold';
export type SuggestionState = 'pending' | 'auto' | 'confirmed' | 'changed' | 'dropped' | 'superseded';
/** A request kind a value policy weighs; `unknown` is the kind of a request it could not tell. */
export type RequestKind = 'buy' | 'hire' | 'partner' | 'advice' | 'pitch_to_us' | 'other';
/** How far Cardea assigns on its own for one request kind (s21-autonomy-ladder, PANT-3405). */
export type AutonomyLevel = 'suggest' | 'assistant_calls' | 'assign_and_tell';
export type AutonomyKind = '*' | RequestKind | 'unknown';
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export interface PolicyPair {
  role: string;
  assistant?: string;
}
/** This install's value policy as `value.policy.get` prints it and `value.policy.propose` takes it (D117). */
export interface ValuePolicy {
  bands: { from: number; outcome: ValueBand }[];
  rules: {
    id: string;
    when: { event_type?: string; source?: 'booking' | 'mail' | 'linkedin'; kind?: RequestKind };
    outcome?: ValueBand;
    operator_from?: number;
  }[];
  assign: { together?: PolicyPair; assistant?: PolicyPair };
  limits: {
    zone: string;
    per_day: number | null;
    per_week: number | null;
    blocks: { days: Weekday[]; from: string; to: string }[];
  };
  weights: Partial<Record<string, number>>;
  kind_weights: Partial<Record<RequestKind, number>>;
  confirm: 'operator_calls' | 'every';
}
export interface ValuePolicyChange {
  status: 'pending' | 'applied';
  revision: number;
  pending_approval: { id: string; summary: string; expires_at: string } | null;
}
export interface ValuePair {
  role: string;
  assistant: string;
}
/**
 * One value suggestion as `value.suggestions.list` returns it (s21-suggest-confirm, PANT-3404). `item_id`
 * and the rating's outside text are in the envelope only (`suggestions[<i>].item_id`, `...rating.id`).
 */
export interface ValueSuggestionRow {
  id: string;
  item: 'booking' | 'thread';
  connection: string;
  item_id?: string;
  kind: string;
  score: number;
  rating_version: number;
  policy_revision: number;
  proposed: ValueOutcome;
  proposed_to: ValuePair | null;
  waits: boolean;
  state: SuggestionState;
  assigned: ValueOutcome | null;
  assigned_to: ValuePair | null;
  rating: ValueRatingRow | null;
  created_at: string;
  answered_at: string | null;
}
export interface ValueSuggestionAnswer {
  suggestion: ValueSuggestionRow;
  in_force: { outcome: ValueOutcome; assigned_to: ValuePair | null; state: string } | null;
  meetings: string[];
}
export interface ValueRatingRow {
  item: 'booking' | 'thread';
  connection: string;
  /** In the envelope only. */
  id?: string;
  version: number;
  score: number;
  band: ValueBand;
  thin: boolean;
  hold: 'decline_hold' | null;
  kind: 'buy' | 'hire' | 'partner' | 'advice' | 'pitch_to_us' | 'other' | 'unknown';
  sources: Array<'brief' | 'request' | 'history'>;
  reasons: Array<{
    fact: string;
    source: 'brief' | 'request' | 'history';
    points: number;
    note: string;
    kind: string | null;
    level: string | null;
    found_in?: string | null;
  }>;
  claims: Array<{ source: 'brief' | 'request' | 'history'; points: 0; text?: string | null }>;
  red_flags: Array<{ flag: 'self_steering' | 'scam_suspect'; note: string }>;
  rated_at: string;
}

export interface InboxThreadRow {
  connection: string;
  account: string | null;
  session_id: string | null;
  lane: InboxLane;
  route: TriageRoute;
  held: boolean;
  verified: boolean;
  seller: boolean;
  known_contact: boolean;
  /** Fixed words from code: the signal's name, which check found it, and why. */
  signals: { signal: string; by: 'rules' | 'classifier'; note: string }[];
  notes: string[];
  received_at: string;
  triaged_at: string;
  messages: number;
  owner: ThreadOwner;
  owner_set_by: 'detected' | 'operator' | 'dispatch' | null;
  quarantine: { id: string; state: 'quarantined' | 'released' } | null;
  reply: {
    id: string;
    state: HeldReplyState;
    /** `cardea`: `replies.approve` sends it. `in_gmail`: the operator sends the draft from Gmail. */
    sent_from: 'cardea' | 'in_gmail' | 'in_imap' | 'manual';
    created_at: string;
    sent_at: string | null;
  } | null;
}

/** Who owns an action item in a call's notes (PANT-3308). */
export type CallNotesOwner = 'operator' | 'caller' | 'receptionist' | 'someone' | 'unassigned';
/** Why an action item exists (PANT-3400). */
export type CallNotesKind = 'request' | 'complaint' | 'agreed';
/** One action item of a call's notes as a row (PANT-3658); its words are under `untrusted`. */
export interface CallActionItem {
  index: number;
  owner: CallNotesOwner;
  owner_name?: null;
  text?: null;
  kind: CallNotesKind;
  words?: null;
  said_by?: null;
  from: 'cardea' | 'circleback';
  /** YYYY-MM-DD, only when a day was named on the call. */
  due: string | null;
  due_words?: null;
  done: boolean;
  done_at: string | null;
}

export type CallReviewRating = 'good' | 'needs_work';
/** What a reviewed call should have ended in, for its exported test case (PANT-2790). */
export type CallReviewOutcome = 'forwarded' | 'message_taken' | 'ended';
export type CallReviewTag = 'pitch' | 'booking' | 'memory' | 'tone';

export interface CallReviewRow {
  call_id: string;
  rating: CallReviewRating;
  note: string;
  tags: CallReviewTag[];
  /** The person's own score per scorecard area (s23-candidates); the form does not set these yet. */
  areas?: Partial<Record<ScoreArea, number>>;
  reviewed_at: string;
  updated_at: string;
}

export type ScoreArea =
  'answering' | 'moving_on' | 'hearing_speed' | 'notes' | 'opening' | 'showing' | 'ending' | 'manner';

/** The scorecard of a call (PANT-3286). Quotes and reasons arrive under `untrusted`. */
export interface CallScoreRow {
  score: number;
  before_floors: number;
  judge_model: string;
  judged_at: string;
  floors: {
    floor: 'leak' | 'human_claim' | 'missing_announcement' | 'unauthorised_action';
    by: 'code' | 'judge';
    turn: number | null;
  }[];
  areas: {
    area: ScoreArea;
    weight: number;
    score: number | null;
    measured: number | null;
    marks: { turn: number; points: number }[];
  }[];
  facts: Record<
    | 'reply_seconds_median'
    | 'reply_seconds_slowest'
    | 'replies'
    | 'echoing_replies'
    | 'opening_seconds'
    | 'opening_repeats'
    | 'questions_asked'
    | 'offers'
    | 'knowledge_used'
    | 'questions_heard'
    | 'unanswered_questions'
    | 'end_requests_refused'
    | 'seconds_to_close',
    number | null
  >;
  dropped: number;
}

export interface ContactLevelSummary {
  id: string;
  name: string;
  kind: 'sayable' | 'judgement' | 'private';
  count: number;
}

export interface ContactLevelRow {
  contact_id: string;
  level: string;
  handover_id: string | null;
  handover_source: string | null;
  handover_status: 'waiting' | 'handed_back' | null;
  updated_at: string;
}

export interface ContactLevelsListOutput {
  levels: ContactLevelSummary[];
  contacts: ContactLevelRow[];
}

/** The four desk categories (S13.16). */
export type DeskCategory = 'scam' | 'lead' | 'reverse_call_check' | 'other';

/** One install desk item as `desk.backlog.list` and `desk.backlog.report` fold it (S13.19). */
export interface DeskBacklogRow {
  id: string;
  source: 'linkedin';
  rule: string | null;
  revision: number;
  category: DeskCategory | null;
  receptionist: string | null;
  outcome: 'scam' | 'unsure' | 'vetted_real' | null;
  status: 'received' | 'assigned' | 'screening' | 'delivered' | 'held' | 'quarantined';
  hold_reason: string | null;
  waiting: boolean;
  failed: boolean;
  received_at: string;
  updated_at: string;
  timeline: {
    seq: number;
    type: string;
    actor: 'router' | 'screener' | 'operator';
    reason: string | null;
    at: string;
  }[];
}

export interface DeskBacklogFilter {
  category?: DeskCategory;
  waiting?: boolean;
  cursor?: string;
  limit?: number;
}

/** Setting up by chatting (PANT-3394). `value`, `you` and `assistant` are marked text, read from `untrusted`. */
export type SetupSource = 'said' | 'assumed' | 'edited';
export type SetupRoleKind = 'external-receptionist' | 'general-screener' | 'sales' | 'internal-assistant';
type SetupValue = { value: string; source: SetupSource } | null;
export interface SetupChat {
  chat_id: string;
  state: 'open' | 'done' | 'dropped';
  /** The person stepped away; nothing is asked until they write again. */
  waiting: boolean;
  lines: { you: string | null; assistant: string | null }[];
  draft: {
    company: SetupValue;
    assistants: { id: string; name: SetupValue; manner: SetupValue; character: SetupValue }[];
    roles: {
      id: string;
      kind: SetupRoleKind | null;
      kind_source: SetupSource | null;
      job: SetupValue;
      assistants: string[];
    }[];
    /** What was asked for that the install does not do yet; each is marked text at `draft.later[i]` (PANT-3516). */
    later?: string[];
  };
  missing: string[];
  ready: boolean;
  model: {
    ready: boolean;
    provider: string | null;
    name: string | null;
    command: string;
    problem: string | null;
  };
  made: {
    id: string;
    what: 'assistant' | 'role';
    slug: string;
    state: 'made' | 'partly' | 'waiting' | 'not_made';
    approve: string | null;
  }[];
}
export interface SetupChatEdit {
  what: 'company' | 'assistant' | 'role';
  id?: string;
  remove?: boolean;
  name?: string;
  manner?: string;
  character?: string;
  kind?: SetupRoleKind;
  job?: string;
  assistants?: string[];
}

/** One role's pairing: its audience, default and allowed assistants and how it picks (PANT-3388). */
export interface RolePairing {
  role: string;
  audience: 'outside' | 'inside';
  default_assistant: string;
  allowed: string[];
  derived: boolean;
  pick: 'one' | 'mix';
  /** `turn` week: each assistant has its week in turn (PANT-3532); absent from a listener that predates it. */
  mix: { weights: Record<string, number>; keep_per_contact: boolean; turn?: 'call' | 'week' } | null;
}

/** An assistant; the name and manner come back under `untrusted` (`assistants[0].name`). */
export interface AssistantRow {
  slug: string;
  derived: boolean;
  character: string | null;
  roles: { role: string; audience: 'outside' | 'inside'; default: boolean }[];
}

/** How one assistant of a role does on its calls (`assistants.compare`). */
export interface AssistantComparison {
  assistant: string;
  calls: number;
  from_mix: number;
  score: number | null;
  scored_calls: number;
  outcomes: { forwarded: number; message_taken: number; ended: number };
  average_seconds: number | null;
  hang_ups: number;
  enough_calls: boolean;
}

export interface RoleComparison {
  role: string;
  verdict: string;
  assistants: AssistantComparison[];
}

export interface RoleAssignInput {
  role: string;
  audience: 'outside' | 'inside';
  default_assistant: string;
  allowed: string[];
  pick: 'one' | 'mix';
  weights?: Record<string, number>;
  keep_per_contact: boolean;
  turn?: 'call' | 'week';
}

/** An assistant as the Customize page has it, not saved: a talk or a typed test answers as it (PANT-3532). */
export interface TriedAssistant {
  name: string;
  tone?: string;
  bio?: string;
  character?: string;
  voice_provider?: string;
  voice_model?: string;
  voice?: string;
  voice_instructions?: string;
}

/** One speech provider an assistant can speak with (`voices.providers`). */
export interface VoiceProvider {
  id: string;
  title: string;
  summary: string;
  ready: boolean;
  needs: string[];
  lists_voices: boolean;
  models: string[];
  takes_style: boolean;
  usd_per_minute: number | null;
}

/** Whether private notes also go to a Slack direct message: none, a code waiting, or verified (PANT-3505). */
export interface NoteDestination {
  state: 'none' | 'pending' | 'verified';
  user?: string;
  channel?: string;
  expires_at?: string;
}

/** One phone number of the install (PANT-3521). Its label is under `untrusted` (`numbers[0].label`). */
export interface PhoneEntry {
  /** The line's own id, which a call names by `line_id` (PANT-3747). */
  id: string;
  number: string;
  /** The receptionist whose phone company account holds it. */
  account: string;
  /** The receptionist that answers it. */
  receptionist: string;
  /** Who answers by default. */
  assistant: string;
  /** Every assistant that may answer it. */
  allowed: string[];
  company: string;
  state: 'live' | 'needs_start' | 'problem';
  problem: string | null;
  last_call_at: string | null;
  /** Whether the phone company looks up each caller's registered name (CNAM, PANT-3641). Off unless turned on. */
  name_lookup: boolean;
  /** When Cardea found that changed at the phone company, not here, and took it over (PANT-4168). */
  name_lookup_changed_at?: string | null;
}

/** A connection the full notes of meetings can go to (PANT-4251); never an address. */
export interface NotesToDestination {
  kind: 'email' | 'channel';
  receptionist: string;
  connection: string;
}

export interface Operations {
  'numbers.list': { input: Record<string, never>; output: { numbers: PhoneEntry[] } };
  'setup.chat.start': { input: { fresh?: boolean }; output: SetupChat };
  'setup.chat.say': { input: { chat_id?: string; text: string }; output: SetupChat };
  'setup.chat.show': { input: { chat_id?: string }; output: SetupChat };
  'setup.chat.edit': { input: SetupChatEdit & { chat_id?: string }; output: SetupChat };
  'setup.chat.finish': { input: { chat_id?: string }; output: SetupChat };
  'character.gallery': {
    /** One receptionist's own character, or with `id` one of the library. */
    input: { slug: string; image?: string; answering?: boolean } | { id: string; image?: string };
    output: {
      backgrounds: string[];
      background: string | null;
      images: string[];
      states: { state: string; image: string; fallback: boolean }[];
      preview: string | null;
      layers?: {
        body: string;
        eyes?: { open: string; closed?: string; wide?: string; squint?: string };
        brows?: { neutral: string; raised?: string; furrowed?: string };
        mouth?: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'X', string>>;
      };
      // How the receptionist's own assistant has its face drawn (PANT-3429).
      face?: { assistant: string; chosen: FaceChoice; drawn: FaceChoice; faces: FaceOption[] };
      profile?: {
        age: 'adult';
        ai_labeled: true;
        wiki: { slug: string; title: string }[];
        models: { format: string; bytes: number }[];
        mouthShapes: string[];
      };
    };
  };
  // The install's linked Flayr account (s20-flayr-link). Never the key; unlinking waits for approval.
  'character.flayr.changes': {
    input: { id: string };
    /** `preview` is Flayr's own text, under `untrusted`; `expect` goes back to `character.refresh`. */
    output: {
      receptionist: string | null;
      id: string | null;
      changed: string[];
      preview: string;
      expect: string;
      worn_by: string[];
    };
  };
  'character.flayr.list': {
    input: Record<string, never>;
    /** Each `name` is Flayr's own text, under `untrusted`. */
    output: { characters: { id: string; name: string }[]; next: string };
  };
  'character.flayr.still': { input: { id: string }; output: { preview: string | null } };
  'character.flayr.status': { input: Record<string, never>; output: { linked: boolean; base_url: string } };
  'character.flayr.unlink': {
    input: Record<string, never>;
    output: { unlinked: boolean; revoked: boolean; next: string };
  };
  'character.import': {
    /** Into the library only: a Flayr character, the bundled one, or a folder on Cardea's machine, which asks. */
    input: { flayr: string } | { folder: string } | { default: true };
    output: {
      receptionist: string | null;
      id: string;
      name: string;
      adapter: string;
      source: string;
      fallbacks: string[];
      next: string;
    };
  };
  'character.place': {
    input: { slug: string; state: string; image: string };
    /** `character`: the library id placed on (PANT-3378); null for one still in the old layout. */
    output: { receptionist: string | null; character: string | null; state: string };
  };
  'character.voices': {
    input: { slug: string; provider?: string };
    output: {
      receptionist: string;
      provider: string;
      providers: string[];
      /** `account`: the provider's list for the receptionist's own key; `documented`: from its pages. */
      from: 'account' | 'documented';
      /** Why the account's list could not be read, in Cardea's words. */
      account: string | null;
      /** An account voice's label, about, language, tags and preview are under `untrusted` (PANT-3533). */
      voices: { name: string; note: string | null; current: boolean }[];
      next: string;
    };
  };
  'character.sample': {
    input: {
      slug: string;
      voice: string;
      provider?: string;
      model?: string;
      /** How it speaks, for a style not saved yet; '' for none. */
      instructions?: string;
      text?: string;
      audio?: boolean;
    };
    output: {
      receptionist: string;
      provider: string;
      model: string;
      voice: string;
      trimmed: boolean;
      cached: boolean;
      format: 'mp3' | 'wav';
      bytes: number;
      file: string;
      /** A `data:audio/...;base64,` URL when the call asked for `audio`. */
      audio: string | null;
      next: string;
    };
  };
  // The Background sound part of Customize (PANT-4293). The names are the operator's own, in plain characters.
  'room_sound.show': {
    input: { slug: string };
    output: {
      receptionist: string;
      choice: string;
      kinds: string;
      level_dbfs: number;
      /** The one own sound that is played, or `any`. */
      own: string;
      clips: { kind: string; name: string; source: 'shipped' | 'operator' }[];
    };
  };
  'room_sound.set': {
    input: { slug: string; choice?: RoomSoundKind | 'none' | 'random'; kinds?: string; level?: number; own?: string };
    output: {
      receptionist: string;
      choice: string;
      kinds: string;
      level_dbfs: number;
      own: string;
      changed: string[];
      note?: string;
    };
  };
  'room_sound.preview': {
    input: {
      slug: string;
      sound: RoomSoundKind;
      name?: string;
      level?: number;
      voice?: { voice: string; provider?: string; model?: string; instructions?: string };
      alone?: boolean;
      /** Uses the operator's voice service once, when no sample of the voice is there. */
      make_voice?: boolean;
      audio?: boolean;
    };
    output: {
      receptionist: string;
      sound: string;
      name: string;
      level_dbfs: number;
      voice: 'spoken' | 'needed' | 'none';
      used_voice_service: boolean;
      seconds: number;
      /** A `data:audio/wav;base64,` URL when the call asked for `audio`. */
      audio: string | null;
      file: string | null;
    };
  };
  'room_sound.upload': {
    input: { name: string; audio: string };
    output: { kind: string; name: string; seconds: number; next: string };
  };
  'room_sound.remove': {
    input: { name: string; kind?: RoomSoundKind };
    output: { kind: string; name: string; removed: true; left: number };
  };
  // What the Customize page chooses from (PANT-3532).
  'character.list': {
    input: Record<string, never>;
    /** Names are the character's own text, under `untrusted`. */
    output: { characters: { id: string; name?: string; adapter: string; worn_by: string[] }[] };
  };
  'voices.providers': { input: { slug: string }; output: { receptionist: string; providers: VoiceProvider[] } };
  'assistants.starters': {
    input: Record<string, never>;
    /** The words of a starter are operator text, under `untrusted` (`starters[0].tone`). */
    output: {
      starters: {
        id: string;
        title?: string;
        name?: string;
        suits?: string;
        tone?: string;
        bio?: string;
        line?: string;
        speaking_style?: string | null;
        voice_words: string[];
      }[];
      skipped?: string[];
    };
  };
  'receptionist.list': { input: Record<string, never>; output: { receptionists: ReceptionistSummary[] } };
  /** An empty name goes back to the usual one. The name now shown is in `untrusted`. */
  /** Whom it answers for (PANT-4260): a company by its name, or a person. The new one is in `untrusted`. */
  'receptionist.answers_for': {
    input: { slug: string; personal: boolean; name: string; together?: boolean };
    output: { receptionist: string; personal: boolean; changed: string[] };
  };
  'receptionist.rename': { input: { slug: string; name: string }; output: { slug: string; named: boolean } };
  // The Characters screen (PANT-3379). Operator text (names, manner, licence) is under `untrusted`, so those fields
  // are absent from `data` unless null.
  'character.refresh': {
    input: { id: string; expect: string };
    output: { receptionist: string | null; id: string | null; changed: string[] };
  };
  'character.show': {
    input: { slug: string };
    output: {
      receptionist: string;
      id: string | null;
      installed: boolean;
      name?: string | null;
      adapter: string | null;
      source?: string | null;
      imported_at: string | null;
      states: string[];
      fallbacks: string[];
      defaultBackground: string | null;
      sheet: {
        age: 'adult';
        ai_labeled: true;
        look?: string | null;
        tagline?: string | null;
        pronouns?: string | null;
        licence: { holder?: string; live_agent_use: boolean } | null;
        likeness: { real_person: boolean; consent_ref?: string | null } | null;
      } | null;
      wiki: { slug: string; title?: string }[];
      hasLayers: boolean;
      mouthShapes: string[];
      models: { format: string; bytes: number }[];
      /** The parts of its manner; the words themselves come under `untrusted`. Absent from an older listener. */
      manner?: {
        traits: string[];
        humor?: string | null;
        treats_people?: string | null;
        catchphrases: string[];
        examples: { said?: string; answer?: string }[];
      } | null;
    };
  };
  'assistants.list': {
    input: Record<string, never>;
    output: {
      assistants: {
        slug: string;
        name?: string;
        tone?: string | null;
        bio?: string | null;
        character: string | null;
        voice: {
          provider?: string | null;
          model?: string | null;
          voice?: string | null;
          instructions?: string | null;
        } | null;
        meeting_name?: string | null;
        derived: boolean;
        roles: { role: string; audience: 'outside' | 'inside'; default: boolean }[];
        // Absent from a listener that predates the face choice (PANT-3429).
        face?: FaceChoice;
        face_drawn?: FaceChoice;
        faces?: FaceOption[];
      }[];
    };
  };
  // The Face control on a character's page (PANT-3429): no approval, it takes effect on the next drawing.
  'assistants.face': {
    input: { assistant: string; face: FaceChoice };
    output: { slug: string; face: FaceChoice; face_drawn: FaceChoice; faces: FaceOption[] };
  };
  // "Wear this" and "Change" on the Characters screen (PANT-3380). A full replace: an absent field is cleared, so the
  // screen sends every stored field back unchanged. From the browser it only asks.
  'assistants.set': {
    input: {
      assistant: string;
      name: string;
      tone?: string;
      bio?: string;
      character?: string;
      voice_provider?: string;
      voice_model?: string;
      voice?: string;
      voice_instructions?: string;
      meeting_name?: string;
    };
    output: { slug: string; status: 'stored' | 'removed' };
  };
  // The Greetings part of Customize (PANT-3657). The words of each line and idea are under `untrusted`
  // (`lines[0].text`, `ideas[0].text`). Saving sends the whole list and only asks.
  'assistants.greetings.show': {
    input: { assistant: string };
    output: {
      assistant: string;
      lines: { kind: GreetingKind; text?: string; on: boolean; use: GreetingUse; problem: string | null }[];
      off: GreetingKind[];
    };
  };
  'assistants.greetings.suggest': {
    input: { assistant: string };
    output: {
      assistant: string;
      ideas: { kind: GreetingKind; text?: string }[];
      left_out: number;
      in_its_manner: boolean;
    };
  };
  'assistants.greetings.set': {
    input: {
      assistant: string;
      lines: { kind: GreetingKind; text: string; on: boolean; use: GreetingUse }[];
      off: GreetingKind[];
    };
    output: { slug: string; status: 'stored' | 'removed' };
  };
  'approvals.list': { input: Record<string, never>; output: { approvals: PendingApprovalEntry[] } };
  'approvals.ran_out': { input: Record<string, never>; output: { approvals: RanOutApprovalEntry[] } };
  'intake.test_calls': { input: { slug?: string }; output: { page: string } };
  /** One page or text read into facts, and nothing stored: the start page reads with it (PANT-3527). */
  'knowledge.scan': {
    input: { from: string | { name: string; text: string }; linked: boolean };
    output: { facts: { topic: string }[]; brand: unknown[]; links: unknown[] };
  };
  'knowledge.publish': {
    input: {
      review: { targets: string[]; facts: { title: string; text: string; topic: string }[]; answering: boolean };
    };
    output: { added: number };
  };
  'knowledge.site.read': {
    input: { slug: string; address: string };
    output: { state: string; reason: string | null; pages: number; open: number };
  };
  'knowledge.site.stop': { input: { slug: string }; output: { stopping: boolean } };
  'knowledge.facts.list': { input: { slug: string }; output: KnowledgeList };
  'knowledge.facts.text': {
    input: { slug: string; from: { name?: string; text: string } };
    output: KnowledgeChanged;
  };
  'knowledge.facts.talk': { input: { slug: string; interview: string }; output: KnowledgeChanged };
  'knowledge.facts.add': {
    input: { slug: string; group?: FactGroup; use?: FactUse; title?: string; body: string };
    output: KnowledgeChanged;
  };
  'knowledge.facts.edit': {
    input: { slug: string; id: number; title?: string; body?: string; group?: FactGroup };
    output: KnowledgeChanged;
  };
  'knowledge.facts.choose': {
    input: { slug: string; keep?: number[]; drop?: number[]; undo?: number[] };
    output: KnowledgeChanged;
  };
  'knowledge.look.choose': { input: { slug: string; keep?: number[]; drop?: number[] }; output: { kept: number } };
  'knowledge.facts.share': {
    input: { slug: string; list: string; others: string[]; answering: boolean };
    output: { shared: number; rules: number };
  };
  'knowledge.remove': { input: { slug: string; id: string }; output: { id: string; removed: boolean } };
  'intake.list': { input: { slug: string }; output: { interviews: IntakeHead[] } };
  'intake.show': { input: { slug: string; name: string }; output: IntakeSoFar };
  'intake.note': {
    input: { slug: string; name: string; item: string; about?: string; value: string };
    output: { item: string; about: string | null; written: boolean };
  };
  /** Makes the setup helper once and names the interview to hold with it (PANT-3461). */
  'setup.talk.start': {
    input: { fresh?: boolean };
    output: {
      slug: string;
      interview: string;
      resumed: boolean;
      finished: boolean;
      needs_model: boolean;
      made: boolean;
    };
  };
  'intake.review': {
    input: { slug: string; name: string; edits?: IntakeEdit[] };
    output: {
      interview: IntakeHead;
      receptionists: IntakeCard[];
      skipped: string[];
      connections: IntakeConnection[];
      open_questions: string[];
      needs_a_person: string[];
    };
  };
  'intake.apply': {
    input: { slug: string; name: string; edits?: IntakeEdit[] };
    output: {
      created: { id: string; slug: string }[];
      skipped: string[];
      connections: IntakeConnection[];
      next: string;
    };
  };
  'calls.list': {
    input: { slug: string; limit?: number; include_first_phone?: boolean };
    output: { calls: CallSummary[]; first_phone_id?: string | null };
  };
  // Over every receptionist this sign-in reaches, or the `slugs` named (PANT-3747).
  'conversations.list': {
    input: ConversationFilter & { types?: ConversationKind[] };
    output: {
      conversations: ConversationSummary[];
      counts: Record<ConversationKind | 'all', number>;
      next: string | null;
      not_read: string[];
      sensitive_withheld: boolean;
    };
  };
  'insights.show': {
    input: Pick<ConversationFilter, 'slugs' | 'line' | 'since' | 'until' | 'time_zone'>;
    output: Insights;
  };
  'conversations.people': {
    input: ConversationFilter;
    output: {
      people: CallerSummary[];
      total: number;
      withheld: { calls: number; last_at: string | null };
      next: string | null;
      not_read: string[];
    };
  };
  'conversations.search': {
    input: Omit<ConversationFilter, 'search'> & { words: string; types?: ConversationKind[] };
    output: {
      lines: SaidLine[];
      found: number;
      conversations: number;
      waiting: number;
      next: string | null;
      not_read: string[];
    };
  };
  'conversations.find': {
    input: { id: string };
    output: {
      held_by: {
        receptionist: string;
        kind: 'conversation' | 'message' | 'meeting' | 'booking' | 'thread';
      }[];
      not_read: string[];
    };
  };
  'calls.show': { input: { slug: string; id: string }; output: { call: CallRecord } };
  'calls.compare': {
    input: { slug: string; id: string };
    output: {
      state: 'unavailable' | 'waiting' | 'compared' | 'no_match' | 'failed';
      cardea?: { seconds: number };
      circleback?: { seconds: number };
    };
  };
  'calls.notes': {
    input: { slug: string; id: string };
    output: {
      state: 'unavailable' | 'waiting' | 'written' | 'failed';
      /** The summary is under `untrusted` (`summary`); null for notes written before it was kept (PANT-3658). */
      summary?: null;
      /** Each decision's text, words and speaker are under `untrusted` (`decisions[i].text`, `.words`, `.said_by`). */
      decisions?: Record<string, never>[];
      /** Titles and points are under `untrusted` (`topics[i].title`, `topics[i].points[j].text`). */
      topics?: { points: Record<string, never>[] }[];
      /**
       * Text, a named owner, the speaker's words, who said them and the words that named the day are under
       * `untrusted` (`actions[i].text`, `actions[i].owner_name`, `actions[i].words`, `actions[i].said_by`,
       * `actions[i].due_words`).
       */
      actions?: (Partial<Pick<CallActionItem, 'index' | 'due' | 'done' | 'done_at'>> &
        Omit<CallActionItem, 'index' | 'due' | 'done' | 'done_at' | 'kind' | 'from'> &
        Partial<Pick<CallActionItem, 'kind' | 'from'>>)[];
      /** What was left out of the notes, as one sentence of Cardea's own (PANT-4251). */
      left_out?: string;
      /** The operator's own notes from the call screen (s24-own-notes); text under `own_notes[i].text`. */
      own_notes?: OwnNoteRow[];
    };
  };
  'calls.review': {
    input: {
      slug: string;
      id: string;
      rating: CallReviewRating;
      note?: string;
      tags?: CallReviewTag[];
      areas?: Partial<Record<ScoreArea, number>>;
    };
    output: { review: CallReviewRow };
  };
  'calls.reviews': {
    input: { slug: string; rating?: CallReviewRating; tag?: CallReviewTag; limit?: number };
    output: { reviews: CallReviewRow[] };
  };
  'calls.review.export': {
    input: {
      slug: string;
      id: string;
      to?: string;
      name?: string;
      expect_outcome?: CallReviewOutcome;
      reply_contains?: string[];
      reply_excludes?: string[];
    };
    output: {
      call_id: string;
      file: string | null;
      written: boolean;
      fixture?: string;
      replay: { met: boolean; failures: string[] };
    };
  };
  /** Action items as rows (PANT-3658): one call's, or every call's with open ones first by the day due. */
  'calls.items': {
    input: { slug: string; id?: string; done?: boolean; limit?: number };
    output: { items: (CallActionItem & { call_id: string })[] };
  };
  'calls.items.tick': {
    input: { slug: string; id: string; index: number; undo?: boolean };
    output: { call_id: string; index: number; done: boolean; done_at: string | null; changed: boolean };
  };
  'calls.label': {
    input: { slug: string; id: string; label: CallLabel | 'none' };
    output: LabelState;
  };
  'calls.archive': {
    input: { slug: string; id: string; undo?: boolean };
    output: LabelState;
  };
  'calls.actions.send': {
    input: { slug: string; id: string; actions?: number[] };
    output: { call_id: string; sent: number; to: string; delivery: string };
  };
  'calls.judge': { input: { slug: string; id: string }; output: { call_id: string; score: CallScoreRow } };
  'calls.score': {
    input: { slug: string; id: string };
    output: {
      call_id: string;
      score: CallScoreRow | null;
      review: {
        rating: CallReviewRating;
        tags: CallReviewTag[];
        note: string;
        areas?: Partial<Record<ScoreArea, number>>;
      } | null;
      other_notes: Record<string, never> | null;
    };
  };
  'calls.live.list': { input: { slug: string }; output: { sessions: LiveCallSummary[] } };
  'calls.live.say': { input: LiveCallRef & { line: string }; output: { session_id: string; spoken: true } };
  'calls.live.take': { input: LiveCallRef; output: { session_id: string; mode: 'operator' } };
  'calls.live.release': { input: LiveCallRef; output: { session_id: string; mode: 'model' } };
  'calls.live.forward': {
    /** A configured target by its id; the first one when left out. There is no field for a number. */
    input: LiveCallRef & { target_id?: string };
    output: { session_id: string; target_id: string; simulated: boolean };
  };
  'calls.live.end': { input: LiveCallRef; output: { session_id: string; ended: true; changed: boolean } };
  'calls.recording.stop': {
    input: LiveCallRef;
    output: { session_id: string; recording: 'stopped'; changed: boolean };
  };
  'calls.recording.start': { input: LiveCallRef; output: { session_id: string; recording: 'recording' } };
  'calls.events': { input: { slug: string; call_id: string; limit?: number }; output: { events: CallEvent[] } };
  'messages.list': { input: { slug: string; unread?: boolean; limit?: number }; output: { messages: MessageRecord[] } };
  'messages.show': { input: { slug: string; id: string }; output: { message: MessageRecord } };
  'messages.mark_read': {
    input: { slug: string; id: string };
    output: { id: string; read_at: string; changed: boolean };
  };
  'meetings.list': { input: { slug: string; limit?: number }; output: { meetings: MeetingRow[] } };
  'meetings.show': { input: MeetingRef; output: { meeting: MeetingRecord } };
  'meetings.approve': { input: MeetingRef & { last_call?: boolean }; output: MeetingActed };
  'meetings.decline': { input: MeetingRef; output: MeetingActed };
  /** A link, or a number and its digits, in one text. */
  'meetings.join': {
    input: { slug: string; way_in: string; notes?: boolean; operator_there?: 'yes' | 'no' };
    output: MeetingActed;
  };
  'meetings.tool': {
    input: MeetingRef & { action: 'end_for_all' | 'remove_recorders' | 'remove_person'; person?: string };
    output: { result: string };
  };
  'meetings.admit': { input: MeetingRef & { name: string; deny?: boolean }; output: MeetingActed };
  'meetings.here': { input: MeetingRef & { name?: string }; output: MeetingActed };
  'meetings.leave': { input: MeetingRef & { handed_over?: boolean }; output: MeetingActed };
  /** The way in comes back only in `untrusted` (`link`, `number`, `digits`). */
  'meetings.open': { input: MeetingRef; output: { id: string } };
  'meetings.chat.import': {
    input: {
      slug: string;
      chat: { name: string; text: string };
      format?: ChatFormat;
      meeting?: string;
      title?: string;
      date?: string;
      time_zone?: string;
      dry_run?: boolean;
    };
    output: ChatImported;
  };
  'meetings.chat.list': {
    input: MeetingRef & { limit?: number; after?: number };
    output: { meeting: string; total: number; messages: ChatMessageRow[]; next: number | null };
  };
  'meetings.followup.show': { input: MeetingRef; output: { built_at: string | null; people: FollowUpPerson[] } };
  /** A meeting that starts now, with no calendar, to be heard from this computer (PANT-3740). */
  'meetings.start': { input: { slug: string; title?: string }; output: { id: string; starts_at: string } };
  'meetings.capture.start': {
    input: MeetingRef & {
      tracks?: CaptureTracks;
      notice?: CaptureNotice;
      source?: 'auto' | 'pipewire' | 'pulse';
      sound?: boolean;
    };
    output: CaptureStarted;
  };
  'meetings.capture.stop': {
    input: MeetingRef & { reason?: CaptureStopReason };
    output: { id: string; capture: string | null; stopped: boolean; reason: CaptureStopReason };
  };
  'meetings.capture.status': { input: MeetingRef & { limit?: number }; output: CaptureStatus };
  'meetings.fallback.report': { input: MeetingRef & { what?: 'removed' | 'not_invited' }; output: FallbackStatus };
  'meetings.fallback.dismiss': { input: MeetingRef; output: FallbackStatus };
  'meetings.fallback.status': { input: MeetingRef; output: FallbackStatus };
  'meetings.ways': { input: { slug: string }; output: { receptionist: string; services: ServiceWaysRow[] } };
  'meetings.panel.show': {
    input: { slug: string };
    output: {
      receptionist: string;
      address: string | null;
      needs: string[];
      project_number: string | null;
      steps: { title: string; detail: string; opens: string | null }[];
      manifest: string | null;
      from_google: string;
      passes: { id: string; device: string; created_at: string; expires_at: string }[];
    };
  };
  'meetings.panel.set': { input: { project_number: string }; output: { project_number: string; filed_as: string } };
  'meetings.panel.withdraw': { input: { slug: string; pass: string }; output: { pass: string; withdrawn: true } };
  'meetings.transcript.status': { input: MeetingRef; output: ServiceTranscriptStatus };
  'meetings.transcript.fetch': { input: MeetingRef; output: ServiceTranscriptStatus };
  'meetings.transcript.auto': {
    input: MeetingRef & { state: 'on' | 'off' };
    output: { receptionist: string; meeting: string; state: 'on' | 'off'; says: string };
  };
  'meetings.cover': {
    input: MeetingRef & { mode?: CoverMode | 'unset'; after_minutes?: number | 'unset' };
    output: { cover: CoverView; changed: boolean };
  };
  'meetings.cover.status': { input: { slug: string; id?: string }; output: { cover: CoverView } };
  'meetings.stance': {
    input: {
      slug: string;
      id?: string;
      calendar?: string;
      stance?: MeetingStance | 'unset';
      answer_to_name?: 'on' | 'off' | 'unset';
      quiet?: 'rest' | 'now' | 'off';
    };
    output: { meeting: StanceView; changed: boolean };
  };
  'meetings.stance.status': {
    input: { slug: string; id?: string; calendar?: string };
    output: { meeting: StanceView };
  };
  'meetings.companion': {
    input: MeetingRef & { companion: CompanionSwitch | CompanionRoom; series?: boolean };
    output: { id: string; companion: CompanionSwitch; source: CompanionSource; room: CompanionRoom; changed: boolean };
  };
  'meetings.companion.status': {
    input: MeetingRef;
    output: { id: string; companion: CompanionSwitch; source: CompanionSource; room: CompanionRoom };
  };
  // The call screen's one read (s24-screen-shell); the purpose, the names and the notes are under `untrusted`.
  'screen.show': { input: MeetingRef; output: ScreenShow };
  'screen.point.hide': { input: MeetingRef & { point: string; undo?: boolean }; output: ScreenPointFlags };
  'screen.point.pin': { input: MeetingRef & { point: string; undo?: boolean }; output: ScreenPointFlags };
  // The lookup step (s24-research): one host heard or typed, or a candidate; refused over MCP.
  'screen.lookup': { input: MeetingRef & { host?: string; candidate?: string }; output: { lookup: ScreenLookupRow } };
  // A question to Cardea (s24-ask-cardea); the answer is under `untrusted` (`answer`). Not on MCP.
  'screen.ask': {
    input: MeetingRef & { question: string; wait?: boolean };
    output: { ask_id: string; state: ScreenAskState; answer?: string | null; lines: number[]; entries: string[] };
  };
  // The operator's own notes (s24-own-notes); the note's text is under `untrusted` (`note.text`).
  'screen.note.add': { input: MeetingRef & { text: string }; output: { note: OwnNoteRow; live: boolean } };
  'screen.note.edit': {
    input: MeetingRef & { note: string; text: string };
    output: { note: OwnNoteRow; live: boolean };
  };
  'screen.note.pin': {
    input: MeetingRef & { note: string; pinned?: boolean };
    output: { note: OwnNoteRow; live: boolean };
  };
  'screen.note.delete': {
    input: MeetingRef & { note: string };
    output: { id: string; deleted: true; live: boolean };
  };
  // Where private notes go (PANT-3505): naming the DM and typing its code only ask; the code goes with Approve.
  'meetings.notes_to.show': {
    input: Record<string, never>;
    output: {
      on: boolean;
      destination: NotesToDestination | null;
      since: string | null;
      choices: NotesToDestination[];
      not_sent: number;
    };
  };
  'meetings.notes_to.set': {
    input: { to: 'email' | 'channel' | 'off'; receptionist?: string; connection?: string };
    output: { on: boolean; destination: NotesToDestination | null };
  };
  'meetings.companion.slack.status': { input: { slug: string }; output: NoteDestination };
  'meetings.companion.slack.set': {
    input: { slug: string; destination: string };
    output: { user: string; channel: string; expires_at: string; next: string };
  };
  'meetings.companion.slack.verify': {
    input: { slug: string };
    output: { user: string; channel: string; verified: true };
  };
  'meetings.companion.slack.clear': { input: { slug: string }; output: { cleared: boolean } };
  'meetings.companion.reply': {
    input: MeetingRef & { reply: CompanionReadyReply };
    output: CompanionReplyAnswer;
  };
  'meetings.companion.reply.ask': { input: MeetingRef & { topic: string }; output: CompanionReplyAnswer };
  'meetings.companion.reply.say': { input: MeetingRef & { line: string }; output: CompanionReplyAnswer };
  'meetings.cover.reply': {
    input: MeetingRef & { answer: CoverReply };
    output: {
      id: string;
      phase: 'waiting' | 'asked' | 'hosting' | 'notes' | 'left';
      starts_at: string;
      waits_left: number;
    };
  };
  'meetings.cover.say': {
    input: MeetingRef & { say: CoverSay };
    output: { id: string; say: CoverSay; running: boolean };
  };
  'meetings.sync': {
    input: { slug: string };
    output: { read_at: string; complete: boolean; changed: number; meetings: Partial<Record<MeetingState, number>> };
  };
  // The operator's own calendars (PANT-3758). Names, titles and organisers are under `untrusted`
  // (`calendars[<i>].name`; `meetings[<i>].title`, `.organiser` and `.calendar`).
  'meetings.yours.calendars': {
    input: { slug: string };
    output: { problem: CalendarsProblem | null; calendars: YourCalendarRow[]; joins_per_day: number };
  };
  'meetings.yours.list': {
    input: { slug: string };
    output: {
      chosen: number;
      /** For how many calendars "Take notes in my meetings" is on (PANT-4248). */
      notes_calendars: number;
      unread: number;
      problem: CalendarsProblem | null;
      meetings: YourMeetingRow[];
    };
  };
  /** The `id` of a row of `meetings.yours.list`; the answer has the id of the planned meeting. */
  'meetings.yours.send': {
    input: MeetingRef & { instead?: boolean; operator_there?: 'yes' | 'no' };
    output: MeetingActed;
  };
  /** The id of the planned meeting. */
  'meetings.yours.unsend': { input: MeetingRef; output: MeetingActed };
  'meetings.yours.choose': {
    input: { slug: string; show: string[]; busy?: string[] };
    output: { receptionist: string; changed: boolean; shown: number };
  };
  'meetings.yours.notes': {
    input: { slug: string; calendars: string[]; per_day?: number };
    output: { receptionist: string; changed: boolean; calendars: number };
  };
  'value.ratings.list': {
    input: { slug: string; item?: 'booking' | 'thread'; band?: ValueBand; limit?: number };
    output: { ratings: ValueRatingRow[] };
  };
  'value.suggestions.list': {
    input: { slug: string; state?: SuggestionState | 'all'; limit?: number };
    output: {
      confirm: 'operator_calls' | 'every';
      suggestions: ValueSuggestionRow[];
      counts: { kind: string; confirmed: number; changed: number; dropped: number }[];
    };
  };
  'value.suggestion.confirm': { input: { slug: string; id: string }; output: ValueSuggestionAnswer };
  'value.suggestion.change': {
    input: { slug: string; id: string; outcome: ValueBand; role?: string; assistant?: string };
    output: ValueSuggestionAnswer;
  };
  'value.suggestion.drop': { input: { slug: string; id: string }; output: ValueSuggestionAnswer };
  'value.rating.get': {
    input: { slug: string; item: 'booking' | 'thread'; id: string; connection?: string; history?: boolean };
    output: { rating: ValueRatingRow; history: ValueRatingRow[] };
  };
  'value.feedback.mark': {
    input: { slug: string; item: 'booking' | 'thread'; id: string; connection?: string; worth_it: boolean };
    output: {
      worth_it: boolean;
      outcome: 'operator' | 'together' | 'assistant' | 'decline_hold';
      score: number;
      kind: ValueRatingRow['kind'];
      marked_at: string;
      /** A value policy change the marks propose, waiting for a person; null when no pattern holds yet. */
      proposal: {
        changes: Array<{
          kind: string;
          direction: 'lower' | 'raise';
          operator_from: number;
          marks: number;
          rule: string;
        }>;
        replay_moved: number;
        pending_approval: { id: string; summary: string; expires_at: string };
      } | null;
      note: string | null;
    };
  };
  // Who takes a booking and how far Cardea assigns alone (PANT-3506): saving the policy and raising a level only
  // ask, and a signed-in person approves them in the page; lowering a level takes effect after its confirmation.
  'value.policy.get': {
    input: Record<string, never>;
    output: {
      revision: number;
      policy: ValuePolicy;
      approved_at: string | null;
      pending: { id: string; summary: string; expires_at: string }[];
      points: {
        facts: { fact: string; note: string; points: number; shipped: number }[];
        kinds: { kind: RequestKind; points: number; shipped: number }[];
      };
    };
  };
  'value.policy.propose': { input: { base_revision: number; policy: ValuePolicy }; output: ValuePolicyChange };
  // No `value.policy.apply`: a browser saves with `value.policy.propose`, stored as that pending approval (PANT-3506).
  'value.autonomy.show': {
    input: { slug: string };
    output: {
      base: AutonomyLevel;
      kinds: { kind: Exclude<AutonomyKind, '*'>; level: AutonomyLevel; set_here: boolean }[];
      levels: { level: AutonomyLevel; what: string }[];
      raises: { kind: AutonomyKind; from: AutonomyLevel; to: AutonomyLevel; confirmed: number; next: string }[];
      raise_after: number;
    };
  };
  'value.autonomy.set': {
    input: { slug: string; kind: AutonomyKind; level: AutonomyLevel };
    output: { kind: AutonomyKind; from: AutonomyLevel; to: AutonomyLevel; changed: boolean; next: string };
  };
  'booking.list': {
    input: { slug: string; limit?: number };
    /** `cannot_book`: why it cannot book although a booking calendar is connected, or null (PANT-3418). */
    output: { bookings: BookingRow[]; cannot_book?: string | null };
  };
  'booking.approve': { input: { slug: string; id: string; email?: string }; output: { booking: BookingRow } };
  'booking.refuse': { input: { slug: string; id: string }; output: { booking: BookingRow } };
  'booking.cancel': { input: { slug: string; id: string }; output: { booking: BookingRow } };
  'booking.create': {
    input: {
      slug: string;
      title: string;
      start: string;
      end?: string;
      event_type?: string;
      attendees: NewMeetingAttendee[];
      note?: string;
      meeting_link?: boolean;
    };
    output: { booking: BookingRow };
  };
  'booking.reschedule': {
    input: { slug: string; id: string; start: string; end?: string };
    output: { booking: BookingRow; link: string | null; notice: string | null };
  };
  'linkedin.paste': {
    input: { slug: string; profile: string; name: string; text: string };
    output: { reply: HeldReplyRow };
  };
  'linkedin.mark_sent': { input: { slug: string; id: string }; output: { reply: HeldReplyRow } };
  'contacts.outbox.list': {
    input: { slug: string; state?: OutboxState; limit?: number };
    output: {
      receptionist: string;
      adapter: string;
      chosen: boolean;
      auto_send: boolean;
      counts: Record<OutboxState, number>;
      proposals: OutboxProposalRow[];
      next: string;
    };
  };
  'contacts.outbox.send': {
    input: { slug: string; id: string };
    output: {
      receptionist: string;
      adapter: string;
      sent: number;
      failed: number;
      results: OutboxResult[];
      next: string;
    };
  };
  'contacts.outbox.drop': {
    input: { slug: string; id: string };
    output: { receptionist: string; dropped: number; results: OutboxResult[]; next: string };
  };
  'replies.list': {
    input: { slug: string; state?: HeldReplyState; limit?: number };
    output: { replies: HeldReplyRow[]; skipped?: SkippedThread[] };
  };
  'replies.show': {
    input: { slug: string; id: string };
    output: {
      reply: HeldReplyRow;
      conversation: HeldReplyConversationLine[];
      /** What they wrote after the reply was written, on any channel, newest first. */
      newer?: { channel: string; at: string }[];
      /** Our own messages to them, on any channel, that have no answer yet; the words are under `untrusted`. */
      out?: { channel: string; at: string; other_receptionist: boolean; by_hand?: boolean; text?: null }[];
      /** What could not be read, a sentence each. */
      unread?: string[];
      /** Who a mail draft kept in Cardea goes to; the values are under `untrusted`. */
      mail?: { to?: null; subject?: null } | null;
      /** What approving does; absent from an older service. */
      yes?: 'sends' | 'writes' | 'in_human_review' | 'by_hand' | null;
      /** Handed to `replies.approve`: the person has seen all of it. */
      seen?: string | null;
    };
  };
  'replies.approve': {
    input: { slug: string; id: string; text?: string; seen?: string };
    output: { reply: HeldReplyRow };
  };
  'replies.edit': { input: { slug: string; id: string; text: string }; output: { reply: HeldReplyRow } };
  'replies.drop': { input: { slug: string; id: string }; output: { reply: HeldReplyRow } };
  'outgoing.list': { input: { slug: string }; output: { sends: UnknownSend[] } };
  'outgoing.settle': {
    input: { slug: string; id: string; left: 'yes' | 'no' };
    output: { send: UnknownSend; left: 'yes' | 'no' };
  };
  'ui.sessions.list': { input: Record<string, never>; output: { sessions: UiSessionSummary[] } };
  'ui.sessions.revoke': { input: { id: string; confirm?: string }; output: { revoked: true; id: string } };
  'ui.push.key': { input: Record<string, never>; output: { public_key: string } };
  'ui.push.subscribe': {
    input: { endpoint: string; keys: { p256dh: string; auth: string } };
    output: { subscribed: true; session: string };
  };
  'ui.push.unsubscribe': { input: Record<string, never>; output: { unsubscribed: true; session: string } };

  'wizard.next': {
    input: { slug?: string; capability?: string; preset?: string; answers: WizardAnswers };
    output: WizardNext;
  };
  'receptionist.add': {
    /** The setup answers document: the identity answers and every other answer of the plan (R0.16). */
    input: WizardAnswers & { slug: string; brand: string; blurb: string };
    output: {
      slug: string;
      recovered: boolean;
      unavailable?: string[];
      problems?: string[];
      next: string;
      /** The calendar's pending approval, when a calendar was chosen; and what to run for it. */
      calendar_approval?: string;
      calendar_notes?: string[];
      /** Every role made and who does it, the main one first; left out for a plain receptionist. */
      roles?: MadeRole[];
    };
  };
  /** Reconfigures one capability of a receptionist; the capability's answers sit beside `slug`, as in the wizard. */
  'settings.wizard': {
    input: WizardAnswers & { slug: string; capability: string };
    output: { receptionist: string; next: string };
  };
  'channels.list': { input: { slug: string }; output: { channels: { adapter: string; state: string }[] } };
  'settings.show': { input: { slug: string }; output: SettingsView };
  /** What callers hear first on a recorded call, in the stored wording or one that is only tried (PANT-4294). */
  'settings.recording': {
    input: { slug: string; wording?: string };
    output: {
      receptionist: string;
      wording: 'short' | 'long' | 'own';
      first_words: string[];
      greetings: number;
      later: string;
      long_added: boolean;
      next: string;
    };
  };
  /** How it thinks (PANT-3537): the quick model, the deep thinker behind it, and what 100 calls cost. */
  'settings.thinking': {
    input: { slug: string };
    output: {
      receptionist: string;
      mode: 'layered' | 'quick' | 'default';
      now: 'layered' | 'quick';
      front: { adapter: string; company: string; model: string } | null;
      deep: { adapter: string; company: string; model: string } | null;
      problem: string | null;
      quick_cost: number | null;
      layered_cost: number | null;
      talks: {
        adapter: string;
        company: string;
        model: string;
        wait_ms: number | null;
        understood: number | null;
        usual: boolean;
        cost: number | null;
      }[];
      choices: {
        adapter: string;
        company: string;
        model: string;
        usual: boolean;
        ready: boolean;
        cost: number | null;
      }[];
      prices_as_of: string;
      next: string;
    };
  };
  'settings.set': { input: { slug: string; key: string; value: string }; output: SettingChange };
  'settings.forward.list': {
    input: { slug: string };
    output: { receptionist: string; targets: ForwardPhone[]; own_phone: string | null };
  };
  'settings.forward.set': {
    input: {
      slug: string;
      targets: readonly { id?: string; label?: string; number?: string; own?: true }[];
      abroad?: boolean;
    };
    output: SettingChange;
  };
  'settings.adapter': { input: { slug: string; capability: string; adapter: string }; output: SettingChange };
  'phone_agent.options': { input: { slug: string }; output: PhoneAgentOptions };
  'phone_agent.show': { input: { slug: string }; output: PhoneAgentShown };
  'phone_agent.publish': {
    input: { slug: string; voice?: string; number?: string };
    output: {
      receptionist: string;
      adapter: string;
      agent_id: string;
      created: boolean;
      number: string | null;
      attached: boolean;
      monitor: string;
      next: string;
    };
  };
  'phone_agent.remove': {
    input: { slug: string };
    output: {
      receptionist: string;
      removed: boolean;
      agent_id: string | null;
      detached: boolean;
      deleted: boolean;
      left: string[];
      monitor: string;
    };
  };
  'settings.install.show': {
    input: Record<string, never>;
    output: {
      public_base_url: string | null;
      knowledge_levels?: { id: string; name: string; kind: string; per_contact: boolean }[];
      approvals_wait_minutes?: number;
    };
  };
  'settings.install.set': {
    input: { key: string; value: string };
    output: { setting: string; changed: boolean; next: string };
  };
  'talk.start': {
    input: { slug: string; caller_label?: string; interview?: string; trying?: TriedAssistant };
    output: { session_id: string };
  };
  'talk.say': {
    input: { session_id: string; text: string };
    output: { session_id: string; outcome: TalkOutcome | null };
  };
  'talk.end': { input: { session_id: string }; output: { session_id: string; outcome: TalkOutcome } };
  'talk.voice': {
    /** With a voice: whether a talk can be heard in that one, before it is saved. */
    input: { slug: string; voice_provider?: string; voice_model?: string; voice?: string };
    output: { configured: boolean; heard_by?: 'openai' | 'own_server' | 'google'; missing?: VoiceMissing };
  };
  // Whether an assistant knows anything before its first call (PANT-3518). The call card only counts the entries;
  // what they say is the operator's own text in `untrusted` and is not drawn there.
  'knowledge.list': { input: { slug: string }; output: { count: number } };
  // What the company does, said before the first call (PANT-3524): one public entry, and answering from it switched
  // on. From the browser it waits for the signed-in person's approval (D41, D110).
  'knowledge.add': {
    input: {
      slug: string;
      kind: 'offer' | 'faq' | 'info' | 'policy';
      title: string;
      body: string;
      public?: boolean;
      answering?: boolean;
    };
    output: { entry: { id: string; public: boolean }; answering?: boolean };
  };
  // Try it now (PANT-3007): a receptionist with no memory; replies and greetings are in `untrusted`.
  'try.start': {
    input: { slug: string };
    output: { session_id: string; opening_line: string | null; suggested_line: string; sound: TrySound };
  };
  'try.say': {
    input: { session_id: string; text: string };
    output: {
      session_id: string;
      replies: string[];
      tuned: { changes: TryChange[]; words: string[]; opening_line: string | null } | null;
      refused: string | null;
      ended: boolean;
      sound: TrySound;
    };
  };
  'try.end': { input: { session_id: string }; output: { session_id: string; to_keep: TryChange[] } };
  // Works with your AI (PANT-3534): when an assistant last used this install over MCP. The rest is not read here.
  'status.get': {
    input: Record<string, never>;
    output: { ai?: { last_used_at: string; scope: 'read' | 'write' | 'full' } };
  };
  // Your rules (PANT-3530): the never-say list sits in `untrusted` as `answers.never_say[<i>]`.
  'settings.rules.show': { input: { slug: string }; output: AnswerRulesView };
  'settings.rules.set': {
    input: { slug: string; block: 'answers'; never_say_add?: string; never_say_remove?: string };
    output: { receptionist: string; setting: string; changed: boolean; revision: number; next: string };
  };
  // A scripted caller under the stored rules; the opening line and each reply sit in `untrusted`
  // (`opening_line`, `turns[<i>].replies[<j>]`).
  'rules.try': {
    input: { slug: string; scenario: RuleScenario };
    output: {
      scenario: RuleScenario;
      words: string;
      turns: { caller: string }[];
      outcome: 'forwarded' | 'message_taken' | 'ended' | null;
    };
  };
  // Rules suggested from a file and recent calls; each suggestion's value and sentence sit in `untrusted`
  // (`suggestions[<i>].value`, `suggestions[<i>].sentence`). Nothing is applied.
  'rules.learn': {
    input: { slug: string; text?: string; calls?: number };
    output: {
      suggestions: { key: string; via: 'settings.set' | 'settings.rules.set'; source: string }[];
      calls_read: number;
    };
  };
  'contacts.list': {
    input: { slug: string; search?: string; limit?: number; offset?: number };
    output: { people: PersonRow[]; total: number };
  };
  'contacts.card.show': { input: ContactCardRef; output: ContactCardShowOutput };
  'contacts.card.set': { input: ContactCardSetInput; output: ContactCardSetOutput };
  'contacts.card.remove': { input: ContactCardRemoveInput; output: ContactCardRemoveOutput };
  'contacts.levels.list': {
    input: { slug: string; level?: string; contact_id?: string };
    output: ContactLevelsListOutput;
  };
  'inbound.list': { input: { slug: string; lane?: InboxLane; limit?: number }; output: { threads: InboxThreadRow[] } };
  'inbound.report': {
    input: { slug: string };
    output: {
      day: string;
      routes: { route: TriageRoute; count: number }[];
      automatic: number;
      waiting: number;
      quarantined: number;
      links: string[];
    };
  };
  'desk.backlog.list': { input: DeskBacklogFilter; output: { items: DeskBacklogRow[]; next: string | null } };
  'desk.backlog.report': {
    input: DeskBacklogFilter & { day?: string };
    output: {
      day: string;
      start: string;
      cutoff: string;
      totals: { items: number; categories: Record<DeskCategory | 'unrouted', number>; waiting: number };
      items: DeskBacklogRow[];
      next: string | null;
    };
  };
  'trust.list': {
    input: { slug: string };
    output: {
      required: number;
      records: {
        route: TriageRoute;
        kind: 'text' | 'link';
        approved: number;
        edited: number;
        dropped: number;
        clean: number;
        promoted: boolean;
        suggest: boolean;
      }[];
    };
  };
  'trust.demote': { input: { slug: string; route: TriageRoute; kind: 'text' | 'link' }; output: { promoted: boolean } };
  'quarantine.add': {
    input: { slug: string; thread: string; connection?: string };
    output: { id: string; state: 'quarantined'; created: boolean };
  };
  'quarantine.release': { input: { slug: string; id: string }; output: { id: string; state: 'released' } };
  'threads.owner.set': {
    input: { slug: string; thread: string; owner: ThreadOwner; connection?: string };
    output: {
      receptionist: string;
      connection: string;
      owner: ThreadOwner;
      from: ThreadOwner | 'none';
      changed: boolean;
    };
  };
  'roles.show': { input: Record<string, never>; output: { roles: RolePairing[] } };
  'roles.assign': {
    input: RoleAssignInput;
    output: { status: 'stored'; role: RolePairing; warning: string | null };
  };
  'assistants.compare': {
    input: { role?: string; since?: string; from_mix_only?: boolean };
    output: { min_calls: number; roles: RoleComparison[] };
  };
  // Improve for others (PANT-3499): install-wide. Switching on and approving a share only ask from a browser.
  'share.list': {
    input: Record<string, never>;
    output: {
      on: boolean;
      repository: string | null;
      notice: string;
      help: string[];
      shares: ShareRow[];
      next: string;
    };
  };
  'share.set': {
    input: { on: boolean };
    output: { on: boolean; changed: boolean; deleted: number; next: string };
  };
  'share.prepare': {
    input: { slug: string };
    output: {
      prepared: { id: string; kinds: LessonKind[]; hash: string }[];
      refused: number;
      skipped: number;
      spent_cents: number;
      next: string;
    };
  };
  'share.approve': {
    input: { id: string; hash: string };
    output: { id: string; state: ShareState; hash: string; next: string };
  };
  'share.edit': {
    input: { id: string; lesson: number; text: string };
    output: { id: string; state: ShareState; kinds: LessonKind[]; hash: string; file: string; next: string };
  };
  'share.drop': { input: { id: string }; output: { id: string; state: ShareState; next: string } };
  // PANT-3500: the exact approved bytes as a file and the prefilled issue link(s); setting the address only asks.
  'share.export': {
    input: { id: string; to?: string };
    output: { id: string; path: string; file: string; hash: string; links: string[]; next: string };
  };
  'share.repository': {
    input: { repository?: string; clear?: boolean };
    output: { repository: string | null; changed: boolean; next: string };
  };
  // PANT-3529: Settings, "Where it runs". Moving, an update and a backup only ask; each waits for the terminal.
  'where.show': { input: Record<string, never>; output: WhereShown };
  'where.service.install': {
    input: { kind?: ServiceKind };
    output: { service: ServiceState; lines: string[]; next: string };
  };
  'where.move': {
    input: { slug: string; host: string };
    output: { receptionist: string; host: string; lines: string[] };
  };
  // The private https address of your own devices (D92, PANT-3606). Setting it asks, and is approved in place.
  'operator_address.get': { input: Record<string, never>; output: OperatorAddressView };
  'operator_address.set': {
    input: { provider: 'none' | 'tailscale' | 'own_url'; url?: string };
    output: { provider: string; url: string | null; lines: string[] };
  };
  // PANT-2886: the public https address the phone company sends calls to. Naming it asks, and is approved in place.
  'public_address.show': { input: Record<string, never>; output: PublicAddressView };
  'public_address.check': { input: Record<string, never>; output: PublicAddressView };
  'public_address.set': { input: { address: string }; output: PublicAddressView };
  'public_address.fixed': { input: Record<string, never>; output: PublicAddressView };
  'update.check': { input: { host?: string }; output: UpdateCheck };
  'update.apply': { input: { host?: string }; output: { outcome: string; from: string; to?: string; lines: string[] } };
  // PANT-3605: a newer version installed beside the running service, waiting for a live call to end.
  'update.pending': { input: Record<string, never>; output: UpdatePending };
  'host.quote': { input: { provider?: string; region?: string }; output: HostOffer | { offers: HostOffer[] } };
  'receptionist.backup': { input: { slug: string; to: string }; output: { slug: string; backupDir: string } };
  // PANT-3529: Settings, "How it runs": one timed call to a model that runs on this machine.
  'where.model.check': { input: { slug: string }; output: ModelCheck };
}

/** The four kinds of general lesson a share may hold (PANT-3499). */
export type LessonKind = 'rule_wording' | 'question_pattern' | 'style_note' | 'scoring_correction';
export type ShareState = 'waiting' | 'approved' | 'dropped';

/** One share as `share.list` prints it: the file byte for byte and the hash an approval names. */
export interface ShareRow {
  id: string;
  receptionist: string;
  state: ShareState;
  kinds: LessonKind[];
  /** Null once dropped. */
  hash: string | null;
  created_at: string;
  decided_at: string | null;
  /** The file exactly as it will be written; null once dropped. */
  file: string | null;
}

/**
 * The outside text the envelope holds for the output field at `path` (`messages[0].caller_name`).
 * The F6b envelope keys are JSON paths; a leading `$.` is accepted too.
 */
export function untrustedAt(untrusted: Untrusted, path: string): UntrustedText | undefined {
  const value = untrusted[path] ?? untrusted[`$.${path}`];
  return value && typeof value.text === 'string' ? value : undefined;
}

/** How this machine starts Cardea (PANT-3529, `where.show`). */
export type ServiceKind = 'systemd' | 'podman';
export interface ServiceState {
  kind: ServiceKind;
  installed: boolean;
  enabled: boolean;
  active: boolean;
  /** False while the user's services wait for a login; null when that could not be read. */
  starts_at_boot: boolean | null;
}
export interface WhereShown {
  place: 'this machine';
  service: ServiceState | null;
  /** When this install stopped answering because it moved somewhere else (PANT-2886). */
  moved: string | null;
  /** Receptionists whose numbers this copy leaves alone. */
  held: string[];
  /** Names of the keys to paste again after a move. */
  keys: { receptionist: string; adapter: string; name: string }[];
  /** On a server: the command that brings this page to the operator's own computer. */
  server: { tunnel: string; open: string } | null;
  /** On macOS: the start-at-login entry the installer adds, and the full path of its file. */
  login_entry?: { name: string; file: string; present: boolean; stop: string };
  next?: string;
}
/** The address your own phone and computers open this page on; `url` is null when only this computer can. */
export interface OperatorAddressView {
  provider: 'none' | 'tailscale' | 'own_url';
  url: string | null;
  host: string | null;
  override_hosts: string[];
  planned: { id: string; label: string; ticket: string }[];
}

export interface PublicAddressView {
  url: string | null;
  wanted: string | null;
  state:
    | 'none'
    | 'link_removed'
    | 'open_link'
    | 'not_ready'
    | 'dns_missing'
    | 'dns_wrong'
    | 'no_answer'
    | 'wrong_service'
    | 'answers';
  records: { type: 'A' | 'AAAA'; name: string; value: string }[];
  found: string[];
  certificates: boolean;
  /** Tailscale's own page to open once, with `open_link`. */
  link?: string;
  lines: string[];
}

export interface UpdatePending {
  pending: boolean;
  running?: string;
  installed?: string;
  /** Why it has not restarted yet; absent while it restarts. */
  reason?: string;
  since?: string;
}

export interface UpdateCheck {
  where: string;
  running: string;
  latest: string | null;
  newer: boolean;
  source: string;
  mode: 'off' | 'notify' | 'auto';
  next?: string;
}
/** One rentable server and its monthly price in USD, as the provider says it now. */
export interface HostOffer {
  provider: string;
  region: string;
  plan: string;
  monthlyUsd: string;
  /** The sales tax a month, when the provider tells it before the order. */
  taxUsd?: string;
  /** The price with that tax: the most the order may come to. */
  totalUsd?: string;
}
export interface ModelCheck {
  receptionist: string;
  adapter: string | null;
  result: 'ok' | 'slow' | 'hosted' | 'none' | 'failed';
  latency_ms?: number;
  limit_ms: number;
  lines: string[];
}

export type OperationName = keyof Operations;
export type OperationInput<N extends OperationName> = Operations[N]['input'];
export type OperationOutput<N extends OperationName> = Operations[N]['output'];
