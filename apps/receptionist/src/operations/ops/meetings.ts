// The meetings operations (meetings plan 4.10): what a receptionist is invited to, and what the
// operator decides about it.
//
// - Title and organiser are text from outside: they come back only under `untrusted`. The way in is
//   shown as its platform and the last digits of its number. `meetings.open` alone returns it, needs
//   `read_sensitive`, and marks it as outside text too.
// - `meetings.join` takes the link, or the number and digits, in one text. The confirmation names the
//   platform or the number only; on the CLI the text is typed at the prompt or read from a file.
// - `meetings.decline`, `meetings.leave` and `meetings.open` are not MCP tools: src/control/exclusions.ts.
//   `meetings.approve` and `meetings.join` are on MCP when `meetings.ai_clients_may_join` is true.
// - `meetings.joiners.add` waits for a person, who types the joiner's secrets at the terminal (D41).
import { z } from 'zod';
import { MeetingPlatformSchema } from '../../contracts/meeting.js';
import { untrusted } from '../../control/untrusted.js';
import { guestConfirmation, guestKey } from '../../meetings/admission.js';
import { confirmation } from '../../meetings/call-tools.js';
import { joinFixOf } from '../../meetings/join-fixes.js';
import { type MissingPiece, READY_PIECES } from '../../meetings/readiness.js';
import { MEETING_STORE_STATES, type StoredMeeting } from '../../meetings/store.js';
import type { WayIn } from '../../meetings/way-in.js';
import {
  HAND_JOIN_MAX,
  type HandWay,
  handJoinConfirmation,
  LAST_CALL_WARNING,
  maskedWay,
  readHandJoin,
} from '../../meetings/ways.js';
import { cameText, OBJECTION_TEXT } from '../../meetings/ways-list.js';
import { MEETING_SERVICES, WAY_KINDS } from '../../settings/schema.js';
import { RefusedOperationError } from '../registry.js';
import type {
  ChangeBy,
  MeetingActionResult,
  MeetingsServices,
  Operation,
  OperationContext,
  SettingsChangeResult,
} from '../types.js';
import { surfaceOf } from '../types.js';
import { adapterSettingsField, channelAdapterField } from './channels.js';
import { slugField } from './fields.js';
import { intakeNameField } from './intake-name.js';
import { adapterName, byName } from './plain-words.js';
import { limitField, recordIdField } from './records.js';

/** Who makes the change; the registry let it through only once its confirmation was given. */
export const changedBy = (ctx: OperationContext): ChangeBy => ({
  actor: ctx.actor,
  via: ctx.via,
  typedConfirmation: true,
  ...(ctx.confirmedVia ? { confirmedVia: ctx.confirmedVia } : {}),
  ...(ctx.client ? { client: ctx.client } : {}),
  ...(ctx.tokenId ? { tokenId: ctx.tokenId } : {}),
});

export const meetingsOf = (ctx: OperationContext): MeetingsServices => {
  if (ctx.services.meetings === undefined) {
    throw new RefusedOperationError('Meetings are not available in this build.');
  }
  return ctx.services.meetings;
};

const outside = () => untrusted(z.string(), { source: 'party' }).nullable();

const meetingFields = {
  id: z.string(),
  origin: z.enum(['invitation', 'operator']),
  starts_at: z.string(),
  ends_at: z.string(),
  state: z.enum(MEETING_STORE_STATES),
  /** Why it is in that state; docs/meetings.md lists the reasons. */
  reason: z.string().nullable(),
  /** The one-line fix for a reason Cardea knows the cause of (no Chrome, no display, ...); else null. */
  fix: z.string().nullable(),
  platform: MeetingPlatformSchema,
  way_in: z.enum(['link', 'dial_in', 'both', 'none']),
  /** How it gets in and what it can do there (PANT-4299); null once it is over, or where nothing goes in any more. */
  goes_in: z
    .strictObject({
      /** Null: this receptionist has no way into it. */
      way: z.enum(WAY_KINDS).nullable(),
      says: z.string(),
      hears: z.boolean(),
      speaks: z.boolean(),
      /** It knows who said what. */
      names: z.boolean(),
      /** It waits to be let in now. */
      at_door: z.boolean(),
      /** The ways before it in the order, and why each is not used. */
      passed: z.array(z.strictObject({ way: z.enum(WAY_KINDS), says: z.string() })),
      /** What would give it a way in, or a better one. */
      helps: z.array(z.string()),
    })
    .nullable(),
  /** The joiner that was tried last. */
  joiner: z.string().nullable(),
  /** It is planned, may be called, and was not given the last call of the phone account yet. */
  can_take_last_call: z.boolean(),
  /** What the receptionist still lacks for this meeting, before it is over; empty when it is ready. */
  missing: z.array(z.strictObject({ piece: z.enum(READY_PIECES), says: z.string(), fix: z.string() })),
  /** Sent in from a Google Meet panel (PANT-4315). */
  from_panel: z.literal(true).optional(),
  title: outside(),
  organiser: outside(),
};

