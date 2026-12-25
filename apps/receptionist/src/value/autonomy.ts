// The autonomy ladder of value assignments (s21-autonomy-ladder, PANT-3405, D117, D88): per receptionist and
// request kind, how far Cardea assigns on its own once the operator lets it.
//
//   suggest          everything waits for the operator to confirm, change or drop it
//   assistant_calls  the default (D117): an assistant call assigns itself, an operator call waits
//   assign_and_tell  "assign mine too and tell me": an operator or together call is assigned at once as well,
//                    with a notice, and the operator can change or drop it until the call starts
//
// Raising a level is a protected setting (D41, D93, D110): only a person approves it, at the terminal with the
// code typed back or signed in in the browser; an API token or MCP only creates a pending approval. Lowering
// works on every surface. A thin rating, a call over a limit or in a block wait at every level, and a scam hold
// (`decline_hold`) only holds: it makes no assignment and sends nothing.
//
// After a clean record of one kind (RAISE_AFTER confirmations in a row with no change or drop since the level
// was last set), Cardea suggests a raise. It never raises itself: the suggestion is shown, nothing is written.
import type { HomePath } from '../home/resolve.js';
import type { Store } from '../store/sqlite.js';
import type { ConfirmMode } from './policy.js';
import { active, withRegistry } from './policy-store.js';
import { REQUEST_KINDS, type RequestKind } from './types.js';

