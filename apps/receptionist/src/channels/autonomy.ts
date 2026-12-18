// What one message channel connection may do on its own (PANT-2940, D88, plan G2). Each connection
// has one mode, from least to most autonomous:
//
// - `observe_only`: every message joins its session; nothing is drafted and nothing is sent.
// - `draft_only`: Cardea drafts replies and holds them; it never sends one (the operator does, in Gmail).
// - `approve_before_send`: Cardea drafts and holds; when the operator approves one held reply, Cardea
//   sends that one (for Gmail, `drafts.send` of that draft).
// - `auto_screen`: as approve-before-send, and Cardea routes, quarantines and files by itself. Sending
//   a kind of reply with no approval is an override earned per route and reply kind (S13.9,
//   PANT-2947); no kind is promoted in this version, so every send still waits for an approval.
//
// The mode sits on top of the other switches and never widens them: anything past observe-only also
// needs the connection to serve guests (`audience`), and the receptionist to be allowed to respond
// (`level` responding and `response_rules.may_respond`). D3's shadow, hold and active map to
// observe-only, draft-only and approve-before-send. Moving a connection to a more autonomous mode is
// protected (D41): only a person confirming at the terminal does it.
import { ACCOUNT_LABEL } from './connection.js';

export const AUTONOMY_MODES = ['observe_only', 'draft_only', 'approve_before_send', 'auto_screen'] as const;
export type Autonomy = (typeof AUTONOMY_MODES)[number];

/** How autonomous a mode is: a move to a higher rank is protected. */
export const autonomyRank = (mode: Autonomy): number => AUTONOMY_MODES.indexOf(mode);

/** A mode as typed: `approve-before-send` and `approve_before_send` alike. Undefined for anything else. */
export function parseAutonomy(value: string): Autonomy | undefined {
  const v = value.trim().toLowerCase().replaceAll('-', '_');
  return (AUTONOMY_MODES as readonly string[]).includes(v) ? (v as Autonomy) : undefined;
}

type Entry = { audience: 'operator_only' | 'guests'; autonomy?: Autonomy | undefined };

/** The stored mode of a connection; one stored before modes existed drafts only once it serves guests. */
export function storedAutonomy(entry: Entry): Autonomy {
  return entry.autonomy ?? (entry.audience === 'guests' ? 'draft_only' : 'observe_only');
}

/** Why a connection only observes whatever its stored mode says. */
export type AutonomyHeldBy = 'operator_only' | 'not_responding';

/** True when the receptionist's own switches let it respond: `level` responding and `may_respond` true. */
export function respondingOf(document: { level: string; response_rules: { may_respond: boolean } }): boolean {
  return document.level === 'responding' && document.response_rules.may_respond === true;
}

/** The mode a connection works in now: its stored mode, held at observe-only by the other switches. */
export function effectiveAutonomy(entry: Entry, responding: boolean): { mode: Autonomy; heldBy?: AutonomyHeldBy } {
  const mode = storedAutonomy(entry);
  if (mode === 'observe_only') return { mode };
  if (entry.audience !== 'guests') return { mode: 'observe_only', heldBy: 'operator_only' };
  if (!responding) return { mode: 'observe_only', heldBy: 'not_responding' };
  return { mode };
}

/** True when the connection drafts replies. */
export const draftsIn = (mode: Autonomy): boolean => mode !== 'observe_only';

/** True when Cardea sends a held reply on this connection once the operator approves that one item. */
export const sendsOnApproval = (mode: Autonomy): boolean => mode === 'approve_before_send' || mode === 'auto_screen';

/** What a reply is, for the overrides S13.9 earns: the triage route and the reply kind. */
export interface ReplyKind {
  route: string;
  kind: string;
}

/**
 * The seam for earned trust (S13.9, PANT-2947, D88): whether Cardea may send a reply of this kind
 * with no approval of that one item. Only `auto_screen` can, and only for a kind the operator
 * promoted at the terminal; `promoted` is that record. Nothing is promoted in this version.
 */
export function sendsUnapproved(mode: Autonomy, kind: ReplyKind, promoted: (kind: ReplyKind) => boolean): boolean {
  return mode === 'auto_screen' && promoted(kind);
}

/** No reply kind is promoted until S13.9 keeps the record of approvals. */
export const NOTHING_PROMOTED = (_kind: ReplyKind): boolean => false;

const AUTONOMY_KEY = /^autonomy\.(channel\.[a-z0-9][a-z0-9_-]*)(?::([a-z0-9_]+))?$/;

/** The connection key a settings key `autonomy.<connection>` names, or undefined for another key. */
export function autonomyConnectionOf(key: string): string | undefined {
  const m = key.match(AUTONOMY_KEY);
  if (m === null) return undefined;
  const [, id, account] = m;
  if (id === undefined) return undefined;
  if (account !== undefined && !ACCOUNT_LABEL.test(account)) return undefined;
  return account === undefined ? id : `${id}:${account}`;
}

/** True for a settings key `autonomy.<connection>`. */
export const isAutonomyKey = (key: string): boolean => autonomyConnectionOf(key) !== undefined;
