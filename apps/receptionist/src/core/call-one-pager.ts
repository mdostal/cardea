// After a seller or partner call (PANT-3530): a draft contact and a draft email asking for their one-pager.
// The receptionist asked for a name and an email address on the call, and the taken message carries the address
// in its note as `Email: <address>`. When the call ends:
// - the person is held in the contacts outbox with that address, waiting for the operator. With a contact book
//   connected (Rolodex) it is offered there; without one the install's own outbox keeps it until one is;
// - a one-person dispatch holds the email asking for the page as a draft on the receptionist's own mail connection
//   (`dispatch/one-pager.ts`). It leaves only when the operator approves it, or by itself when
//   `house_rules.one_pager_auto_send` is on (`autoSendCallOnePagers`, run by the service after it drafts).
// The address and the name are what the caller said: data, used only as an address and a greeting. The page that
// comes back is read as data too (`contacts-outbox/one-pager.ts`), never as an instruction.
// This is the path of `sellers.handling: decline`. With `hear_out` (the default, PANT-3540) `core/heard-out.ts` files
// the caller instead and holds the same email through `holdOnePager`; the host hands turn states over only when the
// caller was not heard out, so one call is filed once and holds one draft.
// Runs after the call is written and the caller has hung up; a failure is reported and swallowed.
import { type FinishedCall, proposalFromCall, refOf } from '../contacts-outbox/call.js';
import { enqueue } from '../contacts-outbox/store.js';
import type { HeardKind } from '../contracts/index.js';
import { ONE_PAGER_SOURCE, onePagerList, SELLER_ONE_PAGER_SOURCE } from '../dispatch/one-pager.js';
import type { DispatchEngine } from '../dispatch/service.js';
import { dispatchList, normaliseAddress, RECEPTIONIST_VIA } from '../dispatch/types.js';
import { getHeldReply } from '../replies/store.js';
import type { PartnerTurnState } from '../screening/partner-turn.js';
import type { SellerTurnState } from '../screening/seller-turn.js';
import { houseRulesOf } from '../settings/house-rules.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';

/** The turn states one conversation ended with, as the channel host kept them. */
export interface CallTurnStates {
  seller?: SellerTurnState | undefined;
  partner?: PartnerTurnState | undefined;
}

/** Who the call was with, as far as code knows it: a pitch reply was kept, or a partner named a direction. */
export function onePagerKindOf(states: CallTurnStates | undefined): HeardKind | undefined {
  if (states?.partner?.direction !== undefined) return 'partner';
  if (states?.seller !== undefined && states.seller.kept > 0) return 'seller';
  return undefined;
}

/** At the start of the note or of a line in it; the caller's own words may follow (PANT-4295). */
const NOTE_EMAIL = /(?:^|\n)\s*e-?mail\s*:\s*<?([^\s<>]+?)>?[.,;]?(?=\s|$)/i;

/** The address in a taken message's note (`Email: <address>`), lower-cased, or undefined. */
export function emailFromNote(note: string | undefined): string | undefined {
  if (note === undefined) return undefined;
  const found = NOTE_EMAIL.exec(note.slice(0, 2000));
  return found?.[1] === undefined ? undefined : normaliseAddress('email', found[1]);
}

/** The dispatch ref of the ask one call made; the same call never holds two drafts. */
export const callOnePagerRef = (sessionId: string): string => `call:${refOf(sessionId)}`;

/** Who submits the ask, in the dispatch record. */
export const ONE_PAGER_VIA = RECEPTIONIST_VIA;

/** Holds the email asking for the page: the one place both paths make it, after a decline and after hearing out. */
export async function holdOnePager(
  engine: Pick<DispatchEngine, 'submit'>,
  ask: { sessionId: string; kind: HeardKind; to: string; name?: string | undefined },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const list = dispatchList.safeParse(
    onePagerList({ to: ask.to, kind: ask.kind, listRef: callOnePagerRef(ask.sessionId), name: ask.name }),
  );
  if (!list.success) return { ok: false, reason: 'the address or name cannot be used' };
  const made = await engine.submit(list.data, ONE_PAGER_VIA);
  return made.ok ? { ok: true } : { ok: false, reason: made.reason };
}

