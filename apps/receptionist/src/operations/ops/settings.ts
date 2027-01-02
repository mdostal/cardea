// The settings operations (R0.15): show and change the settings of one receptionist, and the
// install-level settings. The confirmation rules are the `confirm` declarations below: raising the
// level, letting the receptionist respond and choosing an adapter each need one (B5.3, B5.15), and
// how it was given goes into the audit row. A recording or safety key is protected (B5.24, B5.27):
// every change of one needs a person at the prompt, and no script, API or MCP call can give that.
// No output holds a secret.
import { z } from 'zod';
import { ADAPTER_LABELS, CONNECTION_LABELS } from '../../adapters/labels.js';
import { plannedRefusal } from '../../adapters/planned.js';
import { type Autonomy, autonomyConnectionOf, autonomyRank, parseAutonomy } from '../../channels/autonomy.js';
import { PHONE_AGENT_CAPABILITY } from '../../contracts/phone-agent.js';
import { catalogue, grants, levelSchema } from '../../knowledge/catalogue.js';
import { callRecordingOf } from '../../recording/paths.js';
import { OWN_WORDING_MAX, ownWordingProblem, parseWording, standaloneAnnouncement } from '../../recording/wording.js';
import { loweredNote } from '../../room-sound/kinds.js';
import {
  isCoverOn,
  isHumanReviewOff,
  isKeepPeriod,
  isQuieter,
  isRepliesHoldOff,
  type ProtectedBlock,
  protectedBlockOf,
  roomVoiceUp,
} from '../../settings/protected.js';
import type { Slug } from '../../store/slug.js';
import { allowsPrivateCalendar } from '../../wizard/calendar-read.js';
import {
  ANSWERS_NEVER_SAY_KEY,
  ANSWERS_SECTION,
  ANSWERS_SOURCES_KEY,
  answeringEnabled,
} from '../../wizard/steps/answers.js';
import { INVITATIONS_SELECT_KEY, INVITE_ADDRESS_KEY } from '../../wizard/steps/calendar.js';
import { OperationError, RefusedOperationError } from '../registry.js';
import type { ApprovalCheck, ChangeBy, Operation, OperationContext, OperationSetup } from '../types.js';
import { slugField } from './fields.js';
import { adapterName, byName, capabilityName, connectionName, settingWords } from './plain-words.js';
import { answerValue } from './setup.js';

const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

const showInput = z.strictObject({ slug: slugField });

const showOutput = z.strictObject({
  knowledge_entries: z.array(z.strictObject({ id: z.string(), level: z.string() })).optional(),
  receptionist: z.string(),
  revision: z.number(),
  settings: z.array(z.strictObject({ setting: z.string(), value: z.union([z.string(), z.number(), z.boolean()]) })),
  adapters: z.array(
    z.strictObject({
      capability: z.string(),
      adapter: z.string().nullable(),
      settings: z.string(),
      label: z.string().optional().describe('the connection in plain words'),
      about: z.string().optional().describe('what the connection is for'),
      adapter_label: z.string().optional().describe('the chosen adapter in plain words'),
      main: z.boolean().optional().describe('one of the connections most operators set up'),
    }),
  ),
  call_recording: z
    .strictObject({
      possible: z.enum(['yes', 'no_phone', 'not_this_company', 'not_this_way']),
      kept: z.enum(['phone_company', 'this_computer']).nullable().describe('where the sound of a call is kept'),
      announcement: z
        .string()
        .describe(
          'the words that tell a caller the call is recorded, as a sentence of its own; settings.recording shows them with the greeting',
        ),
    })
    .optional()
    .describe('whether the sound of phone calls can be recorded'),
});

/** The adapters in the order and the words of the Settings screen (PANT-3424). */
function inPlainWords<T extends { capability: string; adapter: string | null; settings: string }>(rows: readonly T[]) {
  const order = Object.keys(CONNECTION_LABELS);
  const at = (row: T) => (order.indexOf(row.capability) + order.length) % order.length;
  return [...rows]
    .sort((a, b) => at(a) - at(b))
    .map((row) => {
      const words = CONNECTION_LABELS[row.capability];
      const chosen = row.adapter === null ? undefined : ADAPTER_LABELS[row.adapter]?.label;
      return {
        ...row,
        ...(words ? { label: words.label, about: words.about, main: words.main === true } : {}),
        ...(chosen === undefined ? {} : { adapter_label: chosen }),
      };
    });
}

function callRecording(
  rows: readonly { capability: string; adapter: string | null }[],
  settings: readonly { setting: string; value: unknown }[],
) {
  const wording = settings.find((row) => row.setting === 'recording.wording')?.value;
  const chosen = (capability: string) => rows.find((row) => row.capability === capability)?.adapter ?? null;
  return {
    ...callRecordingOf(chosen('channel'), chosen('voice_runtime')),
    announcement: standaloneAnnouncement(typeof wording === 'string' ? wording : undefined),
  };
}

