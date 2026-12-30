// What happens after a seller or a would-be partner was heard out (PANT-3540). Two things, both held for the
// operator and neither an interruption: the person goes in the contacts outbox as a draft carrying the kind
// (one record per company), and, when they left an email address, an ask for a one-page summary is held as a
// draft on the receptionist's own mail connection. The draft leaves only when the operator approves it
// (`cardea replies approve`), or by itself with `house_rules.one_pager_auto_send`; nothing here sends anything. With
// `house_rules.ask_one_pager` off no page was asked for on the call, and no email is held. Both show in the daily list.
//
// The draft contact is held even when no contact book is chosen: it is what the daily list reads, and it stays
// on this machine until the operator sends or drops it. A failure is reported and swallowed; the call is
// already written.
import type { HeardOut } from '../calls/hear-out-intake.js';
import { fileHeardOut, proposalFromHeardOut } from '../contacts-outbox/heard-out.js';
import { withDispatch } from '../dispatch/open.js';
import type { DispatchEngine } from '../dispatch/service.js';
import type { HomePath } from '../home/resolve.js';
import { dispatchSettings } from '../operations/dispatch-settings.js';
import { recordTie } from '../outgoing/record.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import { holdOnePager } from './call-one-pager.js';

export interface HeardOutFilerDeps {
  home: HomePath;
  store: ReceptionistStore;
  slug: Slug;
  /** The conversation kind the person was heard in. */
  kind: 'call' | 'chat' | 'mail' | 'meeting';
  now(): string;
  /** Receives failures, never anything that was said. */
  warn(error: unknown, message: string): void;
  /** Settles once the call's own contact proposal is held, so the two land in one row. */
  before?(sessionId: string): Promise<void>;
}

/** The conversation kind a person was heard in: a meeting, a call, a Gmail thread or another typed chat. */
export function heardInKind(path: {
  meeting: boolean;
  channelKind: 'message' | 'live' | undefined;
  channelId: string;
}): HeardOutFilerDeps['kind'] {
  if (path.meeting) return 'meeting';
  if (path.channelKind !== 'message') return 'call';
  return path.channelId.startsWith('channel.gmail') ? 'mail' : 'chat';
}

/** Files one heard-out person. Never throws. */
export async function fileHeardOutCaller(
  deps: HeardOutFilerDeps,
  heard: HeardOut,
  call: { sessionId: string; contactId: string; endedAt: string; onePager: boolean },
): Promise<void> {
  await deps.before?.(call.sessionId).catch(() => {});
  const { store } = deps;
  try {
    const db = store.installMemory;
    if (db !== undefined) {
      const at = deps.now();
      const proposal = proposalFromHeardOut({
        heard,
        onePager: call.onePager,
        kind: deps.kind,
        ref: call.sessionId,
        contactId: call.contactId,
        salt: await ensureContactSalt(store),
        receptionist: deps.slug,
        at,
      });
      if (proposal !== undefined) {
        const filed = await fileHeardOut(db, { receptionistId: store.receptionistId, proposal, at });
        if (filed.status === 'full') deps.warn(new Error('contacts outbox full'), 'a heard-out caller was not filed');
      }
    }
  } catch (error) {
    deps.warn(error, 'a heard-out caller could not be filed');
  }
  const { email } = heard;
  if (email === undefined) return;
  // The address they gave is most likely theirs: a mail to it is talk with the person who called (s46-record).
  await ensureContactSalt(store)
    .then((salt) => recordTie(store, salt, call.contactId, { email }, deps.now()))
    .catch((error) => deps.warn(error, 'the address of a heard-out caller could not be noted'));
  if (!call.onePager) return;
  try {
    const made = await withDispatch(deps.home, deps.slug, {}, dispatchSettings, (engine: DispatchEngine) =>
      holdOnePager(engine, { sessionId: call.sessionId, kind: heard.kind, to: email, name: heard.name }),
    );
    // No mail connection, or the person is already being worked: the draft contact still says who they are.
    if (!made.ok) deps.warn(new Error(made.reason), 'the ask for a one-page summary was not held');
  } catch (error) {
    deps.warn(error, 'the ask for a one-page summary could not be held');
  }
}
