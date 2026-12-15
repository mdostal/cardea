// One card per caller (M6-02, D53): the short list of what a receptionist starts the caller's next call
// from. This module is the data and the rules of changing it, and nothing else: no model, no store.
//
// The model proposes changes and `applyChanges` applies them, so a model that forgets a line loses
// nothing. A line that is replaced keeps what it said before with its day. Every text on a card comes
// from what was said in a call: it is cleaned to one line, capped, and reaches a model only as memory data.
import { MEMORY_PART_MAX_CHARS } from '@cardea/conversation';
import { z } from 'zod';
import { cleanText } from './message.js';

/** The memory key of a contact's card. */
export const CARD_KEY = 'card';

export const CARD_KINDS = ['identity', 'contact', 'preference', 'project', 'date', 'promise', 'other'] as const;
export type CardKind = (typeof CARD_KINDS)[number];

export const CARD_PROVENANCES = ['model', 'operator'] as const;
export type CardProvenance = (typeof CARD_PROVENANCES)[number];

/** The most lines a card holds. */
export const CARD_MAX_LINES = 40;

/** The most characters of a rendered card. The rest of one memory item is for its label. */
export const CARD_MAX_CHARS = MEMORY_PART_MAX_CHARS - 40;

const NAME_MAX = 60;
const VALUE_MAX = 200;
const BY_MAX = 60;
/** Earlier values kept on a line, and calls a line names as its source. */
const BEFORE_MAX = 3;
const CALLS_MAX = 5;
const CHANGES_MAX = 40;

const isoDay = /^\d{4}-\d{2}-\d{2}$/;

const earlier = z.strictObject({ value: z.string(), at: z.string(), call: z.string() });

const cardLine = z.strictObject({
  id: z.number().int().positive(),
  kind: z.enum(CARD_KINDS),
  name: z.string(),
  value: z.string(),
  /** Who said it, in a few words: "the caller", "the receptionist" or a name. */
  by: z.string(),
  /** When the call it was said in ended, ISO 8601. */
  at: z.string(),
  /** The calls that said it, newest first. */
  calls: z.array(z.string()),
  /** The day the line is about, when it is about one. */
  on: z.string().regex(isoDay).optional(),
  /** When the promise was kept or the project was over. */
  done: z.string().optional(),
  /** What it said before, newest first. */
  before: z.array(earlier).optional(),
  /** Who wrote the line; omitted on cards written before operator edits existed. */
  provenance: z.enum(CARD_PROVENANCES).optional(),
  /** The receptionist that wrote this line (D58, S8-02). */
  receptionist: z.string().optional(),
});

const callerCard = z.strictObject({ v: z.literal(1), lines: z.array(cardLine) });

export type CardLine = z.infer<typeof cardLine>;
export type CallerCard = z.infer<typeof callerCard>;

export const isOperatorLine = (line: Pick<CardLine, 'provenance'>): boolean => line.provenance === 'operator';

export const EMPTY_CARD: CallerCard = Object.freeze({ v: 1, lines: [] });