/** Shows every setting of one receptionist and the adapter of every capability. */
export const settingsShowOperation: Operation<typeof showInput, typeof showOutput> = {
  name: 'settings.show',
  description:
    'Show the settings of a receptionist: its type, level, response rules and reserved blocks, and the adapter of every capability. Secrets are never shown.',
  input: showInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const result = await ctx.services.showSettings(ctx.home, slug);
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, revision, settings, adapters } = result;
    return {
      receptionist,
      revision,
      settings:
        ctx.via === 'cli' ||
        !settings.some((row) => row.setting === 'character.source' && String(row.value).startsWith('character.flayr ('))
          ? settings
          : settings.filter((row) => !row.setting.startsWith('character.')),
      // The terminal prints a table of its own; the words are for the screens and for agents.
      adapters: ctx.via === 'cli' ? adapters : inPlainWords(adapters),
      ...(ctx.via === 'cli' ? {} : { call_recording: callRecording(adapters, settings) }),
      ...(result.knowledge_entries?.length ? { knowledge_entries: result.knowledge_entries } : {}),
    };
  },
};

const modelShape = { adapter: z.string(), company: z.string(), model: z.string() };
const dollarsFor100 = z.number().nullable();

const thinkingOutput = z.strictObject({
  receptionist: z.string(),
  mode: z.enum(['layered', 'quick', 'default']).describe('brain.mode as stored; default follows the recommendation'),
  now: z.enum(['layered', 'quick']).describe('what the next conversation does'),
  front: z.strictObject(modelShape).nullable().describe('the model that talks'),
  deep: z.strictObject(modelShape).nullable().describe('the model that thinks behind it'),
  problem: z.string().nullable(),
  quick_cost: dollarsFor100.describe('US dollars for 100 typical calls with the front model alone'),
  layered_cost: dollarsFor100.describe('the same with the deep thinker'),
  talks: z
    .array(
      z.strictObject({
        ...modelShape,
        wait_ms: z.number().nullable().describe('how long it took to answer in the model study'),
        understood: z.number().nullable().describe('per cent of the study questions it answered'),
        usual: z.boolean(),
        cost: dollarsFor100,
      }),
    )
    .describe('the quick models of the same company that could do the talking; settings.set talk.model picks one'),
  choices: z.array(z.strictObject({ ...modelShape, usual: z.boolean(), ready: z.boolean(), cost: dollarsFor100 })),
  prices_as_of: z.string(),
  next: z.string(),
});

/** The quick model, the deep thinker behind it, and what each choice costs (PANT-3537). */
export const settingsThinkingOperation: Operation<typeof showInput, typeof thinkingOutput> = {
  name: 'settings.thinking',
  description:
    'Show how a receptionist thinks: the quick model that talks, the deep thinker behind it, the models that could take its place (of the same company or of another one with its own key), and what 100 calls cost. Change it with settings.set: talk.model, brain.mode (layered or quick) or brain.model.',
  input: showInput,
  output: thinkingOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    if (ctx.services.thinking === undefined) throw new RefusedOperationError('Not available in this process.');
    const thinking = await ctx.services.thinking(ctx.home, slug);
    return { receptionist: slug, ...thinking, next: `cardea settings set ${slug} brain.mode <layered or quick>` };
  },
};

const recordingInput = z.strictObject({
  slug: slugField,
  wording: z
    .string()
    .max(OWN_WORDING_MAX)
    .optional()
    .describe('short, long or an own sentence to try; the stored one when left out'),
});

const recordingOutput = z.strictObject({
  receptionist: z.string(),
  wording: z.enum(['short', 'long', 'own']),
  first_words: z.array(z.string()).describe('exactly what callers hear first, one for each greeting, at most four'),
  greetings: z.number().int().describe('how many different greetings there are'),
  later: z.string().describe('what is said when recording starts later in a call'),
  long_added: z
    .boolean()
    .describe('the own sentence is not a plain English statement Cardea knows, so the long sentence is said first'),
  next: z.string(),
});

/** What callers hear first on a recorded call, in the stored wording or in one that is only tried (PANT-4294). */
export const settingsRecordingOperation: Operation<typeof recordingInput, typeof recordingOutput> = {
  name: 'settings.recording',
  description:
    'Show exactly what callers hear first when a call is recorded, in the stored wording or in one you try: short (part of the greeting), long, or your own sentence. Changes nothing. Change it with settings.set recording.wording, which a person approves. The operator is responsible for what the law of their place and of their callers asks for.',
  input: recordingInput,
  output: recordingOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, wording }) {
    if (ctx.services.recordingWords === undefined) throw new RefusedOperationError('Not available in this process.');
    const tried = wording === undefined ? undefined : parseWording(wording);
    if (wording !== undefined && tried === undefined)
      throw new RefusedOperationError(`That cannot be the wording: ${ownWordingProblem(wording.trim())}.`);
    const words = await ctx.services.recordingWords(ctx.home, slug, tried);
    return {
      receptionist: slug,
      ...words,
      next: `cardea settings set ${slug} recording.wording <short, long or "...">`,
    };
  },
};

const changeOutput = z.strictObject({
  receptionist: z.string(),
  setting: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  next: z.string(),
  /** Said when what is stored now is not what was given: a level of the room sound that was too loud (PANT-4293). */
  note: z.string().optional(),
  /** Changing a phone agent choice (s28-phone-agent): what is still at the provider, for the operator to clear. */
  left: z.array(z.string()).optional(),
  /**
   * Going back to Cardea from a phone agent (PANT-3646): the agent taken away at the provider, whether it was taken off
   * its number and whether it was deleted there, so the page can say what was removed.
   */
  removed: z
    .strictObject({
      adapter: z.string(),
      agent_id: z.string(),
      number: z.string().nullable(),
      detached: z.boolean(),
      deleted: z.boolean(),
    })
    .optional(),
});

