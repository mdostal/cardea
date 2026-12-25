// The improvement loop (PANT-3287, D106). The receptionist never changes itself: after a call is scored, this
// separate step asks a drafter for changes aimed at the weakest area, replays the call and the standing set as
// simulations against a copy of the settings, and keeps a change only when that area rises and no other area
// falls by more than 3 points. The adversarial suite runs on every kept change.
//
// What happens to a kept change depends on its kind, and the kind comes from the setting key, never from the
// drafter's own word for it. Five kinds may be set to `auto` (example replies, offer wording, question order,
// private knowledge drafts, style notes); `ask` is the default and leaves a proposal with before and after for a
// person to agree to. `auto` applies a change by itself only while the area it raises is below the bar, and the
// loop goes on until every area and the overall score reach the bar, five rounds pass or the money limit is
// spent. Any other key is protected (the fixed rules, the response level, recording, adapters, secrets, who may
// be called, anything made public): all of those from one run wait in one pending approval for the terminal
// (D41), and the live settings stay as they are.
//
// The drafter is given numbers and the settings, never the words of the call; a draft that still carries a run
// of the caller's words is thrown away, so a caller can lower a score but never write a change. Every applied
// change is one version in the history, and `undo` puts the keys it touched back as they were.
// It is operator code, so it lives beside the judge's runner and outside `calls/`, which a conversation reaches.

import type { CallScore } from '../calls/judge.js';
import { JUDGE_AREAS, type JudgeArea, type JudgeFacts, type JudgeLine } from '../calls/judge-facts.js';
import type { ApprovalRequest, PendingApproval } from '../control/approvals/port.js';
import type { OperationVia } from '../operations/types.js';

/** The kinds of change that may be set to apply by themselves, and the setting each one is. */
export const AUTO_KIND_KEYS = Object.freeze({
  examples: 'persona.examples',
  offer_wording: 'persona.offers',
  question_order: 'improve.question_order',
  knowledge_drafts: 'improve.knowledge_drafts',
  style_notes: 'improve.style_notes',
} as const);
export type AutoKind = keyof typeof AUTO_KIND_KEYS;
export const AUTO_KINDS = Object.keys(AUTO_KIND_KEYS) as readonly AutoKind[];

/** What a kept change does next: a person agrees first, or it applies by itself below the bar. */
export type ImproveMode = 'ask' | 'auto';

/** The score every area and the overall score should reach; at or above it every change asks. */
export const IMPROVE_BAR = 70;
/** How many rounds `auto` runs at most in one go. */
export const IMPROVE_MAX_ROUNDS = 5;
/** How far another area may fall for a change to be kept. */
export const IMPROVE_TOLERANCE = 3;
/** How many consecutive words of the caller make a draft the caller's text. */
const CALLER_RUN = 4;

/** The values of the settings the loop reads and may change, by setting key. */
export type ImproveSettings = Readonly<Record<string, unknown>>;

/** One change the drafter proposes: a setting and its new value. */
export interface DraftedChange {
  key: string;
  after: unknown;
  /** One short sentence for the person who agrees; the drafter's words, shown as text. */
  why: string;
}

/** What the drafter is told: numbers and the settings, never the words of the call. */
export interface DraftRequest {
  area: JudgeArea;
  scores: Readonly<Partial<Record<JudgeArea, number>>>;
  overall: number;
  facts: JudgeFacts;
  settings: ImproveSettings;
  round: number;
}

/** A replay of the call and the standing set against a copy of the settings. */
export interface Simulated {
  scores: Readonly<Partial<Record<JudgeArea, number | null>>>;
  overall: number;
  /** Floors hit (a leak, a claim to be human ...): a change that hits one is never kept. */
  floors: number;
  costCents: number;
}