/** A stored card; undefined for anything that is not one. */
export function readCard(value: unknown): CallerCard | undefined {
  const parsed = callerCard.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * What the model may propose. `line` is the number of a line it was shown. Everything but the kind of change
 * is optional: some models leave out what they do not use, and one such change must not cost the others.
 */
export const cardChange = z.object({
  op: z.enum(['add', 'replace', 'done']),
  line: z.number().optional(),
  kind: z.enum(CARD_KINDS).optional(),
  name: z.string().optional(),
  value: z.string().optional(),
  by: z.string().optional(),
  on: z.string().optional(),
});
export type CardChange = z.infer<typeof cardChange>;

/** The call the changes come from. */
export interface CardSource {
  id: string;
  endedAt: string;
  /** The receptionist that recorded this call (D58, S8-02). */
  receptionistId?: string;
}

const dayOf = (iso: string): string => iso.slice(0, 10);
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A subject has one state at a time. People who share a number have each their own name, address and wishes. */
const ONE_AT_A_TIME: ReadonlySet<CardKind> = new Set(['project', 'date', 'promise']);

function targetOf(lines: readonly CardLine[], change: CardChange, name: string): CardLine | undefined {
  const numbered = change.op === 'add' ? undefined : lines.find((line) => line.id === change.line);
  // A number of a line of another kind is a slip of the model, not a correction.
  if (numbered !== undefined && (change.kind === undefined || change.kind === numbered.kind)) return numbered;
  if (change.kind === undefined) return undefined;
  const modelLines = lines.filter((line) => !isOperatorLine(line));
  const named = modelLines.filter((line) => line.kind === change.kind && same(line.name, name));
  if (change.op === 'add' && !ONE_AT_A_TIME.has(change.kind)) {
    return named.find((line) => same(line.value, cleanText(change.value, VALUE_MAX) ?? ''));
  }
  return named.at(-1);
}

const keepBefore = (entries: NonNullable<CardLine['before']>): NonNullable<CardLine['before']> =>
  [...entries].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, BEFORE_MAX);

/** One line after one change. `older` is true for a call that ended before the one the line stands on. */
function changed(line: CardLine, change: CardChange, source: CardSource): CardLine {
  const older = source.endedAt < line.at;
  if (change.op === 'done') return older ? line : { ...line, done: source.endedAt };
  const value = cleanText(change.value, VALUE_MAX);
  if (value === undefined) return line;
  if (same(value, line.value)) {
    const calls = [source.id, ...line.calls.filter((id) => id !== source.id)].slice(0, CALLS_MAX);
    return { ...line, calls, at: older ? line.at : source.endedAt };
  }
  const before = line.before ?? [];
  // A call from before the line was said (a retry, or cards built from old transcripts) is history, not news.
  if (older) return { ...line, before: keepBefore([...before, { value, at: source.endedAt, call: source.id }]) };
  const { done: _done, on: _on, ...rest } = line;
  return {
    ...rest,
    value,
    by: cleanText(change.by, BY_MAX) ?? 'the caller',
    at: source.endedAt,
    calls: [source.id],
    ...(source.receptionistId !== undefined ? { receptionist: source.receptionistId } : {}),
    ...(change.on !== undefined && isoDay.test(change.on) ? { on: change.on } : {}),
    before: keepBefore([{ value: line.value, at: line.at, call: line.calls[0] ?? '' }, ...before]),
  };
}

/** The card after the changes of one call, in order. A change that names nothing usable is left out. */
export function applyChanges(card: CallerCard, changes: readonly CardChange[], source: CardSource): CallerCard {
  let lines = [...card.lines];
  for (const change of changes.slice(0, CHANGES_MAX)) {
    const name = cleanText(change.name, NAME_MAX) ?? '';
    const target = targetOf(lines, change, name);
    if (target !== undefined) {
      if (isOperatorLine(target)) {
        // The model never changes or drops an operator line; a contradicting claim becomes a separate line.
        if (change.op === 'done') continue;
        const value = cleanText(change.value, VALUE_MAX);
        if (value === undefined || same(value, target.value)) continue;
        const claimKind = change.kind ?? target.kind;
        const claimName = name === '' ? target.name : name;
        const existingModel = lines.find(
          (line) => !isOperatorLine(line) && line.kind === claimKind && same(line.name, claimName),
        );
        if (existingModel !== undefined) {
          const next = changed(existingModel, { ...change, op: 'replace', kind: claimKind, name: claimName }, source);
          lines = lines.map((line) => (line.id === existingModel.id ? next : line));
        } else {
          lines.push({
            id: lines.reduce((max, line) => Math.max(max, line.id), 0) + 1,
            kind: claimKind,
            name: claimName,
            value,
            by: cleanText(change.by, BY_MAX) ?? 'the caller',
            at: source.endedAt,
            calls: [source.id],
            provenance: 'model',
            ...(source.receptionistId !== undefined ? { receptionist: source.receptionistId } : {}),
            ...(change.on !== undefined && isoDay.test(change.on) ? { on: change.on } : {}),
          });
        }
        continue;
      }
      const next = changed(target, change, source);
      lines = lines.map((line) => (line.id === target.id ? next : line));
      continue;
    }
    const value = cleanText(change.value, VALUE_MAX);
    if (change.op === 'done' || change.kind === undefined || name === '' || value === undefined) continue;
    // Do not duplicate an identical operator line.
    if (
      lines.some(
        (line) => isOperatorLine(line) && line.kind === change.kind && same(line.name, name) && same(line.value, value),
      )
    ) {
      continue;
    }
    lines.push({
      id: lines.reduce((max, line) => Math.max(max, line.id), 0) + 1,
      kind: change.kind,
      name,
      value,
      by: cleanText(change.by, BY_MAX) ?? 'the caller',
      at: source.endedAt,
      calls: [source.id],
      provenance: 'model',
      ...(source.receptionistId !== undefined ? { receptionist: source.receptionistId } : {}),
      ...(change.on !== undefined && isoDay.test(change.on) ? { on: change.on } : {}),
    });
  }
  return fitCard({ v: 1, lines }, dayOf(source.endedAt));
}