const AHEAD: readonly StoredMeeting['state'][] = ['held', 'scheduled', 'joining'];

/** What `slug` still lacks, when one of `meetings` is still to come; a check that fails hides no meeting. */
async function missingFor(
  ctx: OperationContext,
  slug: Parameters<MeetingsServices['list']>[1],
  meetings: readonly StoredMeeting[],
): Promise<MissingPiece[]> {
  if (!meetings.some(({ state }) => AHEAD.includes(state))) return [];
  const found = await meetingsOf(ctx)
    .readiness?.(ctx.home, slug)
    .catch(() => undefined);
  return found?.missing ?? [];
}

/** The same for the person about to send it in; nothing when it is ready. */
export async function readyPreview(
  ctx: OperationContext,
  slug: Parameters<MeetingsServices['list']>[1],
): Promise<string> {
  const found = await ctx.services.meetings?.readiness?.(ctx.home, slug).catch(() => undefined);
  if (found === undefined || found.missing.length === 0) return '';
  return [`${slug} is not ready for a meeting:`, ...found.missing.map(({ says, fix }) => `- ${says} ${fix}`)].join(
    '\n',
  );
}

const lastCallsOf = async (
  ctx: OperationContext,
  slug: Parameters<MeetingsServices['list']>[1],
  meetings: readonly StoredMeeting[],
): Promise<ReadonlySet<string>> =>
  (await meetingsOf(ctx).canTakeLastCall?.(ctx.home, slug, meetings)) ?? new Set<string>();

const goesIn = (found: WayIn | undefined) => {
  if (found === undefined) return null;
  const { atDoor, ...rest } = found;
  return { ...rest, at_door: atDoor };
};

interface RowFacts {
  missing: readonly MissingPiece[];
  lastCalls: ReadonlySet<string>;
  ways: ReadonlyMap<string, WayIn>;
  fromPanel: ReadonlySet<string>;
}

/** What a row says beside what is stored of the meeting. */
const factsOf = async (
  ctx: OperationContext,
  slug: Parameters<MeetingsServices['list']>[1],
  meetings: readonly StoredMeeting[],
): Promise<RowFacts> => ({
  missing: await missingFor(ctx, slug, meetings),
  lastCalls: await lastCallsOf(ctx, slug, meetings),
  ways: (await meetingsOf(ctx).waysIn?.(ctx.home, slug, meetings)) ?? new Map(),
  fromPanel: (await meetingsOf(ctx).fromPanel?.(ctx.home, slug)) ?? new Set(),
});

const row =
  (slug: string, { missing, lastCalls, ways, fromPanel }: RowFacts) =>
  (meeting: StoredMeeting) => ({
    id: meeting.id,
    origin: meeting.origin,
    starts_at: meeting.startsAt,
    ends_at: meeting.endsAt,
    state: meeting.state,
    reason: meeting.reason,
    fix: joinFixOf(meeting.reason, slug),
    platform: meeting.platform,
    way_in: meeting.wayIn,
    goes_in: goesIn(ways.get(meeting.id)),
    joiner: meeting.joinerId,
    can_take_last_call: lastCalls.has(meeting.id),
    missing: AHEAD.includes(meeting.state) ? missing.map((piece) => ({ ...piece })) : [],
    ...(fromPanel.has(meeting.id) ? { from_panel: true as const } : {}),
    title: meeting.title ?? null,
    organiser: meeting.organiser ?? null,
  });

const listInput = z.strictObject({ slug: slugField, limit: limitField });
const listOutput = z.strictObject({ meetings: z.array(z.strictObject(meetingFields)) });