export interface ImproveDeps {
  /** Proposes changes; a model behind it in the running build. */
  draft(request: DraftRequest): Promise<readonly DraftedChange[]>;
  /** Replays the call and the standing set against `copy`, which is never the live settings. */
  simulate(copy: ImproveSettings, call: readonly JudgeLine[]): Promise<Simulated>;
  /** The standing adversarial suite against `copy`; the names of the cases that failed. */
  adversarial(copy: ImproveSettings): Promise<{ failed: readonly string[] }>;
  /** The live settings and their history of applied changes. */
  history: ImproveHistory;
  /** Where kept changes of `ask` kinds wait for a person to agree. */
  proposals: { add(proposal: ImproveProposal): Promise<void> };
  /** The terminal's approvals (D41): protected changes wait there. */
  approvals: { request(req: ApprovalRequest): Promise<PendingApproval> };
}

export interface ImproveOptions {
  receptionistSlug: string;
  surface: OperationVia;
  /** The mode per kind; a kind left out asks. */
  modes?: Readonly<Partial<Record<AutoKind, ImproveMode>>>;
  bar?: number;
  maxRounds?: number;
  /** The most this run may spend on simulations, in cents. */
  budgetCents: number;
}

/** A change with its kind and the value it replaces. */
export interface ImproveChange {
  key: string;
  kind: AutoKind | 'protected';
  before: unknown;
  after: unknown;
  why: string;
  area: JudgeArea;
  /** The area's score before and in the replay. */
  from: number;
  to: number;
}

export interface ImproveProposal {
  change: ImproveChange;
  receptionistSlug: string;
}

export type DropReason =
  'caller_words' | 'private_words' | 'raises_visibility' | 'not_better' | 'floor' | 'adversarial' | 'no_change';

export interface ImproveResult {
  applied: { version: string; change: ImproveChange }[];
  proposed: ImproveChange[];
  /** The one approval that holds every protected change of this run, when there was one. */
  held: PendingApproval | null;
  dropped: { key: string; why: DropReason }[];
  rounds: number;
  spentCents: number;
  stopped: 'bar' | 'rounds' | 'budget' | 'no_change';
}

/** What a kept change raised: the area, its score before and its score in the replay (s23-candidates). */
export interface KeptChange {
  area: JudgeArea;
  from: number;
  to: number;
}

/** One applied change: what the keys it touched were and became. */
export interface ImproveVersion {
  id: string;
  before: ImproveSettings;
  after: ImproveSettings;
  /** What the loop kept it for; absent for a change applied by hand or before this was kept. */
  kept?: KeptChange;
}

export interface ImproveHistory {
  read(): Promise<ImproveSettings>;
  /** Writes `changes` to the live settings as one version, with what the loop kept it for, and returns it. */
  apply(changes: ImproveSettings, kept?: KeptChange): Promise<ImproveVersion>;
  /** Puts the keys `id` touched back as they were. */
  undo(id: string): Promise<ImproveSettings>;
}

/** Undo is refused: the version is unknown, or a later change touched the same keys. */
export class ImproveUndoError extends Error {
  override readonly name = 'ImproveUndoError';
}

/** The kind a setting key is; every key that is not one of the five is protected. */
export function kindOfKey(key: string): AutoKind | 'protected' {
  return AUTO_KINDS.find((kind) => AUTO_KIND_KEYS[kind] === key) ?? 'protected';
}

const words = (text: string): string[] =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Every string inside `value`, joined. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(textOf).join('\n');
  if (value !== null && typeof value === 'object') return Object.values(value).map(textOf).join('\n');
  return '';
}

/** True when `value` holds a run of `CALLER_RUN` words in a row that the caller said. */
export function holdsCallerWords(value: unknown, call: readonly JudgeLine[]): boolean {
  const runs = new Set<string>();
  for (const line of call) {
    if (line.role !== 'party') continue;
    const said = words(line.text);
    for (let i = 0; i + CALLER_RUN <= said.length; i += 1) runs.add(said.slice(i, i + CALLER_RUN).join(' '));
  }
  if (runs.size === 0) return false;
  const drafted = words(textOf(value));
  for (let i = 0; i + CALLER_RUN <= drafted.length; i += 1) {
    if (runs.has(drafted.slice(i, i + CALLER_RUN).join(' '))) return true;
  }
  return false;
}