/** Who leaves first when a card is full; within one rank the line that was said longest ago. */
function rank(line: CardLine, today: string): number {
  switch (line.kind) {
    case 'other':
      return 0;
    case 'date':
      return line.on !== undefined && line.on < today ? 1 : 4;
    case 'promise':
      return line.done === undefined ? 5 : 2;
    case 'project':
      return 3;
    case 'preference':
      return 6;
    case 'contact':
      return 7;
    case 'identity':
      return 8;
  }
}

/** Takes lines off until the card is within its limits. Operator lines are never dropped. */
export function fitCard(card: CallerCard, today: string): CallerCard {
  const lines = [...card.lines];
  while (lines.length > CARD_MAX_LINES || renderCard({ v: 1, lines }).length > CARD_MAX_CHARS) {
    let out = -1;
    for (const [i, line] of lines.entries()) {
      if (isOperatorLine(line)) continue;
      if (out === -1) {
        out = i;
        continue;
      }
      const worst = lines[out] as CardLine;
      const by = rank(line, today) - rank(worst, today);
      if (by < 0 || (by === 0 && line.at < worst.at)) out = i;
    }
    if (out === -1) break;
    lines.splice(out, 1);
  }
  return { v: 1, lines };
}

/** The card without what only these calls said; undefined when nothing of it changes. Operator lines stay. */
export function withoutCalls(card: CallerCard, calls: ReadonlySet<string>): CallerCard | undefined {
  let touched = false;
  const lines: CardLine[] = [];
  for (const line of card.lines) {
    const left = line.calls.filter((id) => !calls.has(id));
    const before = line.before?.filter((entry) => !calls.has(entry.call));
    if (left.length === line.calls.length && before?.length === line.before?.length) {
      lines.push(line);
      continue;
    }
    touched = true;
    if (left.length === 0 && !isOperatorLine(line)) continue;
    const { before: _before, ...rest } = line;
    lines.push({ ...rest, calls: left, ...(before === undefined || before.length === 0 ? {} : { before }) });
  }
  return touched ? { v: 1, lines } : undefined;
}

export interface OperatorLineInput {
  line?: number | undefined;
  kind?: CardKind | undefined;
  name?: string | undefined;
  value: string;
  on?: string | undefined;
  done?: string | undefined;
}

/**
 * Adds a new operator line or corrects an existing one. Returns `{ card, line }` or `undefined` when
 * `input.line` does not exist or required fields are blank after cleaning.
 */