/** Lists one receptionist's meetings, the latest start first. */
export const meetingsListOperation: Operation<typeof listInput, typeof listOutput> = {
  name: 'meetings.list',
  description:
    "List a receptionist's meetings, the latest start first: what is coming up, held for you, in progress, joined, missed or skipped, and why, and for each one ahead the way it gets in and what it can do there. Title and organiser come back under untrusted.",
  input: listInput,
  output: listOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, limit }) {
    const meetings = await meetingsOf(ctx).list(ctx.home, slug, limit);
    return { meetings: meetings.map(row(slug, await factsOf(ctx, slug, meetings))) };
  },
};

const noSuchMeeting = (slug: string) =>
  new RefusedOperationError(`There is no such meeting for ${slug}; run cardea meetings list ${slug}.`);

const oneInput = z.strictObject({ slug: slugField, id: recordIdField });
const showOutput = z.strictObject({
  meeting: z.strictObject({
    ...meetingFields,
    /** The way in, masked; null once it is deleted. */
    link: z.string().nullable(),
    number: z.string().nullable(),
    /** You let it take the last call your phone account holds. */
    last_call: z.boolean(),
    /** The recorded call it was held in, for `calls notes` and `calls items` (PANT-3658); null before it is held. */
    call_id: z.string().nullable(),
    history: z.array(
      z.strictObject({ state: z.enum(MEETING_STORE_STATES), reason: z.string().nullable(), at: z.string() }),
    ),
    /** Each way in it was tried by or passed over, in order, and what came of it (PANT-4311). */
    ways_tried: z.array(z.strictObject({ way: z.string(), came: z.string(), says: z.string(), at: z.string() })),
    /** A person's no to this meeting: no way goes in and nothing is fetched any more. Null when nobody said one. */
    nothing_more: z.string().nullable(),
  }),
});

/** Shows one meeting with every state it was in. */
export const meetingsShowOperation: Operation<typeof oneInput, typeof showOutput> = {
  name: 'meetings.show',
  description:
    'Show one meeting with every state it was in and why, each way in that was tried and what came of it, and the recorded call it was held in, for its notes and action items. Its link and number are shown only masked; title and organiser come back under untrusted.',
  input: oneInput,
  output: showOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const found = await meetingsOf(ctx).show(ctx.home, slug, id);
    if (found === undefined) throw noSuchMeeting(slug);
    const { meeting, history, target, lastCall, tries, objection } = found;
    const records = await ctx.services.callRecords?.(ctx.home, slug);
    const call_id = (await records?.callOfMeeting?.(id)) ?? null;
    return {
      meeting: {
        ...row(slug, await factsOf(ctx, slug, [meeting]))(meeting),
        ...maskedWay(meeting.platform, target),
        last_call: lastCall,
        call_id,
        history,
        ways_tried: (tries ?? []).map(({ way, came, at }) => ({ way, came, says: cameText(came), at })),
        nothing_more: objection === undefined ? null : OBJECTION_TEXT[objection],
      },
    };
  },
};

const openOutput = z.strictObject({ id: z.string(), link: outside(), number: outside(), digits: outside() });

/** Returns the way into one meeting, for the operator to join it themselves. */
export const meetingsOpenOperation: Operation<typeof oneInput, typeof openOutput> = {
  name: 'meetings.open',
  description:
    "Return one meeting's link, or its number and digits, so that you can join it yourself. They are gone once the meeting is over or will not be joined.",
  input: oneInput,
  output: openOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['read_sensitive'],
  mutates: false,
  async handler(ctx, { slug, id }) {
    const found = await meetingsOf(ctx).show(ctx.home, slug, id);
    if (found === undefined) throw noSuchMeeting(slug);
    const { link, dialIn } = found.target ?? {};
    return { id, link: link ?? null, number: dialIn?.e164 ?? null, digits: dialIn?.digits ?? null };
  },
};

export const actionOutput = z.strictObject({
  id: z.string(),
  state: z.enum(MEETING_STORE_STATES),
  changed: z.boolean(),
});

export const acted = (result: MeetingActionResult) => {
  if (!result.ok) throw new RefusedOperationError(result.reason);
  const { id, state, changed } = result;
  return { id, state, changed };
};