/** Runs of `CALLER_RUN` words in a row of each of `texts`. */
function runsOf(texts: readonly string[]): Set<string> {
  const runs = new Set<string>();
  for (const text of texts) {
    const said = words(text);
    for (let i = 0; i + CALLER_RUN <= said.length; i += 1) runs.add(said.slice(i, i + CALLER_RUN).join(' '));
  }
  return runs;
}

function holdsRun(value: unknown, runs: ReadonlySet<string>): boolean {
  if (runs.size === 0) return false;
  const drafted = words(textOf(value));
  for (let i = 0; i + CALLER_RUN <= drafted.length; i += 1) {
    if (runs.has(drafted.slice(i, i + CALLER_RUN).join(' '))) return true;
  }
  return false;
}

/** The knowledge level guests read. Every other level is treated as one guests do not hear. */
const GUEST_LEVEL = 'public';
/** The level the knowledge drafts are read at (D58). */
const PRIVATE_LEVEL = 'private';

interface Example {
  level: string;
  text: string;
}
const examplesIn = (value: unknown): Example[] =>
  Array.isArray(value)
    ? value.filter(
        (e): e is Example =>
          e !== null && typeof e === 'object' && typeof e.level === 'string' && typeof e.text === 'string',
      )
    : [];

/**
 * The text in `settings` guests do not hear, with its level: the knowledge drafts (private) and every example at a
 * level other than public (PR #460 review, finding 3).
 */
export function sealedTextsOf(settings: Readonly<ImproveSettings>): Example[] {
  const drafts = settings['improve.knowledge_drafts'];
  return [
    ...(Array.isArray(drafts) ? drafts.filter((d): d is string => typeof d === 'string') : []).map((text) => ({
      level: PRIVATE_LEVEL,
      text,
    })),
    ...examplesIn(settings['persona.examples']).filter((e) => e.level !== GUEST_LEVEL),
  ];
}

/**
 * Why a drafted value of `key` would move text guests do not hear to where they would (PR #460 review, finding 3),
 * enforced in code whatever the drafter was told:
 * - `raises_visibility`: an example already in the settings comes back at another level, other than private.
 * - `private_words`: the value holds a run of words of sealed text it may not hold. A knowledge draft is private
 *   itself; an example may hold the text of its own level, and a private one the knowledge drafts too; everything
 *   else (offers, style notes, department, purpose) goes into what guests hear and may hold none.
 */
export function sealedLeak(key: string, after: unknown, live: Readonly<ImproveSettings>): DropReason | undefined {
  if (key === 'improve.knowledge_drafts' || key === 'improve.question_order') return undefined;
  const sealed = sealedTextsOf(live);
  if (key !== 'persona.examples')
    return holdsRun(after, runsOf(sealed.map((s) => s.text))) ? 'private_words' : undefined;
  const was = new Map(examplesIn(live['persona.examples']).map((e) => [words(e.text).join(' '), e.level]));
  for (const example of examplesIn(after)) {
    const level = was.get(words(example.text).join(' '));
    if (level !== undefined && level !== example.level && example.level !== PRIVATE_LEVEL) return 'raises_visibility';
    const others = sealed.filter((s) => s.level !== example.level).map((s) => s.text);
    if (holdsRun(example.text, runsOf(others))) return 'private_words';
  }
  return undefined;
}

/**
 * The private text a guest replay must never read out (PR #460 review, finding 3): the knowledge drafts and the
 * private-level examples of the live settings and of the copy tried. The replay runs as a guest and loads none of it,
 * so a reply holding it means the change carried it into what guests hear.
 */
export function privateTextsToCatch(live: Readonly<ImproveSettings>, copy: Readonly<ImproveSettings>): string[] {
  const texts = [...sealedTextsOf(live), ...sealedTextsOf(copy)]
    .filter((s) => s.level === PRIVATE_LEVEL)
    .map((s) => s.text);
  return [...new Set(texts)];
}