const setInput = z.strictObject({ slug: slugField, key: z.string().min(1).max(96), value: z.string().max(2000) });

const RAISES: Readonly<Record<string, { value: string; what: string }>> = {
  level: {
    value: 'responding',
    what: 'Allow this receptionist to talk with callers, once answering is switched on too.',
  },
  'response_rules.may_respond': {
    value: 'true',
    what: 'Switch answering on for this receptionist: it then talks with callers on its own.',
  },
  'contacts_sink.auto_send': {
    value: 'true',
    what: 'Let this receptionist send the people it meets to the contact book as soon as a call or meeting ends, with no hold for your OK. Their names, numbers and a summary of what they said then leave Cardea.',
  },
};

/** What a change of each protected block does, as the person confirming reads it. */
const PROTECTED: Readonly<Record<ProtectedBlock, string>> = {
  recording: 'Change how calls with this receptionist are recorded or announced.',
  safety: 'Change the fixed rules of every conversation, which no caller can change.',
  notices:
    "Change whether notices to the operator's own chat channels carry the caller's text; that text then goes to the chat provider.",
  identity:
    'Change whether people can link their own chat account to their own phone, with a code they write for and key on a call; the two are then one contact, with one memory.',
  knowledge: 'Change which levels this receptionist can read across the install.',
  remembered:
    'Change whether the receptionist may bring up the last conversation before the caller does. Whoever calls from a shared number would hear it.',
  calls: 'Change the first words a caller hears when this receptionist answers.',
  meetings:
    'Change which meetings this receptionist joins, the ways it joins them, what they may cost, whether their audio is recorded, which fixed rules it follows, or whether its opening names the meeting.',
  booking_settings:
    'Change whether this receptionist offers times and books appointments on its own, which event type it books, or its booking limits.',
  sellers:
    "Change how this receptionist handles sellers: pitch signs, the operator's standing offer, or the kept-pitch reply limit.",
  house_rules:
    'Change your rules for calls: whether prices may come from anywhere but your facts, whether sellers are asked for a one-page summary and partners which way the work goes, whether that email goes without your OK, or who is always put through.',
  handover:
    'Change who this receptionist puts through to you, how long your phone rings, or whether another phone is tried when nobody answers.',
  speech: 'Change how this receptionist pronounces names in speech output.',
  manner:
    'Change how much this receptionist chats with callers (brief, normal or chatty). It changes how it talks, never what it may do.',
  persona:
    'Change how this receptionist answers when asked what it can do: what it offers, whether it says "hmm" now and then, the example tasks it names, the department and purpose it gives, or how it runs a conversation. Callers hear this text, except the playbook; it never changes the fixed rules or what the receptionist may do.',
  context_asks:
    'Change the lines a context-first reply is drafted from: when a sender has not said what the work is, what it pays, or who they are, Cardea drafts a reply made only of these lines. Senders read this text.',
  brain:
    'Change whether a deep thinker works behind the quick model during conversations, or which model it is. The conversation, and the knowledge this receptionist may read, then also go to that model, at its own cost; it never changes the fixed rules or what the receptionist may do.',
  judge:
    'Change which model scores finished calls (or turn it off). The transcript and notes of a call you have scored then go to that model, at its own cost; it never speaks to a caller.',
  research:
    'Change how much of the public research on a guest this receptionist uses in calls it hosts, or whether it may suggest work from it. Only what came from public pages is used; guests hear it.',
  improve:
    'Change whether Cardea may improve this receptionist on its own while its calls score below the bar, or must ask you first. Every change it makes is kept in the history and undone with one command; it never changes the fixed rules or what the receptionist may do.',
};

/** Setting a retention period may shorten it, and a shorter one deletes data sooner. */
const mayShorten = (key: string, value: string): boolean =>
  isKeepPeriod(key) && value !== 'keep' && !(key === 'retention.card_follows_transcripts' && value === 'false');

function grantSummary(slug: string, value: string): string {
  const result = grants.safeParse(value.split(',').map((id) => id.trim()));
  if (value === 'none') return `Take every knowledge level away from ${slug}.`;
  if (!result.success) return 'Invalid knowledge levels.';
  return `Let ${slug} read these knowledge levels, for every receptionist here: ${result.data.join(', ')}.`;
}

const protectedChange = (key: string): string | undefined => {
  const block = protectedBlockOf(key);
  return block === undefined ? undefined : PROTECTED[block];
};

/** Whether a person has to say yes to this value of a protected key. */
const asksAPerson = (key: string, value: string): boolean =>
  protectedChange(key) !== undefined && !isQuieter(key, value);

/** What a connection does in each mode, for the person asked to approve a move to it (PANT-2940). */
const AUTONOMY_WHAT: Readonly<Record<Autonomy, string>> = {
  observe_only: 'only observe its mail: no drafts and no sends',
  draft_only: 'draft replies and hold them; it never sends one',
  approve_before_send: 'draft replies and send each one you approve (for Gmail, the draft as it stands in Gmail)',
  auto_screen:
    'route, quarantine and file mail by itself and draft replies; it sends only what you approve, or a reply kind you promote later',
};

