// From the drafts of a setup interview to the receptionists they describe (S16-10, D105): one card per
// receptionist, the answers that were assumed marked as such, the person's edits laid over them, and the
// connections the drafts need, in the order they are asked. Pure: nothing is applied here. The words in a
// draft came from a conversation and are data; only the edits a person typed, and the fixed rules below,
// decide what is created. Every protected setting a card holds is listed, so it is applied only after a
// person confirms the whole batch at the terminal (D41).
import { DEFAULT_MEMORY_ADAPTER, TYPE_PRESETS } from '../settings/presets.js';
import { REACH_BROWSER_VOICE_KEY, REACH_PHONE_KEY } from '../wizard/steps/reach.js';
import { RECORDING_AUDIO_KEY } from '../wizard/steps/recording.js';
import { SOUND_KEY } from '../wizard/steps/sound.js';
import { answerOf, type Checklist, given } from './checklist.js';
import { type DraftView, draftsOf, openQuestionsOf } from './draft.js';

/**
 * The connections the wizard goes on with after the interview, in this order (D105):
 * - `calendar`: only when a receptionist holds or books meetings;
 * - `reach`: a number to call, or a meeting account to invite, so callers reach it at all;
 * - `mail`: where the messages it takes go, when the interview said which calls go to a person;
 * - `contacts`: the team's own people, when a receptionist answers the team.
 * One the install has already connected is kept, and the interview's receptionists use it.
 */
export const CONNECTIONS = ['calendar', 'reach', 'mail', 'contacts'] as const;
export type Connection = (typeof CONNECTIONS)[number];

export const BOOKING_MODES = ['off', 'hold', 'book'] as const;
export type BookingMode = (typeof BOOKING_MODES)[number];
export const AUDIENCES = ['outside', 'inside'] as const;
export type Audience = (typeof AUDIENCES)[number];

/** What a person changed on one card before confirming; anything left out stays as drafted. */
export interface IntakeEdit {
  /** The draft id, such as `r1`. */
  id: string;
  /** Leave this one out. */
  skip?: boolean;
  slug?: string;
  brand?: string;
  blurb?: string;
  sound?: string;
  booking?: BookingMode;
  levels?: string[];
  audience?: Audience;
  /** Let it answer callers; a draft never does on its own. */
  answering?: boolean;
  /** Record call audio; off unless a person turns it on here. */
  recording?: boolean;
}

export interface PlannedReceptionist {
  id: string;
  label: string;
  slug: string;
  brand: string;
  blurb: string;
  type: string;
  sound?: string;
  booking: BookingMode;
  levels: string[];
  audience?: Audience;
  answering: boolean;
  recording: boolean;
  /** The memory adapter it starts on; a team type has no preset, so it gets the built-in one. */
  memory: string;
  /** Whether everything read back was agreed to. */
  confirmed: boolean;
  /** Every answer that applies to it; `assumed` ones nobody said. */
  items: DraftView['items'];
  /** The fields a person changed on this card. */
  edited: string[];
  open: string[];
}

export interface PlannedConnection {
  connection: Connection;
  /** Fixed text: why the drafts need it. */
  why: string;
  /** The install already has it; it is kept. */
  connected: boolean;
}

export interface IntakePlan {
  receptionists: PlannedReceptionist[];
  /** Draft ids a person left out. */
  skipped: string[];
  connections: PlannedConnection[];
  /** The company-wide questions still open. */
  open: string[];
}

export class IntakeEditError extends Error {}

const BRAND_FALLBACK = 'Receptionist';

function audienceOf(list: Checklist, draft: DraftView): Audience | undefined {
  const one = list.receptionists.find(({ id }) => id === draft.id);
  const choice = one === undefined ? undefined : answerOf(list, one, 'levels')?.choice;
  // `both` keeps the grants as they are: neither wall is put up.
  return choice === 'outside' || choice === 'inside' ? choice : undefined;
}

