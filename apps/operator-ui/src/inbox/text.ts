// The words the Inbox page (PANT-2943) shows for what triage decided. Every one is fixed text keyed by
// an enum from the operation, never text from a message.
import type { InboxThreadRow, ThreadOwner, TriageRoute } from '../api/operations';
import type { Tone } from '../components/StatusLine';

export const ROUTE_TEXT: Record<TriageRoute, string> = {
  quarantine_scam: 'Scam signals: quarantined, never answered',
  rolodex_or_deflect: 'File or deflect: no calendar offered',
  request_context_first: 'Ask for context first',
  escalate_or_book: 'Escalate or book',
};

export const ROUTE_TONE: Record<TriageRoute, Tone> = {
  quarantine_scam: 'bad',
  rolodex_or_deflect: 'info',
  request_context_first: 'warn',
  escalate_or_book: 'ok',
};

const SIGNAL_TEXT: Record<string, string> = {
  impersonation: 'Impersonation',
  fraud_domain: 'Fraud domain',
  harvesting: 'Harvesting',
  role_mismatch: 'Role mismatch',
  missing_compensation: 'No compensation named',
  missing_scope: 'No scope named',
  time_zone_conflict: 'Time zone conflict',
  young_domain: 'Young domain',
  auth_failed: 'Mail authentication failed',
  seller: 'Seller',
  agency: 'Agency',
  networking: 'Networking',
};

/** A signal's name in words; an unknown one shows as its id, still as text. */
export const signalText = (signal: string) => SIGNAL_TEXT[signal] ?? signal;

export const OWNER_TEXT: Record<ThreadOwner, string> = {
  cardea: 'Cardea answers this thread',
  operator: 'You answer this thread; Cardea only observes it',
  other_tool: 'Another tool answers this thread; Cardea only observes it',
};

/** The account a thread came in on: the adapter's name, then its account label when it has one. */
export function accountText(row: Pick<InboxThreadRow, 'connection' | 'account'>): string {
  const adapter = row.connection.split(':')[0] ?? row.connection;
  const name = adapter === 'channel.gmail' ? 'Gmail' : adapter.replace(/^channel\./, '');
  return row.account ? `${name} · ${row.account}` : name;
}

/** Shown where approving a Gmail draft would not send it: its connection does not send on approval (PANT-2940). */
export const GMAIL_SEND_LATER =
  'Cardea does not send on this connection: send or change this draft in Gmail. No page lets Cardea send what you approve yet.';

/** The kept terminal way to let Cardea send on a mail connection, under a closed "At a terminal" line (PANT-3649). */
export const GMAIL_SEND_COMMAND = 'cardea settings set <receptionist> autonomy.<connection> approve_before_send';

/** Shown on a card that would offer times: booking on mail has not been built yet. */
export const SLOTS_LATER = 'Proposed times and the pre-call cheatsheet are not available yet.';

export const LANES = [
  {
    id: 'handle',
    title: 'To handle',
    hint: 'New threads and drafts waiting for you.',
    lanes: ['waiting', 'open'],
    empty: 'Nothing waiting.',
  },
  { id: 'sent', title: 'Sent', lanes: ['sent'], empty: 'Nothing sent yet.' },
  {
    id: 'quarantine',
    title: 'Quarantine',
    hint: 'Never answered or booked. Releasing one asks for your approval.',
    lanes: ['quarantined'],
    empty: 'Nothing quarantined.',
  },
] as const;