export async function assertMcpMayJoin(
  ctx: OperationContext,
  slug: Parameters<OperationContext['services']['showSettings']>[1],
): Promise<void> {
  if (ctx.via !== 'mcp') return;
  const shown = await ctx.services.showSettings?.(ctx.home, slug);
  if (shown?.ok) {
    const entry = shown.settings.find((s) => s.setting === 'meetings.ai_clients_may_join');
    if (entry?.value === false) {
      throw new RefusedOperationError(
        `MCP clients are not allowed to approve or join meetings for ${slug} (meetings.ai_clients_may_join is false).`,
      );
    }
  }
}

const approveInput = oneInput.extend({
  /** It may take the last call the phone account holds (PANT-4256); a meeting that is already planned can be given it. */
  last_call: z.boolean().optional(),
});

/** Releases one held meeting, so it is joined at its start. */
export const meetingsApproveOperation: Operation<typeof approveInput, typeof actionOutput> = {
  name: 'meetings.approve',
  description:
    'Approve one held meeting: the receptionist joins it at its start. It approves no other occurrence of a series, and the limits on joining still apply. With last_call, a call to its number may take the last call the phone account holds. A meeting held as no_line_free is approved only with it; it can be given to a meeting that is already planned too.',
  input: approveInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id, last_call }) =>
      `Have ${slug} join meeting ${id} at its start.${last_call === true ? LAST_CALL_WARNING : ''}`,
    preview: (ctx, { slug }) => readyPreview(ctx, slug),
    scriptable: true,
  },
  async handler(ctx, { slug, id, last_call }) {
    await assertMcpMayJoin(ctx, slug);
    return acted(await meetingsOf(ctx).approve(ctx.home, slug, id, changedBy(ctx), last_call === true));
  },
};

/** Marks one held or scheduled meeting not to be joined. */
export const meetingsDeclineOperation: Operation<typeof oneInput, typeof actionOutput> = {
  name: 'meetings.decline',
  description:
    'Decline one held or scheduled meeting: the receptionist does not join it, and its link is deleted. Nobody is told.',
  input: oneInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, id }) => `Keep ${slug} out of meeting ${id}. This cannot be taken back.`,
    scriptable: true,
  },
  async handler(ctx, { slug, id }) {
    return acted(await meetingsOf(ctx).decline(ctx.home, slug, id, changedBy(ctx)));
  },
};

const wayInField = z
  .string()
  .max(HAND_JOIN_MAX, `at most ${HAND_JOIN_MAX} characters`)
  .refine(
    (text) => readHandJoin(text) !== undefined,
    'no meeting link and no number with its digits was found; write the number with + and its country code, then the digits, as in +14155550100,,0000000000#',
  );
/** "Will you be there yourself?" Then it leaves the talking to you, as `meetings.with_operator` says. */
export const operatorThereField = z.enum(['yes', 'no']);

const joinInput = z.strictObject({
  slug: slugField,
  way_in: wayInField,
  /** Holds the setup interview of this name there, in place of a call (S16-09). */
  intake: intakeNameField.optional(),
  /** Just take notes (s29-just-take-notes): it says who it is and that it takes notes, and only answers its name. */
  notes: z.boolean().optional(),
  /** By its number, it may take the last call the phone account holds (PANT-4256); a caller then gets no ring. */
  last_call: z.boolean().optional(),
  operator_there: operatorThereField.optional(),
});

/** Joins a meeting now. */
export const meetingsJoinOperation: Operation<typeof joinInput, typeof actionOutput> = {
  name: 'meetings.join',
  description:
    'Join a meeting now, by its link or by its number and digits. It needs the running service. The same limits apply as to an invitation. With notes, it only takes notes: it says who it is and that it takes notes, and answers only when spoken to by name. With last_call, a call to its number may take the last call the phone account holds. operator_there: whether you are in that meeting yourself; with yes it leaves the talking to you, as the setting meetings.with_operator says.',
  input: joinInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, way_in, last_call }) => handJoinConfirmation(slug, readHandJoin(way_in), last_call),
    preview: (ctx, { slug }) => readyPreview(ctx, slug),
    scriptable: true,
  },
  async handler(ctx, { slug, way_in, intake, notes, last_call, operator_there }) {
    // Refused here, not in the schema, so an API or MCP caller is told why (a schema refusal reads "invalid input").
    if (notes === true && intake !== undefined) {
      throw new RefusedOperationError('A setup interview asks questions, so it cannot also just take notes.');
    }
    await assertMcpMayJoin(ctx, slug);
    // The field's own check found one.
    const wanted = {
      text: way_in,
      way: readHandJoin(way_in) as HandWay,
      ...(intake === undefined ? {} : { intake }),
      ...(notes === true ? { notes } : {}),
      ...(last_call === true ? { lastCall: true } : {}),
      ...(operator_there === undefined ? {} : { operatorThere: operator_there }),
    };
    return acted(await meetingsOf(ctx).join(ctx.home, slug, wanted, changedBy(ctx)));
  },
};