export const AUTONOMY_LEVELS = ['suggest', 'assistant_calls', 'assign_and_tell'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** The default level when nothing is set for a receptionist (D117). */
export const DEFAULT_AUTONOMY: AutonomyLevel = 'assistant_calls';

/** A level for every kind of one receptionist. */
export const ALL_KINDS = '*';
export const AUTONOMY_KINDS = [ALL_KINDS, ...REQUEST_KINDS, 'unknown'] as const;
export type AutonomyKind = (typeof AUTONOMY_KINDS)[number];

/** How many confirmations of one kind, with no change or drop, before Cardea suggests a raise. */
export const RAISE_AFTER = 10;

/** What each level does, for the person asked to approve a move to it. Fixed text. */
export const AUTONOMY_WHAT: Readonly<Record<AutonomyLevel, string>> = {
  suggest: 'every assignment waits for you to confirm, change or drop it',
  assistant_calls: 'an assistant call assigns itself and an operator call waits for you',
  assign_and_tell:
    'an operator call is assigned to you at once too, with a notice, and you can change or drop it until the call starts',
};

export const autonomyRank = (level: AutonomyLevel): number => AUTONOMY_LEVELS.indexOf(level);

/** The level the install-wide `confirm` setting of the value policy stands for when nothing is set here. */
export const levelOfConfirm = (mode: ConfirmMode): AutonomyLevel => (mode === 'every' ? 'suggest' : DEFAULT_AUTONOMY);

export interface AutonomyRow {
  kind: AutonomyKind;
  level: AutonomyLevel;
  changedAt: string;
  /** The approval a raise came from; null for a lowering or a level set at the terminal without one. */
  approvalId: string | null;
}

interface Row {
  slug: string;
  request_kind: string;
  level: AutonomyLevel;
  changed_at: number;
  approval_id: string | null;
}

const rowOf = (r: Row): AutonomyRow => ({
  kind: r.request_kind as AutonomyKind,
  level: r.level,
  changedAt: new Date(Number(r.changed_at)).toISOString(),
  approvalId: r.approval_id,
});

async function rowsOf(store: Store, slug: string): Promise<Row[]> {
  return store.all<Row>('select * from value_autonomy where slug = ? order by request_kind', [slug]);
}

/** The level in force for one kind, read inside an open registry: the kind's own, then `*`, then the policy's. */
export async function levelIn(store: Store, slug: string, kind: RequestKind | AutonomyKind): Promise<AutonomyLevel> {
  const rows = await rowsOf(store, slug);
  const own = rows.find((r) => r.request_kind === kind) ?? rows.find((r) => r.request_kind === ALL_KINDS);
  if (own !== undefined) return own.level;
  return levelOfConfirm((await active(store)).policy.confirm);
}

/** The level in force for one kind of one receptionist. */
export function autonomyLevel(home: HomePath, slug: string, kind: RequestKind | AutonomyKind): Promise<AutonomyLevel> {
  return withRegistry(home, (store) => levelIn(store, slug, kind));
}

/** A raise Cardea suggests for one kind; nothing is changed by it. */
export interface RaiseSuggestion {
  kind: RequestKind;
  from: AutonomyLevel;
  to: AutonomyLevel;
  /** Confirmations of this kind since its level was last set, none of them changed or dropped. */
  confirmed: number;
}

export interface AutonomyView {
  /** The level for every kind with none of its own. */
  base: AutonomyLevel;
  /** The levels set for this receptionist, `*` included. */
  set: AutonomyRow[];
  /** The raises the record supports; each needs a person's approval. */
  raises: RaiseSuggestion[];
}

/** The levels of one receptionist and the raises its record supports. */
export function autonomyView(home: HomePath, slug: string): Promise<AutonomyView> {
  return withRegistry(home, async (store) => {
    const rows = await rowsOf(store, slug);
    const base = await levelIn(store, slug, ALL_KINDS);
    const raises: RaiseSuggestion[] = [];
    for (const kind of [...REQUEST_KINDS, 'unknown'] as RequestKind[]) {
      const from = await levelIn(store, slug, kind);
      if (from === 'assign_and_tell') continue;
      const since =
        rows.find((r) => r.request_kind === kind)?.changed_at ??
        rows.find((r) => r.request_kind === ALL_KINDS)?.changed_at ??
        0;
      const record = await store.get<{ confirmed: number; other: number }>(
        `select sum(case when state = 'confirmed' then 1 else 0 end) as confirmed,
           sum(case when state in ('changed', 'dropped') then 1 else 0 end) as other
         from value_suggestions where slug = ? and request_kind = ? and answered_at >= ?
           and state in ('confirmed', 'changed', 'dropped')`,
        [slug, kind, Number(since)],
      );
      const confirmed = Number(record?.confirmed ?? 0);
      if (confirmed >= RAISE_AFTER && Number(record?.other ?? 0) === 0) {
        raises.push({ kind, from, to: AUTONOMY_LEVELS[autonomyRank(from) + 1] as AutonomyLevel, confirmed });
      }
    }
    return { base, set: rows.map(rowOf), raises };
  });
}

/** Whether moving one kind of a receptionist to `to` is a raise over what is in force now. */
export async function isRaise(home: HomePath, slug: string, kind: AutonomyKind, to: AutonomyLevel): Promise<boolean> {
  const from = await autonomyLevel(home, slug, kind);
  return autonomyRank(to) > autonomyRank(from);
}

/**
 * Writes the level of one kind (or `*`). A raise is written only when a person approved it (`approved`: a
 * terminal confirmation or an approval, whose id is kept with the row). Returns the level before and after.
 */
export function setAutonomy(
  home: HomePath,
  input: { slug: string; kind: AutonomyKind; level: AutonomyLevel; approved: boolean; approvalId?: string },
  now: () => number = () => Date.now(),
): Promise<{ from: AutonomyLevel; to: AutonomyLevel; changed: boolean }> {
  return withRegistry(home, (store) =>
    store.transaction(async (tx) => {
      const from = await levelIn(tx, input.slug, input.kind);
      if (autonomyRank(input.level) > autonomyRank(from) && !input.approved) {
        throw new AutonomyError(
          `Raising ${input.kind} of ${input.slug} to ${input.level} needs a person's approval at the terminal or in the browser.`,
        );
      }
      const own = await tx.get<Row>('select * from value_autonomy where slug = ? and request_kind = ?', [
        input.slug,
        input.kind,
      ]);
      if (own?.level === input.level) return { from, to: input.level, changed: false };
      await tx.run(
        `insert into value_autonomy (slug, request_kind, level, changed_at, approval_id) values (?, ?, ?, ?, ?)
         on conflict (slug, request_kind) do update set level = excluded.level, changed_at = excluded.changed_at,
           approval_id = excluded.approval_id`,
        [input.slug, input.kind, input.level, now(), input.approvalId ?? null],
      );
      return { from, to: input.level, changed: true };
    }),
  );
}

export class AutonomyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AutonomyError';
  }
}