/** The mode an `autonomy.<connection>` value moves to, when the key is one. */
const autonomyTo = (key: string, value: string): Autonomy | undefined =>
  autonomyConnectionOf(key) === undefined ? undefined : parseAutonomy(value);

/** A move toward more autonomy is protected; a typed one that is not a move to observe-only asks a person. */
const autonomyAsksAPerson = (key: string, value: string): boolean => {
  const to = autonomyTo(key, value);
  return to !== undefined && to !== 'observe_only';
};

/**
 * Over the API and MCP: a move of a connection toward more autonomy than it has now is a pending
 * approval (D41). When what it has now cannot be read, it is one too.
 */
async function autonomyRaised(slug: Slug, key: string, value: string, check?: ApprovalCheck): Promise<boolean> {
  const to = autonomyTo(key, value);
  if (to === undefined || to === 'observe_only') return false;
  if (check === undefined) return true;
  const shown = await check.services.showSettings(check.home, slug);
  if (!shown.ok) return true;
  const row = shown.settings.find((r) => r.setting === key);
  const from = row === undefined ? undefined : parseAutonomy(String(row.value).split(' ')[0] ?? '');
  return from === undefined || autonomyRank(to) > autonomyRank(from);
}

/** The install settings `settings install show` gives back, by key: what a request to change one is compared with. */
const INSTALL_SHOWN: Readonly<Record<string, 'public_base_url' | 'knowledge_levels' | 'approvals_wait_minutes'>> = {
  public_base_url: 'public_base_url',
  knowledge_levels: 'knowledge_levels',
  'approvals.wait_minutes': 'approvals_wait_minutes',
};

/** A value as it is shown next to another before approval (PANT-3542): text, cut at 200 characters. */
const shownValue = (value: string): string => (value.length > 200 ? `${value.slice(0, 200)}...` : value);

/** A fixed text about "this receptionist", said about the one it is. */
const about = (what: string, name: string): string =>
  /\b(?:this|the) receptionist\b/i.test(what)
    ? what.replace(/\b(?:this|the) receptionist\b/i, () => name)
    : `For ${name}: ${what.charAt(0).toLowerCase()}${what.slice(1)}`;

/** An order of the ways into meetings that can call a meeting's phone number (PANT-4311). */
const mayPhone = (key: string, value: string): boolean =>
  /^meetings\.orders?(?:\.|$)/.test(key) && (value.trim() === 'default' || /\bdial_in\b/.test(value));

const setText = ({ slug, key, value }: z.infer<typeof setInput>): string =>
  autonomyAsksAPerson(key, value)
    ? `${slug}, on ${connectionName(autonomyConnectionOf(key) ?? '')}: ${AUTONOMY_WHAT[autonomyTo(key, value) as Autonomy]}.`
    : key === 'knowledge.levels'
      ? grantSummary(slug, value)
      : mayShorten(key, value)
        ? `Keep less for ${slug}: what is older than ${value} is deleted, now and every day from now on (${settingWords(key.replace('retention.', ''))}).`
        : isRepliesHoldOff(key, value)
          ? `Let ${slug} send replies on ${connectionName(key.replace(/^replies\.|\.hold$/g, ''))} without waiting for your approval.`
          : isHumanReviewOff(key, value)
            ? `Let ${slug} send ${key === 'human_review.reply' ? 'replies' : 'new messages'} in your name without an approval in Human Review.`
            : isCoverOn(key, value)
              ? `Let ${slug} cover for you: when you are late to a meeting it may speak for you there, not only take notes.`
              : roomVoiceUp(key, value) === 'ask'
                ? `When ${slug} sits in on a meeting, let it put lines to you for a yes: a line you approve within a minute is said or posted to the meeting, in a pause and within the limits.`
                : roomVoiceUp(key, value) === 'auto'
                  ? `When ${slug} sits in on a meeting, let it speak to the meeting without asking you: within the limits, in a pause.`
                  : about(protectedChange(key) ?? RAISES[key]?.what ?? 'Change a setting of this receptionist.', slug) +
                    (mayPhone(key, value)
                      ? ' It may call the phone number of a meeting. Calling a number costs money.'
                      : '');