const guestInput = z
  .strictObject({
    slug: oneInput.shape.slug,
    id: oneInput.shape.id.optional(),
    name: z
      .string()
      .max(200)
      .refine((name) => !!guestKey(name)),
    deny: z.boolean().default(false),
    expect: z.boolean().default(false),
  })
  .refine(({ deny, expect }) => !(deny && expect));

export const meetingsAdmitOperation: Operation<typeof guestInput, typeof actionOutput> = {
  name: 'meetings.admit',
  description:
    'Admit or deny one waiting guest by display name, or allow one future knock in a running hosted meeting.',
  input: guestInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, ...decision }) => guestConfirmation(slug, decision),
    scriptable: true,
  },
  async handler(ctx, { slug, ...decision }) {
    return acted(await meetingsOf(ctx).admit(ctx.home, slug, decision, changedBy(ctx)));
  },
};

const toolInput = z.strictObject({
  ...oneInput.shape,
  action: z.enum(['end_for_all', 'remove_recorders', 'remove_person', 'disruption', 'overstay']),
  person: z.string().trim().min(1).max(120).optional(),
});
const toolOutput = z.strictObject({ result: z.enum(['removed', 'warned', 'ended', 'cleared']) });
export const meetingsToolOperation: Operation<typeof toolInput, typeof toolOutput> = {
  name: 'meetings.tool',
  description:
    'Use a host control or report disruption or overstay for a warning, then removal on repetition. Display names do not prove identity.',
  input: toolInput,
  output: toolOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  confirm: { required: () => true, describe: (input) => confirmation(input.slug, input), scriptable: true },
  async handler(ctx, { slug, ...input }) {
    const result = await meetingsOf(ctx).tool?.(ctx.home, slug, input, changedBy(ctx));
    if (!result || result === 'unavailable')
      throw new RefusedOperationError(
        'Host control unavailable. Check the meeting, permission and exact participant name.',
      );
    return { result };
  },
};
const hereInput = z.strictObject({
  ...oneInput.shape,
  /** The name on the operator's own tile, as the live view shows it: "This is me". */
  name: z.string().trim().min(1).max(120).optional(),
});
export const meetingsHereOperation: Operation<typeof hereInput, typeof actionOutput> = {
  name: 'meetings.here',
  description:
    'Tell the receptionist that you are in the running meeting yourself. With name, the name on your own tile there as the live view shows it, that person is you for this meeting: your voice can then tell it to be quiet, to speak again or to only take notes, and the name is kept for the next time (meetings.cover.operator_names). A running cover meeting is handed back to you.',
  input: hereInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, name }) {
    const result = await meetingsOf(ctx).here?.(ctx.home, slug, { id, name }, changedBy(ctx));
    if (!result) throw new RefusedOperationError('The running service is required.');
    return acted(result);
  },
};

const leaveInput = z.strictObject({ ...oneInput.shape, handed_over: z.boolean().default(false) });

/** Leaves a meeting in progress, or stops a join under way. */
export const meetingsLeaveOperation: Operation<typeof leaveInput, typeof actionOutput> = {
  name: 'meetings.leave',
  description:
    'Leave a meeting in progress, or stop joining one. It needs the running service. Say handed_over when you are in the meeting yourself now. Asking again changes nothing.',
  input: leaveInput,
  output: actionOutput,
  surfaces: { cli: true, api: true, mcp: false },
  slugArg: 'slug',
  scopes: ['write'],
  mutates: true,
  async handler(ctx, { slug, id, handed_over }) {
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    return acted(await meetingsOf(ctx).leave(ctx.home, slug, { id, handedOver: handed_over }, by));
  },
};