export function setCardLine(
  card: CallerCard,
  input: OperatorLineInput,
  nowIso: string,
): { card: CallerCard; line: CardLine } | undefined {
  const value = cleanText(input.value, VALUE_MAX);
  if (value === undefined) return undefined;
  const lines = [...card.lines];
  if (input.line !== undefined) {
    const idx = lines.findIndex((l) => l.id === input.line);
    if (idx === -1) return undefined;
    const existing = lines[idx] as CardLine;
    const name = input.name !== undefined ? cleanText(input.name, NAME_MAX) : existing.name;
    if (name === undefined || name === '') return undefined;
    const { on: _on, done: _done, before: existingBefore, ...rest } = existing;
    const nextBefore = same(value, existing.value)
      ? existingBefore
      : keepBefore([
          { value: existing.value, at: existing.at, call: existing.calls[0] ?? '' },
          ...(existingBefore ?? []),
        ]);
    const on = input.on !== undefined ? (isoDay.test(input.on) ? input.on : undefined) : existing.on;
    const done = input.done !== undefined ? input.done : existing.done;
    const updated: CardLine = {
      ...rest,
      kind: input.kind ?? existing.kind,
      name,
      value,
      by: 'operator',
      at: nowIso,
      provenance: 'operator',
      ...(on !== undefined ? { on } : {}),
      ...(done !== undefined ? { done } : {}),
      ...(nextBefore !== undefined && nextBefore.length > 0 ? { before: nextBefore } : {}),
    };
    lines[idx] = updated;
    return { card: { v: 1, lines }, line: updated };
  }
  const name = cleanText(input.name, NAME_MAX);
  if (input.kind === undefined || name === undefined || name === '') return undefined;
  const created: CardLine = {
    id: lines.reduce((max, l) => Math.max(max, l.id), 0) + 1,
    kind: input.kind,
    name,
    value,
    by: 'operator',
    at: nowIso,
    calls: [],
    provenance: 'operator',
    ...(input.on !== undefined && isoDay.test(input.on) ? { on: input.on } : {}),
    ...(input.done !== undefined ? { done: input.done } : {}),
  };
  lines.push(created);
  return { card: { v: 1, lines }, line: created };
}

/** Removes one line by id. Returns `{ card, removed }`. */
export function removeCardLine(card: CallerCard, lineId: number): { card: CallerCard; removed: boolean } {
  const lines = card.lines.filter((line) => line.id !== lineId);
  return { card: { v: 1, lines }, removed: lines.length !== card.lines.length };
}

/** One line as a model reads it: what it says, who said it and when, and what it said before. */
export function renderLine(line: CardLine): string {
  const notes = [`${line.by}, ${dayOf(line.at)}`];
  if (line.done !== undefined) notes.push(`done ${dayOf(line.done)}`);
  for (const entry of line.before ?? []) notes.push(`before: ${entry.value}, ${dayOf(entry.at)}`);
  return `${line.kind}, ${line.name}: ${line.value} (${notes.join('; ')})`;
}

/** The card as the memory item a conversation starts with. */
export const renderCard = (card: CallerCard): string => card.lines.map(renderLine).join('\n');

/** Restricts a card to lines written by `receptionistId` (used when `callers.shared_memory` is off). */
export function filterCardByReceptionist(card: CallerCard, receptionistId: string): CallerCard {
  return { v: 1, lines: card.lines.filter((line) => line.receptionist === receptionistId) };
}

/**
 * Merges cards for the same caller from multiple receptionists (S8-02 migration).
 * Each line keeps its source receptionist id; line ids are renumbered sequentially.
 */
export function mergeCards(
  sources: readonly { receptionistId: string; card: CallerCard }[],
  today: string = new Date().toISOString().slice(0, 10),
): CallerCard {
  const merged: CardLine[] = [];
  let nextId = 1;
  for (const { receptionistId, card } of sources) {
    for (const line of card.lines) {
      merged.push({
        ...line,
        id: nextId++,
        receptionist: line.receptionist ?? receptionistId,
      });
    }
  }
  return fitCard({ v: 1, lines: merged }, today);
}