function card(list: Checklist, draft: DraftView, edit: IntakeEdit | undefined): PlannedReceptionist {
  const { answers } = draft.setup;
  const edited = Object.keys(edit ?? {}).filter((key) => key !== 'id' && key !== 'skip');
  const audience = edit?.audience ?? audienceOf(list, draft);
  const sound = edit?.sound ?? answers[SOUND_KEY];
  const type = answers.type ?? 'full';
  return {
    id: draft.id,
    label: draft.label,
    slug: edit?.slug ?? draft.slug,
    brand: edit?.brand ?? answers.brand ?? (draft.label.trim() || BRAND_FALLBACK),
    blurb: edit?.blurb ?? answers.blurb ?? '',
    type,
    ...(sound === undefined ? {} : { sound }),
    booking: edit?.booking ?? draft.setup.booking?.mode ?? 'off',
    levels: edit?.levels ?? draft.levels,
    ...(audience === undefined ? {} : { audience }),
    answering: edit?.answering ?? false,
    // The interview does not ask about recording: the card says it is off, and a person may turn it on.
    recording: edit?.recording ?? false,
    memory:
      (TYPE_PRESETS as Readonly<Record<string, { memory: string | null } | undefined>>)[type]?.memory ??
      DEFAULT_MEMORY_ADAPTER,
    confirmed: draft.confirmed,
    items: draft.items,
    edited,
    open: draft.open,
  };
}

/** What the kept receptionists need connected, in the fixed order, each marked when the install already has it. */
export function connectionsOf(
  list: Checklist,
  kept: readonly PlannedReceptionist[],
  connected: ReadonlySet<Connection>,
): PlannedConnection[] {
  if (kept.length === 0) return [];
  const why: Partial<Record<Connection, string>> = {};
  if (kept.some(({ booking }) => booking !== 'off')) why.calendar = 'A receptionist holds or books meetings.';
  why.reach = 'Callers reach a receptionist on a number or by inviting it to a meeting.';
  if (list.company.hand_over !== undefined || given('hand_over_to', list.company.hand_over_to) !== undefined) {
    why.mail = 'Messages for a person are sent on.';
  }
  if (kept.some(({ audience, levels }) => audience === 'inside' || levels.some((level) => level !== 'public'))) {
    why.contacts = 'A receptionist answers the team, so it needs to know who is on it.';
  }
  return CONNECTIONS.flatMap((connection) => {
    const reason = why[connection];
    return reason === undefined ? [] : [{ connection, why: reason, connected: connected.has(connection) }];
  });
}

/**
 * The cards and connections of an interview with a person's edits laid over them. `taken` are the
 * receptionists the install has; a slug of theirs, or one used twice, is refused, as is an edit of a
 * receptionist the interview has not drafted.
 */
export function planIntake(
  list: Checklist,
  taken: readonly string[],
  edits: readonly IntakeEdit[] = [],
  connected: ReadonlySet<Connection> = new Set(),
): IntakePlan {
  const drafts = draftsOf(list, taken);
  const byId = new Map<string, IntakeEdit>();
  for (const edit of edits) {
    if (!drafts.some(({ id }) => id === edit.id)) {
      throw new IntakeEditError(`There is no receptionist ${edit.id} in that interview; run cardea intake review.`);
    }
    if (byId.has(edit.id)) throw new IntakeEditError(`Receptionist ${edit.id} is edited twice; give one edit each.`);
    byId.set(edit.id, edit);
  }
  const skipped = drafts.filter(({ id }) => byId.get(id)?.skip === true).map(({ id }) => id);
  const receptionists = drafts.filter(({ id }) => !skipped.includes(id)).map((d) => card(list, d, byId.get(d.id)));
  const used = new Set(taken);
  for (const one of receptionists) {
    if (used.has(one.slug)) {
      throw new IntakeEditError(`The short name ${one.slug} is taken; give ${one.id} another slug.`);
    }
    used.add(one.slug);
  }
  return {
    receptionists,
    skipped,
    connections: connectionsOf(list, receptionists, connected),
    open: openQuestionsOf(list),
  };
}