const joinerOutput = z.strictObject({
  receptionist: z.string(),
  adapter: z.string(),
  changed: z.boolean(),
  revision: z.number(),
  next: z.string(),
});

const joinerChanged = (adapter: string, result: SettingsChangeResult) => {
  if (!result.ok) throw new RefusedOperationError(result.reason);
  const { receptionist, changed, revision } = result;
  return { receptionist, adapter, changed, revision, next: `cardea settings show ${receptionist}` };
};

/** An adapter that is a way to a meeting's words: a channel, or the transcripts of a meeting service. */
const wayAdapterField = z
  .string()
  .max(64)
  .regex(
    /^(?:channel|meeting_transcript)\.[a-z0-9][a-z0-9_-]*$/,
    'a way into meetings looks like channel.example or meeting_transcript.example; run cardea adapters list',
  );
const readsAfterwards = (adapter: string) => adapter.startsWith('meeting_transcript.');

const addInput = z.strictObject({
  slug: slugField,
  adapter: wayAdapterField,
  settings: adapterSettingsField.optional(),
});

const joinerText = ({ slug, adapter, settings }: z.infer<typeof addInput>): string =>
  readsAfterwards(adapter)
    ? `Let ${slug} fetch what a meeting service wrote down itself, for a meeting it could not hear: every line that was said in it is then stored here. How: ${adapterName(adapter)}. What it needs, you start or type next.`
    : `Let ${slug} join meetings${z.email().safeParse(settings?.google_account).success ? ` as ${settings?.google_account}` : ''}, which means what is said in them is heard here. How: ${adapterName(adapter)}. What it needs, you start or type next.`;

/** Adds one way to join meetings by their link. */
export const meetingsJoinersAddOperation: Operation<typeof addInput, typeof joinerOutput> = {
  name: 'meetings.joiners.add',
  description:
    'Add a way to join meetings by their link. Its secrets are typed at the terminal: over the API and MCP this creates a pending approval, and the person who approves it with cardea approve types them. Never send a secret in the request.',
  input: addInput,
  output: joinerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  class: 'approval_required',
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  approvalSummary: byName(joinerText),
  confirm: {
    required: () => true,
    describe: joinerText,
    scriptable: false,
  },
  terminalSecrets: ({ adapter, settings }, services) =>
    (services.meetings?.secretFields(adapter) ?? []).filter(
      (field) => field.name !== 'GOOGLE_PASSWORD' || !!settings?.google_account,
    ),
  terminalSetup: async (home, { slug, adapter, settings }, services) =>
    services.meetings?.joinerSetup(home, { slug, adapter, settings: settings ?? {} }),
  async handler(ctx, { slug, adapter, settings }) {
    // A joiner that draws on the operator's own screen (a visible window) is only ever chosen at the
    // terminal, whichever surface asked (PANT-3218).
    if (settings?.display === 'desktop' && surfaceOf(ctx) !== 'cli') {
      throw new RefusedOperationError(
        'display desktop opens Chrome on your own screen, so it is chosen at the terminal only: run cardea meetings joiners add there. Nothing changed.',
      );
    }
    const { typedConfirmation: _none, ...by } = changedBy(ctx);
    const wanted = { slug, adapter, settings: settings ?? {}, secrets: ctx.secrets ?? new Map() };
    return joinerChanged(adapter, await meetingsOf(ctx).addJoiner(ctx.home, wanted, by));
  },
};

const accountInput = z.strictObject({ slug: slugField });
const accountOutput = z.strictObject({
  status: z.enum(['signed_in', 'signed_out', 'challenge', 'unknown']),
  checked_at: z.string(),
  challenge: z.enum(['challenge:code', 'challenge:phone', 'challenge:captcha', 'challenge:verify']).optional(),
});
export const joinerStatus: Operation<typeof accountInput, typeof accountOutput> = {
  name: 'meetings.joiners.status',
  description: 'Check the dedicated Google profile. Status is cached for six hours.',
  input: accountInput,
  output: accountOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  handler: (ctx, { slug }) => meetingsOf(ctx).account(ctx.home, slug, false),
};
const signInText = ({ slug }: z.infer<typeof accountInput>): string =>
  `Sign ${slug} in to its Google account for meetings, with the password stored for it.`;