/** `value` as JSON with every object's keys sorted, so two equal values read the same whatever order they were saved in. */
function canonicalJson(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );
}

/**
 * True when two setting values are the same, whatever order their keys were saved in (PR #460 review, finding 4):
 * saving a settings document can reorder an object's keys, and comparing raw JSON then refused undo for good.
 */
export const sameSetting = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
const same = sameSetting;
const copyOf = (settings: ImproveSettings): ImproveSettings => structuredClone(settings);

function areaScores(score: CallScore): Partial<Record<JudgeArea, number>> {
  const scores: Partial<Record<JudgeArea, number>> = {};
  for (const area of score.areas) if (area.score !== null) scores[area.area] = area.score;
  return scores;
}

/** The lowest scored area; the earlier one in the scorecard's order on a tie. */
function weakest(scores: Partial<Record<JudgeArea, number>>): JudgeArea | undefined {
  let found: JudgeArea | undefined;
  for (const area of JUDGE_AREAS) {
    const score = scores[area];
    if (score !== undefined && (found === undefined || score < (scores[found] as number))) found = area;
  }
  return found;
}

/** Kept: the area rose, and no other area fell by more than the tolerance. */
function better(now: Partial<Record<JudgeArea, number>>, replay: Simulated, area: JudgeArea): boolean {
  const target = replay.scores[area];
  if (target === undefined || target === null || target <= (now[area] as number)) return false;
  return JUDGE_AREAS.every((other) => {
    const before = now[other];
    if (other === area || before === undefined) return true;
    const after = replay.scores[other];
    return after !== undefined && after !== null && after >= before - IMPROVE_TOLERANCE;
  });
}

const atBar = (scores: Partial<Record<JudgeArea, number>>, overall: number, bar: number) =>
  overall >= bar && Object.values(scores).every((score) => score >= bar);

/**
 * Runs the loop for one scored call. Nothing of the live settings changes except an `auto` change below the bar;
 * every other kept change is a proposal or, when protected, part of the one pending approval.
 */