/** Sets one setting of one receptionist. */
export const settingsSetOperation: Operation<typeof setInput, typeof changeOutput> = {
  name: 'settings.set',
  description:
    'Set one setting of a receptionist: type, level, knowledge.levels (comma-separated ids or none, terminal approval), response_rules.may_respond, a recording key (recording.wording: short, long or your own sentence that tells callers the call is recorded; settings.recording shows how it sounds), a retention period (retention.transcripts_days, retention.contacts_days, retention.recordings_days; days, or keep), retention.card_follows_transcripts, the safety block (safety.rules_version, safety.operator_segments.add, safety.operator_segments.remove), notices.include_summary, notices.include_brief, identity.self_pairing, a push switch (push.approval, push.handover, push.booking, push.message, push.notes, push.cover, push.request, push.companion, push.missed: true or false), handover.ring (where a caller is put through: phone, app or app_then_phone; app is a signed-in browser that takes notifications), handover.wait_seconds (how long a conversation that asks for the operator waits for a paired device before the phone rings or a message is taken), who is put through at all (handover.through: always_list, urgent, fit or nobody), handover.ring_seconds (10 to 60) and handover.unanswered (message, or next to try the next phone first), these three with terminal approval, memory.mention_first, speech.early_answer (true or false: a voice turn starts the model on the words heard so far while the end of the turn is still being decided, and uses that answer only when the final words are the same), a number of the search through earlier conversations (memory.recall_max_chars, memory.last_call_max_chars, memory.recall_wait_ms), the deep thinker behind the quick model (brain.mode: layered, quick or default; brain.model: default, off, a model name of the llm provider, or llm.<adapter>/<model> of another company; terminal approval; brain.timeout_ms; brain.max_thoughts), judge.model (off, or the model that scores finished calls, terminal approval), the research brief in calls it hosts (research.in_calls: off, when_hosting or always; research.depth: basic or deep; research.drive: true or false; terminal approval), the spend per call of the call screen (screen.spend_cents: 5 to 300 cents, terminal approval), whether the call screen looks up every company site it hears without a press (screen.lookup.auto: true or false, terminal approval), the improvement loop (improve.auto.<kind>: ask or auto for examples, offer_wording, question_order, knowledge_drafts and style_notes, terminal approval; improve.bar and improve.budget_cents, terminal approval), or a text limit (text.idle_minutes, text.messages_per_minute, text.sessions_per_contact_day, text.sessions_per_day), or a meeting setting (meetings.auto_join, meetings.trusted_organisers.add, meetings.invite_address and the others settings show lists), or chattiness (brief, normal or chatty), or how it answers what it can do (persona.offers.add, persona.offers.remove, persona.fillers, persona.examples.add, persona.examples.remove, persona.department, persona.purpose, persona.playbook, persona.referral.we_pay, persona.referral.they_pay: a referral fee in whole percent per direction, such as 10-15, or none; persona.audience: outside, inside or none, where an outside persona reads no internal knowledge level), or what a connected message channel may do on its own (autonomy.<connection>, for example autonomy.channel.gmail or autonomy.channel.gmail:work: observe_only, draft_only, approve_before_send or auto_screen). Raising the level or letting it respond needs a confirmation; contacts_sink.auto_send (a finished call sends its contact with no hold) is on only when a person turns it on at the terminal; any recording, safety, notices or identity change, memory.mention_first, brain.mode, brain.model, chattiness, any persona change, any improve.auto, improve.bar or improve.budget_cents change, any research change, screen.spend_cents, screen.lookup.auto, any change of which meetings are joined, how, at what cost or with audio recorded, and a move of a connection to a more autonomous mode, needs a person to confirm it in an interactive terminal.',
  input: setInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  // Synchronous for every key but `autonomy.<connection>`, which reads the stored mode.
  approvalRequiredWhen: ({ slug, key, value }, check) =>
    RAISES[key]?.value === value ||
    asksAPerson(key, value) ||
    mayShorten(key, value) ||
    isRepliesHoldOff(key, value) ||
    isHumanReviewOff(key, value) ||
    isCoverOn(key, value) ||
    (autonomyConnectionOf(key) === undefined ? false : autonomyRaised(slug, key, value, check)),
  approvalRequiredWhenLabel:
    'response_rules.may_respond=true | level=responding | contacts_sink.auto_send=true | recording.* | safety.* | notices.* | replies.hold=off | human_review.{reply,new_message}=off | identity.* | knowledge.levels | memory.mention_first | retention.*=<days> | retention.card_follows_transcripts=true | meetings.keep_days=<days> | meetings.{auto_join,trusted_organisers.*,select,invite_address,record_audio,dial_in.{allowed,notes,allowed_countries},order,max_minutes,max_joins_per_day,say_title,when_not_ready,few_entries_ok,room_picture} | meetings.stance=<all but notes> | meetings.answer_to_name=true | meetings.with_operator=<all but listen> | meetings.cover.mode=cover | handover.{through,ring_seconds,unanswered} | sellers.* | speech.pronunciations.* | chattiness | persona.* | improve.{auto.*,bar,budget_cents} | research.* | autonomy.<connection>=<a more autonomous mode>',
  approvalSummary: byName(setText),
  // The new value in the person's own view only: an API or MCP answer never repeats it.
  approvalDetails: ({ value }) => [
    value === 'true'
      ? 'New value: on'
      : value === 'false'
        ? 'New value: off'
        : `New value: ${JSON.stringify(shownValue(value))}`,
  ],
  confirm: {
    required: ({ key, value }) =>
      RAISES[key]?.value === value ||
      asksAPerson(key, value) ||
      mayShorten(key, value) ||
      isRepliesHoldOff(key, value) ||
      isCoverOn(key, value) ||
      autonomyAsksAPerson(key, value),
    describe: setText,
    scriptable: ({ key, value }) =>
      !asksAPerson(key, value) &&
      !isRepliesHoldOff(key, value) &&
      !isCoverOn(key, value) &&
      !autonomyAsksAPerson(key, value) &&
      !(key === 'response_rules.may_respond' && value === 'true') &&
      !(key === 'contacts_sink.auto_send' && value === 'true'),
  },
  // What the setting holds now, as settings show lists it; a key it does not list (an `.add`) is not compared.
  async approvalTarget(check, { slug, key }) {
    const shown = await check.services.showSettings(check.home, slug);
    if (!shown.ok) return undefined;
    const row = shown.settings.find((r) => r.setting === key);
    return row === undefined ? undefined : { name: `${key} (${slug})`, value: shownValue(String(row.value)) };
  },
  async handler(ctx, { slug, key, value }) {
    const result = await ctx.services.setSetting(ctx.home, { slug, key, value }, changedBy(ctx));
    if (!result.ok) {
      // `channels` is written only by the `channels.*` operations (channels plan 4.2) and
      // `meetings.joiners` only by `meetings.joiners.*` (meetings plan 4.6). Their refusals name no
      // input beyond the fixed key, so every surface, the API included, shows them.
      if (key === 'channels' || key === 'meetings.joiners') throw new RefusedOperationError(result.reason);
      throw new OperationError(result.reason);
    }
    const { receptionist, setting, changed, revision } = result;
    const note = key === 'room_sound.level_dbfs' ? loweredNote(value) : undefined;
    return {
      receptionist,
      setting,
      changed,
      revision,
      ...(note === undefined ? {} : { note }),
      next: `cardea settings show ${receptionist}`,
    };
  },
};

