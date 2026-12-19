// The pre-call cheatsheet (PANT-2946, S13.8): one screen the operator reads before a call `escalate_or_book`
// leads to. Who wrote, their company, the role they mean, what they want, what Cardea already knows of them (the
// contacts store and earlier threads), the dispatch context packet when one came with the thread, the red flags
// triage found, and the two or three discrete slots (or the fallbacks) the calendar policy allows.
//
// It is for the operator only. Nothing here is ever drafted or sent: the red flags and the signal notes stay on
// this side of the trust boundary. Sender, name, subject and preview came from outside; they are kept apart as
// their words and rendered as plain text, never followed.
import type { FallbackOffer, OfferedSegment, Proposal } from '../policy/slots.js';
import type { InboxThread } from './inbound.js';
import { domainOf, isFreeMail, type RoleTier, registrableDomain, roleTier } from './signals.js';
import type { FoundSignal, TriageRoute } from './types.js';

/** One earlier thread of the same sender, as the contacts store and the Inbox hold it. */
export interface CheatsheetEarlier {
  receivedAt: string;
  route: TriageRoute;
  subject: string | null;
}

/** What Cardea already knows of the sender. Every field is optional: a first message has none of it. */
export interface CheatsheetHistory {
  /** The knowledge level of the stored contact identity (G12), when the address is a stored contact. */
  level?: string;
  /** Earlier threads from the same address, newest first. */
  earlier?: readonly CheatsheetEarlier[];
  /** Lines from a contacts adapter (a crm, the Rolodex), operator-written. */
  notes?: readonly string[];
}

/**
 * The dispatch context packet of a thread (S13.10): what the operator's own dispatch said this thread is about.
 * Pluggable: the cheatsheet shows it when the thread came with one and leaves the section out otherwise.
 */
export interface DispatchContext {
  /** Where it came from, for example `dispatch.local`. */
  source: string;
  lines: readonly string[];
}

export interface CheatsheetInput {
  thread: Pick<
    InboxThread,
    | 'senderAddress'
    | 'senderName'
    | 'subject'
    | 'preview'
    | 'route'
    | 'signals'
    | 'notes'
    | 'verified'
    | 'knownContact'
    | 'receivedAt'
  >;
  history?: CheatsheetHistory;
  dispatch?: DispatchContext;
  /** The slots the calendar policy allows (`proposeSlots`); absent when there is no policy. */
  proposal?: Proposal;
}

export interface Cheatsheet {
  who: { address: string; name: string | null; verified: boolean; knownContact: boolean };
  /** The registrable domain of the sender, or null for a free-mail address. */
  company: string | null;
  role: RoleTier;
  want: { subject: string | null; preview: string };
  history: { level: string | null; earlier: CheatsheetEarlier[]; notes: string[] };
  dispatch: DispatchContext | null;
  /** Operator-only: what triage found. Never in a draft. */
  redFlags: { signal: FoundSignal['signal'] | null; note: string }[];
  route: TriageRoute;
  slots: OfferedSegment[];
  fallbacks: FallbackOffer[];
  /** `none` without a calendar policy; `unread` when a calendar could not be read (no ordinary time then). */
  calendar: 'read' | 'unread' | 'none';
}

/** The most earlier threads one screen shows. */
export const CHEATSHEET_EARLIER_MAX = 5;

export function buildCheatsheet(input: CheatsheetInput): Cheatsheet {
  const { thread } = input;
  const domain = domainOf(thread.senderAddress);
  const company = domain === '' || isFreeMail(domain) ? null : registrableDomain(domain);
  const role = roleTier(`${thread.subject ?? ''}\n${thread.preview}`);
  return {
    who: {
      address: thread.senderAddress,
      name: thread.senderName,
      verified: thread.verified,
      knownContact: thread.knownContact,
    },
    company,
    role,
    want: { subject: thread.subject, preview: thread.preview },
    history: {
      level: input.history?.level ?? null,
      earlier: [...(input.history?.earlier ?? [])].slice(0, CHEATSHEET_EARLIER_MAX),
      notes: [...(input.history?.notes ?? [])],
    },
    dispatch: input.dispatch && input.dispatch.lines.length > 0 ? input.dispatch : null,
    redFlags: [
      ...thread.signals.map(({ signal, note }) => ({ signal, note })),
      ...thread.notes.map((note) => ({ signal: null, note })),
    ].filter((flag, i, all) => all.findIndex((f) => f.note === flag.note) === i),
    route: thread.route,
    slots: input.proposal?.segments ?? [],
    fallbacks: input.proposal?.fallbacks ?? [],
    calendar: input.proposal === undefined ? 'none' : input.proposal.busyComplete ? 'read' : 'unread',
  };
}

/** Strips control characters and folds whitespace, so text from outside prints on its own line. */
function plain(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ROLE_WORDS: Readonly<Record<RoleTier, string>> = {
  leadership: 'leadership',
  senior_individual: 'senior individual contributor',
  individual: 'individual contributor',
  none: 'not stated',
};

function fallbackLine(f: FallbackOffer): string {
  if (f.kind === 'async_video') return 'fallback: an async video';
  if (f.kind === 'screener_call') return `fallback: a screener call ${f.label}`;
  return `fallback: evening ${f.segments.map((s) => s.label).join('; ')}`;
}

/** The cheatsheet as one screen of plain text for the operator. Their words are quoted and marked. */
export function renderCheatsheet(sheet: Cheatsheet): string {
  const out: string[] = [];
  const name = sheet.who.name ? `"${plain(sheet.who.name)}" ` : '';
  out.push(
    `Who: ${name}<${plain(sheet.who.address)}> (${sheet.who.verified ? 'verified' : 'not verified'}, ${
      sheet.who.knownContact ? 'known contact' : 'not a stored contact'
    })`,
  );
  out.push(`Company: ${sheet.company ?? 'none (free mail)'}`);
  out.push(`Role: ${ROLE_WORDS[sheet.role]}`);
  out.push(
    `Wants (their words): ${sheet.want.subject ? `"${plain(sheet.want.subject)}" ` : ''}${plain(sheet.want.preview) || '-'}`,
  );
  const h = sheet.history;
  if (h.level === null && h.earlier.length === 0 && h.notes.length === 0) out.push('History: none');
  else {
    out.push(`History: ${h.level === null ? 'no stored identity' : `stored contact, level ${h.level}`}`);
    for (const e of h.earlier)
      out.push(`  ${e.receivedAt.slice(0, 10)} ${e.route}${e.subject ? ` "${plain(e.subject)}"` : ''}`);
    for (const n of h.notes) out.push(`  ${plain(n)}`);
  }
  if (sheet.dispatch) {
    out.push(`Dispatch (${plain(sheet.dispatch.source)}):`);
    for (const line of sheet.dispatch.lines) out.push(`  ${plain(line)}`);
  }
  out.push(`Red flags (operator only): ${sheet.redFlags.length === 0 ? 'none' : ''}`.trimEnd());
  for (const f of sheet.redFlags) out.push(`  ${plain(f.note)}`);
  out.push(`Route: ${sheet.route}`);
  if (sheet.calendar === 'none') out.push('Slots: none (no calendar policy; run cardea policy import)');
  else if (sheet.calendar === 'unread') out.push('Slots: none (a calendar could not be read)');
  else out.push(`Slots: ${sheet.slots.length === 0 && sheet.fallbacks.length === 0 ? 'none' : ''}`.trimEnd());
  for (const s of sheet.slots) out.push(`  ${s.label}`);
  for (const f of sheet.fallbacks) out.push(`  ${fallbackLine(f)}`);
  return out.join('\n');
}