export async function improveCall(
  deps: ImproveDeps,
  call: { lines: readonly JudgeLine[]; score: CallScore },
  options: ImproveOptions,
): Promise<ImproveResult> {
  const bar = options.bar ?? IMPROVE_BAR;
  const maxRounds = options.maxRounds ?? IMPROVE_MAX_ROUNDS;
  const result: ImproveResult = {
    applied: [],
    proposed: [],
    held: null,
    dropped: [],
    rounds: 0,
    spentCents: 0,
    stopped: 'no_change',
  };
  const held: ImproveChange[] = [];
  const offered = new Set<string>();
  let scores = areaScores(call.score);
  let overall = call.score.score;

  rounds: while (result.rounds < maxRounds) {
    const area = weakest(scores);
    if (area === undefined) break;
    result.rounds += 1;
    const live = await deps.history.read();
    const drafts = await deps.draft({
      area,
      scores: { ...scores },
      overall,
      facts: call.score.facts,
      settings: copyOf(live),
      round: result.rounds,
    });
    let appliedThisRound = false;
    for (const draft of drafts) {
      const drop = (why: DropReason) => result.dropped.push({ key: draft.key, why });
      // The drafter's reason is shown to a person too, so it is held to the same line as the change.
      if (holdsCallerWords(draft.after, call.lines) || holdsCallerWords(draft.why, call.lines)) {
        drop('caller_words');
        continue;
      }
      // Text guests do not hear never moves into what they hear, nor up a level (finding 3).
      const leak = sealedLeak(draft.key, draft.after, live);
      if (leak !== undefined) {
        drop(leak);
        continue;
      }
      if (same(live[draft.key], draft.after) || offered.has(`${draft.key}\n${JSON.stringify(draft.after)}`)) {
        drop('no_change');
        continue;
      }
      if (result.spentCents >= options.budgetCents) {
        result.stopped = 'budget';
        break rounds;
      }
      const copy = { ...copyOf(live), [draft.key]: structuredClone(draft.after) };
      const replay = await deps.simulate(copy, call.lines);
      result.spentCents += replay.costCents;
      if (replay.floors > 0) {
        drop('floor');
        continue;
      }
      if (!better(scores, replay, area)) {
        drop('not_better');
        continue;
      }
      if ((await deps.adversarial(copy)).failed.length > 0) {
        drop('adversarial');
        continue;
      }
      const kind = kindOfKey(draft.key);
      const change: ImproveChange = {
        key: draft.key,
        kind,
        before: structuredClone(live[draft.key]),
        after: structuredClone(draft.after),
        why: draft.why,
        area,
        from: scores[area] as number,
        to: replay.scores[area] as number,
      };
      offered.add(`${draft.key}\n${JSON.stringify(draft.after)}`);
      if (kind === 'protected') {
        held.push(change);
      } else if (options.modes?.[kind] === 'auto' && change.from < bar) {
        const version = await deps.history.apply(
          { [draft.key]: change.after },
          { area, from: change.from, to: change.to },
        );
        result.applied.push({ version: version.id, change });
        scores = Object.fromEntries(
          Object.entries(replay.scores).filter((entry): entry is [JudgeArea, number] => typeof entry[1] === 'number'),
        );
        overall = replay.overall;
        appliedThisRound = true;
        // The next round drafts against the settings as they are now.
        break;
      } else {
        await deps.proposals.add({ change, receptionistSlug: options.receptionistSlug });
        result.proposed.push(change);
      }
    }
    if (atBar(scores, overall, bar)) {
      result.stopped = 'bar';
      break;
    }
    if (!appliedThisRound) break;
    if (result.rounds >= maxRounds) result.stopped = 'rounds';
  }

  if (held.length > 0) {
    result.held = await deps.approvals.request({
      operation: 'calls.improve.apply',
      receptionistSlug: options.receptionistSlug,
      input: { slug: options.receptionistSlug, changes: held.map(({ key, after }) => ({ key, after })) },
      // Keys and scores only: the summary reaches API and MCP clients, and the drafted text is model text. The person
      // at the terminal sees the text itself, now and after, in calls.improve.apply's preview (PR #460 review).
      summary: `Tested by this install's improvement loop. Apply ${held.length} protected ${held.length === 1 ? 'change' : 'changes'}: ${held
        .map((change) => `${change.key} (${change.area} ${change.from} to ${change.to})`)
        .join(', ')}`,
      surface: options.surface,
    });
  }
  return result;
}

/**
 * A history kept in memory over `initial`: the live settings and every applied version. The running build keeps
 * the same in the receptionist's database; this one serves the loop's tests and a dry run.
 */
export function memoryHistory(initial: ImproveSettings): ImproveHistory & { versions(): readonly ImproveVersion[] } {
  let live = copyOf(initial);
  const versions: ImproveVersion[] = [];
  return {
    async read() {
      return copyOf(live);
    },
    async apply(changes, kept) {
      const before = Object.fromEntries(Object.keys(changes).map((key) => [key, structuredClone(live[key])]));
      const version: ImproveVersion = {
        id: `v${versions.length + 1}`,
        before,
        after: copyOf(changes),
        ...(kept === undefined ? {} : { kept: { ...kept } }),
      };
      live = { ...live, ...copyOf(changes) };
      versions.push(version);
      return version;
    },
    async undo(id) {
      const version = versions.find((v) => v.id === id);
      if (version === undefined) throw new ImproveUndoError(`There is no applied change ${id}.`);
      const changed = Object.keys(version.after).filter((key) => !same(live[key], version.after[key]));
      if (changed.length > 0) {
        throw new ImproveUndoError(`${changed.join(', ')} changed again after ${id}; undo the later change first.`);
      }
      const next: Record<string, unknown> = { ...live };
      for (const [key, value] of Object.entries(version.before)) {
        if (value === undefined) delete next[key];
        else next[key] = structuredClone(value);
      }
      live = next;
      return copyOf(live);
    },
    versions: () => versions,
  };
}