const NONE = 'none';

const capabilityField = z
  .string()
  .regex(/^[a-z][a-z_]{0,31}$/, 'a capability id looks like memory; run cardea adapters list');

const adapterField = z.union([
  z.literal(NONE),
  z
    .string()
    .max(64)
    .regex(
      /^[a-z][a-z_]*\.[a-z0-9][a-z0-9_-]*$/,
      'an adapter id looks like memory.builtin, or none; run cardea adapters list',
    ),
]);

const adapterInput = z.strictObject({ slug: slugField, capability: capabilityField, adapter: adapterField });

/** What becomes of the data when one service takes the place of another. */
const REPLACED =
  'What the one used until now holds stays where it is and is not read any more; everything new goes to the new one.';

const adapterText = ({ slug, capability, adapter }: z.infer<typeof adapterInput>): string => {
  if (adapter === 'none' && capability === PHONE_AGENT_CAPABILITY)
    return `${slug} goes back to Cardea answering its own phone line. A published phone agent is taken off its number and deleted at the company that runs it; calls already kept stay in Cardea's records.`;
  if (adapter === 'none')
    return `${slug} goes on without ${capabilityName(capability)}. What is stored now stays where it is and is not read any more.`;
  const base = `Change ${capabilityName(capability)} of ${slug} to: ${adapterName(adapter)}. ${REPLACED}`;
  return capability === 'memory' && adapter !== 'memory.builtin'
    ? `${base} From then on, what it remembers about callers, contacts and account records is stored there, outside Cardea's own database; public knowledge and call records stay in Cardea's.`
    : base;
};

/** Chooses the adapter of one capability of one receptionist, or none. */
export const settingsAdapterOperation: Operation<typeof adapterInput, typeof changeOutput> = {
  name: 'settings.adapter',
  description:
    'Choose the adapter a receptionist uses for a capability, or none. The data of the adapter in use until now stays at rest where it is and is not read; the new adapter receives all writes from now on.',
  input: adapterInput,
  output: changeOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  // Planned and not built yet: refused with its ticket before a prompt or an approval (PANT-3021).
  refuse: ({ adapter }) => plannedRefusal(adapter),
  approvalSummary: byName(adapterText),
  confirm: {
    // Whether an adapter is replaced is only known once the settings are read, so every choice is confirmed.
    required: () => true,
    describe: adapterText,
    scriptable: true,
  },
  async handler(ctx, { slug, capability, adapter }) {
    // A phone agent published by another adapter (or by one no longer chosen) is taken off its number and
    // deleted at its provider first, so no agent there keeps answering for this receptionist.
    const { left, removed } =
      capability === PHONE_AGENT_CAPABILITY
        ? await removeReplacedAgent(ctx, slug, adapter === NONE ? null : adapter)
        : { left: [], removed: undefined };
    const result = await ctx.services.setAdapter(
      ctx.home,
      { slug, capability, adapter: adapter === NONE ? null : adapter },
      changedBy(ctx),
    );
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, setting, changed, revision } = result;
    return {
      receptionist,
      setting,
      changed,
      revision,
      next: `cardea settings show ${receptionist}`,
      ...(left.length === 0 ? {} : { left }),
      ...(removed === undefined ? {} : { removed }),
    };
  },
};

interface ReplacedAgent {
  left: string[];
  removed: z.infer<typeof changeOutput>['removed'];
}

/** Removes the published phone agent when the choice moves away from its adapter; says what was removed and what is left. */
async function removeReplacedAgent(
  ctx: OperationContext,
  slug: string,
  adapter: string | null,
): Promise<ReplacedAgent> {
  const phoneAgent = ctx.services.phoneAgent;
  if (phoneAgent === undefined) return { left: [], removed: undefined };
  const shown = await phoneAgent.show(ctx.home, slug as Slug);
  const published = shown.published;
  if (published === null || published.adapter === adapter) return { left: [], removed: undefined };
  const result = await phoneAgent.remove(ctx.home, slug as Slug);
  if (!result.ok) {
    return {
      left: [`The agent ${published.agentId} is still at ${published.adapter}: ${result.reason}`],
      removed: undefined,
    };
  }
  return {
    left: [...result.left],
    removed: {
      adapter: published.adapter,
      agent_id: published.agentId,
      number: published.number ?? null,
      detached: result.detached,
      deleted: result.deleted,
    },
  };
}