/**
 * The setup answers a card's receptionist is made with. How callers reach it is a connection asked after
 * the batch (D105), so both ways start off here, as does recording unless the card turns it on.
 */
export function creationAnswersOf(one: PlannedReceptionist): Record<string, string | boolean> {
  return {
    slug: one.slug,
    brand: one.brand,
    blurb: one.blurb,
    type: one.type,
    ...(one.sound === undefined ? {} : { [SOUND_KEY]: one.sound }),
    [RECORDING_AUDIO_KEY]: one.recording,
    'adapters.memory': one.memory,
    [REACH_PHONE_KEY]: false,
    [REACH_BROWSER_VOICE_KEY]: false,
  };
}

/** The settings a card changes after its receptionist is made, in the order they are set. All but answering off are protected. */
export function settingsOf(one: PlannedReceptionist): { key: string; value: string }[] {
  return [
    // The wall first: an outside persona refuses internal levels, and an inside one may then be given them.
    ...(one.audience === undefined ? [] : [{ key: 'persona.audience', value: one.audience }]),
    { key: 'knowledge.levels', value: one.levels.join(',') },
    ...(one.booking === 'off' ? [] : [{ key: 'booking.mode', value: one.booking }]),
    ...(one.answering ? [{ key: 'response_rules.may_respond', value: 'true' }] : []),
  ];
}

const CONNECTION_TITLES: Readonly<Record<Connection, string>> = Object.freeze({
  calendar: 'calendar',
  reach: 'number or meeting account',
  mail: 'mail',
  contacts: 'contacts',
});

export const connectionTitle = (connection: Connection): string => CONNECTION_TITLES[connection];

/** The next command for one connection of the first receptionist made; kept ones need none. */
export function nextOf(connection: Connection, slug: string): string {
  switch (connection) {
    case 'calendar':
      return `cardea settings wizard ${slug} calendar`;
    case 'reach':
      return `cardea settings wizard ${slug} phone`;
    case 'mail':
      return `cardea settings wizard ${slug} email`;
    case 'contacts':
      return `cardea contacts import ${slug} <file>`;
  }
}

/** Their words as one line of plain text: no control or direction characters reach the terminal. */
const line = (text: string): string =>
  JSON.stringify(text).replace(
    /[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** The terminal view of a plan: one card each, assumed answers marked, then the protected changes and the connections. */
export function planText(plan: IntakePlan): string {
  const out: string[] = [];
  if (plan.receptionists.length === 0) return 'No receptionist to create: every draft is left out.';
  out.push(`Create ${plan.receptionists.length} receptionist${plan.receptionists.length === 1 ? '' : 's'}:`);
  for (const one of plan.receptionists) {
    out.push('', `[${one.id}] ${one.slug}${one.confirmed ? '' : ' (not all of the read-back was agreed to)'}`);
    out.push(`  brand: ${line(one.brand)}`, `  blurb: ${line(one.blurb)}`, `  type: ${one.type}`);
    if (one.sound !== undefined) out.push(`  sound: ${one.sound}`);
    out.push(`  memory: ${one.memory}`);
    out.push(`  recording: ${one.recording ? 'call audio recorded, callers told' : 'off, a transcript only'}`);
    out.push('  protected, applied only on your yes:');
    for (const { key, value } of settingsOf(one)) out.push(`    ${key} -> ${value}`);
    if (!one.answering) out.push('    answering stays off');
    for (const item of one.items) {
      out.push(`  ${item.state === 'assumed' ? '(assumed) ' : ''}${item.item}: ${line(item.value)}`);
    }
    if (one.edited.length > 0) out.push(`  edited: ${one.edited.join(', ')}`);
  }
  if (plan.skipped.length > 0) out.push('', `Left out: ${plan.skipped.join(', ')}`);
  if (plan.connections.length > 0) {
    out.push('', 'Then connect, in this order:');
    for (const { connection, why, connected } of plan.connections) {
      out.push(`  ${connectionTitle(connection)}: ${connected ? 'already connected, kept' : why}`);
    }
  }
  return out.join('\n');
}