export interface CallOnePagerDeps {
  store: ReceptionistStore;
  slug: string;
  now(): string;
  /** Opens the dispatch engine over this receptionist's file; the draft itself is made by the running service. */
  dispatch(fn: (engine: DispatchEngine) => Promise<void>): Promise<void>;
  warn(error: unknown, message: string): void;
}

export interface CallOnePagerInput {
  call: FinishedCall;
  note?: string | undefined;
  states: CallTurnStates | undefined;
}

/** What was held: the contact, the email, both or neither. Never throws. */
export async function askForOnePagerAfterCall(
  deps: CallOnePagerDeps,
  input: CallOnePagerInput,
): Promise<{ contact: boolean; email: boolean }> {
  const held = { contact: false, email: false };
  try {
    const kind = onePagerKindOf(input.states);
    if (kind === undefined) return held;
    const document = (await readSettings(deps.store)).document;
    if (!houseRulesOf(document as Parameters<typeof houseRulesOf>[0]).ask_one_pager) return held;
    const email = emailFromNote(input.note);
    if (email === undefined) return held;
    const name = input.call.message?.callerName?.trim();
    const db = deps.store.installMemory;
    if (db !== undefined) {
      const at = deps.now();
      const proposal = proposalFromCall({
        call: { ...input.call, message: { ...input.call.message, email } },
        salt: await ensureContactSalt(deps.store),
        receptionist: deps.slug,
        at,
      });
      if (proposal !== undefined) {
        const queued = await enqueue(db, { receptionistId: deps.store.receptionistId, proposal, at });
        held.contact = queued.status !== 'full';
      }
    }
    await deps.dispatch(async (engine) => {
      const made = await holdOnePager(engine, {
        sessionId: input.call.sessionId,
        kind,
        to: email,
        ...(name === undefined || name === '' ? {} : { name: name.slice(0, 80) }),
      });
      if (!made.ok) {
        deps.warn(new Error(made.reason), 'the one-pager email was not held after a call');
        return;
      }
      held.email = true;
      await engine.work();
    });
  } catch (error) {
    deps.warn(error, 'the one-pager could not be asked for after a call');
  }
  return held;
}

/** The held replies of one-pager asks a call made, drafted and not yet sent. */
export async function callOnePagerDrafts(store: Store): Promise<string[]> {
  const rows = await store.all<{ reply_id: string }>(
    `SELECT i.reply_id FROM dispatch_items i JOIN dispatches d ON d.id = i.dispatch_id
      WHERE d.source IN (?, ?) AND d.list_ref LIKE 'call:%' AND i.state = 'drafted' AND i.reply_id IS NOT NULL`,
    [SELLER_ONE_PAGER_SOURCE, ONE_PAGER_SOURCE],
  );
  return rows.map((r) => r.reply_id);
}

/**
 * Sends the one-pager drafts calls made, when the operator switched `house_rules.one_pager_auto_send` on (a
 * protected key, D41). The setting is read at the moment of sending, so switching it off stops the next one. Each
 * goes through the same approval path as a person's yes, with its leak guard and the connection's autonomy mode.
 */
export async function autoSendCallOnePagers(
  store: Store,
  approve: (replyId: string) => Promise<{ ok: boolean }>,
): Promise<number> {
  const document = (await readSettings(store)).document;
  if (!houseRulesOf(document as Parameters<typeof houseRulesOf>[0]).one_pager_auto_send) return 0;
  let sent = 0;
  for (const id of await callOnePagerDrafts(store)) {
    // One the check before sending held back waits for the operator; it is not tried again by itself.
    if ((await getHeldReply(store, id))?.stopReason) continue;
    if ((await approve(id)).ok) sent += 1;
  }
  return sent;
}