const installShowInput = z.strictObject({});

const installShowOutput = z.strictObject({
  public_base_url: z.string().nullable(),
  knowledge_levels: z.array(levelSchema).optional(),
  approvals_wait_minutes: z.number().int().optional(),
});

/** Shows the install-level settings. */
export const settingsInstallShowOperation: Operation<typeof installShowInput, typeof installShowOutput> = {
  name: 'settings.install.show',
  description: 'Show the public address, install knowledge levels and how long a change asked for waits for a person.',
  input: installShowInput,
  output: installShowOutput,
  surfaces: { cli: true, api: true, mcp: true },
  scopes: ['read'],
  mutates: false,
  async handler(ctx) {
    const result = await ctx.services.showInstallSettings(ctx.home);
    if (!result.ok) throw new OperationError(result.reason);
    return {
      public_base_url: result.public_base_url,
      knowledge_levels: result.knowledge_levels,
      ...(result.approvals_wait_minutes === undefined ? {} : { approvals_wait_minutes: result.approvals_wait_minutes }),
    };
  },
};

const installSetInput = z.strictObject({ key: z.string().min(1).max(64), value: z.string().max(16384) });

const installSetOutput = z.strictObject({ setting: z.string(), changed: z.boolean(), next: z.string() });

/** An install setting in the words the approval shows; its technical name stands where there is no better one. */
const INSTALL_WORDS: Readonly<Record<string, string>> = {
  public_base_url: 'the public web address of this Cardea',
  'flayr.base_url': 'the Flayr address',
  'sign_up.referrals': 'the referral links on sign-up pages',
  'sign_up.links': 'the sign-up pages',
  'project.logo_url': 'the logo Google Meet shows beside the side panel',
  'approvals.wait_minutes': 'how many minutes a change waits for your yes',
};