export const joinerSignIn: Operation<typeof accountInput, typeof accountOutput> = {
  name: 'meetings.joiners.sign_in',
  description: 'Sign in the dedicated Google profile once with its bound secret. Stop at any challenge.',
  input: accountInput,
  output: accountOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  class: 'approval_required',
  approvalSummary: byName(signInText),
  confirm: {
    required: () => true,
    describe: signInText,
    scriptable: false,
  },
  handler: (ctx, { slug }) => meetingsOf(ctx).account(ctx.home, slug, true),
};

const removeInput = z.strictObject({ slug: slugField, adapter: wayAdapterField });

/** Removes one way to join meetings by their link, with its secrets. */
export const meetingsJoinersRemoveOperation: Operation<typeof removeInput, typeof joinerOutput> = {
  name: 'meetings.joiners.remove',
  description: 'Remove a way to join meetings by their link, and delete its secrets. A meeting it is in now goes on.',
  input: removeInput,
  output: joinerOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['admin'],
  mutates: true,
  confirm: {
    required: () => true,
    describe: ({ slug, adapter }) =>
      readsAfterwards(adapter)
        ? `Stop ${slug} fetching transcripts through ${adapter}, and delete its secrets.`
        : `Stop ${slug} joining meetings through ${adapter}, and delete its secrets.`,
    scriptable: true,
  },
  async handler(ctx, { slug, adapter }) {
    return joinerChanged(adapter, await meetingsOf(ctx).removeJoiner(ctx.home, { slug, adapter }, changedBy(ctx)));
  },
};

const waysInput = z.strictObject({ slug: slugField });
const waysOutput = z.strictObject({
  receptionist: z.string(),
  services: z.array(
    z.strictObject({
      service: z.enum(MEETING_SERVICES),
      name: z.string(),
      /** The setting that holds the order. */
      setting: z.string(),
      /** `own`: chosen for this service. `general`: it goes by meetings.order, as before. */
      order: z.enum(['own', 'general']),
      ways: z.array(
        z.strictObject({
          way: z.enum(WAY_KINDS),
          adapter: z.string().nullable(),
          set_up: z.boolean(),
          needs: z.string().nullable(),
          skipped_because: z.string().nullable(),
        }),
      ),
      recommended: z.array(z.enum(WAY_KINDS)),
      /** The recommended order is another one, and this service has none of its own yet. */
      offered: z.boolean(),
      /** Whether "Take notes in my meetings" is for its meetings. */
      notes: z.boolean(),
    }),
  ),
});

/** The order of the ways into the meetings of each service, and what each still needs. */
export const meetingsWaysOperation: Operation<typeof waysInput, typeof waysOutput> = {
  name: 'meetings.ways',
  description:
    'For each meeting service, the ways into its meetings in the order they are tried, which of them are set up and what the others would need, the recommended order, and whether notes are taken in your meetings there. Change an order with settings.set: meetings.orders.google_meet, meetings.orders.zoom, meetings.orders.teams or meetings.orders.webex, with the ways separated by commas; and the services for notes with meetings.notes_services. Both wait for approval.',
  input: waysInput,
  output: waysOutput,
  surfaces: { cli: true, api: true, mcp: true },
  slugArg: 'slug',
  scopes: ['read'],
  mutates: false,
  async handler(ctx, { slug }) {
    const services = await meetingsOf(ctx).ways?.(ctx.home, slug);
    if (services === undefined) throw new RefusedOperationError('The ways into meetings are not in this build.');
    return {
      receptionist: slug,
      services: services.map(({ ways, ...one }) => ({
        ...one,
        setting: `meetings.orders.${one.service}`,
        ways: ways.map(({ way, adapter, setUp, needs, passedOver }) => ({
          way,
          adapter,
          set_up: setUp,
          needs,
          skipped_because: passedOver,
        })),
      })),
    };
  },
};

export const MEETINGS_OPERATIONS = [
  meetingsListOperation,
  meetingsShowOperation,
  meetingsApproveOperation,
  meetingsDeclineOperation,
  meetingsJoinOperation,
  meetingsAdmitOperation,
  meetingsToolOperation,
  meetingsHereOperation,
  meetingsLeaveOperation,
  meetingsOpenOperation,
  meetingsJoinersAddOperation,
  meetingsJoinersRemoveOperation,
  joinerStatus,
  joinerSignIn,
  meetingsWaysOperation,
] as const;