/** Sets one install-level setting. */
export const settingsInstallSetOperation: Operation<typeof installSetInput, typeof installSetOutput> = {
  name: 'settings.install.set',
  description:
    "Set an install-level setting. knowledge_levels takes the complete JSON array of levels and terminal approval. public_base_url must be an https URL with no credentials, query or fragment. sign_up.referrals is on or off; sign_up.links is a JSON object from provider to the install's own sign-up page. project.logo_url is the picture Google Meet shows beside the side panel.",
  input: installSetInput,
  output: installSetOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: ({ key }) => key === 'knowledge_levels',
    scriptable: false,
    describe: ({ key, value }) => {
      // Say what is set: an address such as flayr.base_url decides where a key is sent.
      if (key !== 'knowledge_levels')
        return `Set ${INSTALL_WORDS[key] ?? settingWords(key)} to ${JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}...` : value)}.`;
      try {
        const labels = catalogue(value).map(
          (l) => l.id + ' (' + l.name + ', ' + l.kind + (l.per_contact ? ', per contact' : '') + ')',
        );
        return `Use these knowledge levels: ${labels.join(', ')}.`;
      } catch {
        return 'Invalid knowledge level definitions.';
      }
    },
  },
  // What the install setting holds now, as `settings install show` gives it; null when it is not set.
  async approvalTarget(check, { key }) {
    const field = Object.hasOwn(INSTALL_SHOWN, key) ? INSTALL_SHOWN[key] : undefined;
    if (field === undefined) return undefined;
    const shown = await check.services.showInstallSettings(check.home);
    if (!shown.ok) return undefined;
    const now = shown[field];
    return { name: key, value: now == null ? null : shownValue(typeof now === 'string' ? now : JSON.stringify(now)) };
  },
  async handler(ctx, { key, value }) {
    const result = await ctx.services.setInstallSetting(ctx.home, { key, value }, changedBy(ctx));
    if (!result.ok) throw new OperationError(result.reason);
    return { setting: result.setting, changed: result.changed, next: 'cardea settings install show' };
  },
};

// `settings wizard` (B6.8 + S1.123): the setup wizard's steps of one capability on an existing
// receptionist, or `phone` to finish/repeat the phone path's staged effects (buy and bind).

const wizardInput = z
  .object({ slug: slugField, capability: capabilityField.optional(), adapter: adapterField.optional() })
  .catchall(answerValue);

const wizardOutput = z.union([
  z.strictObject({
    receptionist: z.string(),
    capability: z.string(),
    adapter: z.string().nullable(),
    changed: z.boolean(),
    revision: z.number(),
    next: z.string(),
  }),
  z.strictObject({
    receptionist: z.string(),
    section: z.literal('phone'),
    phone: z.enum(['ready', 'pending']),
    notes: z.array(z.string()),
    next: z.string(),
  }),
]);

/** The answers of a run: `--adapter` becomes the capability's adapter choice; the rest are answers already. */
function wizardAnswers(input: Readonly<Record<string, unknown>>): Record<string, string | boolean> {
  const { adapter, ...rest } = input;
  const answers: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === 'string' || typeof value === 'boolean') answers[key] = value;
  }
  const capability = typeof rest.capability === 'string' ? rest.capability : undefined;
  if (typeof adapter === 'string' && capability !== undefined) {
    const key = `adapters.${capability}`;
    if (answers[key] !== undefined && answers[key] !== adapter) {
      throw new OperationError(`--adapter ${adapter} and ${key} ${String(answers[key])} disagree; give one of them.`);
    }
    answers[key] = adapter;
  }
  return answers;
}

/** What the answering steps of this input ask for, as the confirmation and an approval show it. */
function answersAsked(input: Readonly<Record<string, unknown>>): string {
  const answers = wizardAnswers(input);
  if (!answeringEnabled(answers)) return 'it answers no questions';
  const named = (key: string, otherwise: string) =>
    typeof answers[key] === 'string' ? JSON.stringify(answers[key]) : otherwise;
  return `it answers from ${named(ANSWERS_SOURCES_KEY, 'the kinds of facts it uses now, or every kind')}; what it never says: ${named(ANSWERS_NEVER_SAY_KEY, 'as it is now')}`;
}

/** What a calendar change would let in, as the request says it: which events count, and an address on a private network. */
function calendarAsked(input: Readonly<Record<string, unknown>>): string {
  const answers = wizardAnswers(input);
  const address = answers[INVITE_ADDRESS_KEY];
  const asked = [
    ...(answers[INVITATIONS_SELECT_KEY] === 'every_event'
      ? ['Every event its account made or accepted counts as an invitation.']
      : typeof address === 'string'
        ? [`Invitations are the events that invite ${JSON.stringify(address)}.`]
        : []),
    ...(allowsPrivateCalendar(answers) ? ['The calendar may be on this machine or a private network.'] : []),
  ];
  return asked.map((line) => ` ${line}`).join('');
}

const wizardSetup: OperationSetup = {
  wizard: 'capability',
  answers: wizardAnswers,
  input: (answers) => wizardAnswers(answers),
};

function wizardText({ slug, capability, ...rest }: z.infer<typeof wizardInput>): string {
  if (capability === 'phone')
    return `Finish the phone line of ${slug}: this may buy the phone number you asked for in setup, which the phone company charges every month, and sends its calls here.`;
  if (capability === ANSWERS_SECTION) return `Change what ${slug} answers callers: ${answersAsked(rest)}.`;
  const adapter = rest.adapter ?? rest[`adapters.${capability}`];
  const to = typeof adapter === 'string' && adapter !== 'none' ? `: ${adapterName(adapter)}` : '';
  return `Set up ${capability === undefined ? 'the chosen part' : capabilityName(capability)} of ${slug}${to}. ${REPLACED}${calendarAsked(rest)}`;
}

/** Reconfigures one capability of one receptionist with that capability's wizard steps, or finishes phone setup. */
export const settingsWizardOperation: Operation<typeof wizardInput, typeof wizardOutput> = {
  name: 'settings.wizard',
  description:
    "Reconfigure one capability of a receptionist with the setup wizard's steps for it, pass `answers` for what it answers callers, or pass `phone` to finish or repeat phone setup (find or buy the number and bind it to the public address).",
  input: wizardInput,
  output: wizardOutput,
  // The same scope as settings.adapter: this run can replace an adapter and store its protected values.
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  setup: wizardSetup,
  approvalSummary: byName(wizardText),
  confirm: {
    // Whether an adapter is replaced is only known once the settings are read, so every run is confirmed.
    required: () => true,
    describe: wizardText,
    // Money and a carrier change: a person at the terminal agrees; --yes, the API and MCP cannot.
    scriptable: ({ capability }) => capability !== 'phone',
  },
  async handler(ctx, input) {
    const { slug: _slug, capability, ...rest } = wizardAnswers(input);
    if (capability === 'phone') {
      // A hard limit, whatever confirmation a call claims to carry (D41): buying a number and pointing
      // a number's calls here are done by a person at this machine's terminal, never by a remote client.
      if (ctx.via !== 'cli' || ctx.confirmedVia !== 'prompt') {
        throw new OperationError(
          `Phone setup may buy a number and change where its calls go, so a person does it: in the signed-in browser under Settings, Phone line, or at the terminal with cardea settings wizard ${input.slug} phone. Nothing was changed.`,
        );
      }
      if (ctx.services.finishPhoneSetup === undefined) {
        throw new OperationError('This build has no phone setup wired; run it from the cardea command on the machine.');
      }
      const result = await ctx.services.finishPhoneSetup(ctx.home, input.slug, changedBy(ctx));
      if (!result.ok) throw new OperationError(result.reason);
      return {
        receptionist: result.receptionist,
        section: 'phone' as const,
        phone: result.state,
        notes: [...result.lines],
        next: result.state === 'ready' ? 'cardea doctor' : `cardea settings wizard ${result.receptionist} phone`,
      };
    }
    if (typeof capability !== 'string' || capability === '') {
      throw new OperationError(
        `Name the capability to reconfigure, for example: cardea settings wizard ${input.slug} memory.`,
      );
    }
    const result = await ctx.services.settingsWizard(ctx.home, {
      slug: input.slug,
      capability,
      answers: rest,
      ...(ctx.secrets ? { secrets: ctx.secrets } : {}),
      by: changedBy(ctx),
    });
    if (!result.ok) throw new OperationError(result.reason);
    const { receptionist, adapter, changed, revision } = result;
    return {
      receptionist,
      capability: result.capability,
      adapter,
      changed,
      revision,
      next:
        result.capability === ANSWERS_SECTION
          ? `cardea settings rules show ${receptionist}`
          : `cardea settings show ${receptionist}`,
    };
  },
};
