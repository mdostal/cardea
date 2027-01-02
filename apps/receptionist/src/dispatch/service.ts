// The dispatch engine of one receptionist (PANT-2939, S13.10). It stores the lists a pipeline handed
// over, works them one person at a time through a driver for the channel, follows up per the dispatch,
// owns the threads it starts (thread owner `cardea`, set by `dispatch`), and records what happened as
// outcomes a pipeline reads back or receives on its webhook.
//
// What it never does:
// - send text or dial without approval. A text driver only prepares: a held draft the operator approves, or sends from
//   Gmail or LinkedIn by hand. Sending an approved draft is `replies.approve` (PANT-2940). Under
//   `auto_screen`, sending a kind of reply with no approval is earned per route and kind (S13.9); the
//   routes `dispatch` and the kinds `first_message` and `follow_up` are what that story promotes.
//   Nothing is promoted in this version.
// - prepare anything past what the connection's autonomy mode allows: observe-only prepares nothing,
//   and the other switches (`audience`, `level`, `may_respond`) hold it as they hold a reply.
// - message a person the operator left to another tool, who opted out, or who is already being worked.
// - hand any dispatch text to a model: a draft is the operator-approved wording with a name in it.
import { randomUUID } from 'node:crypto';
import { type Autonomy, effectiveAutonomy, sendsOnApproval } from '../channels/autonomy.js';
import { connectionKey } from '../channels/connection.js';
import { deriveContactId } from '../contracts/contact.js';
import {
  askContactCheck,
  type ContactCheck,
  type ContactHoldResult,
  contactKeyOfAddress,
  recordContactHold,
  UNREACHABLE_CONTACT_CHECK,
} from '../contracts/contact-check.js';
import { type SendPermit, StoppedError } from '../contracts/outgoing.js';
import { NotSentError } from '../contracts/send-approvals.js';
import { createGate } from '../outgoing/gate.js';
import type { OutgoingGate } from '../outgoing/message.js';
import type { MailConnections } from '../replies/service.js';
import { dropHeldReply, getHeldReply } from '../replies/store.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { setThreadOwner } from '../threads/owners.js';
import {
  countItems,
  createDispatch,
  type DispatchRow,
  getDispatch,
  getItem,
  type ItemRow,
  itemByThread,
  listDispatches,
  listItems,
  listOutcomeRows,
  type NewPerson,
  type OutcomeQuery,
  type OutcomeRow,
  recordOutcomeRow,
  updateItem,
} from './store.js';
import {
  DEFAULT_CONNECTION,
  type DispatchChannel,
  type DispatchList,
  fillWording,
  normaliseAddress,
  type OutcomeKind,
  RECEPTIONIST_VIA,
  type RecordedOutcome,
  type SkipReason,
} from './types.js';
import { type DeliveryReport, deliverOutcomes } from './webhook.js';

/** What a driver is asked to prepare for one person. */
export interface DriverWork {
  slug: Slug;
  connection: string;
  kind: 'first' | 'follow_up';
  dispatchId: string;
  itemId: string;
  /** A session of its own, so each prepared message is one held reply. */
  sessionId: string;
  person: { ref: string; name: string | undefined; address: string; contactId: string };
  subject: string;
  /** The operator-approved wording with the person's name in it, ready to be read and approved. */
  text: string;
  /** The thread the first message started, for a follow-up. */
  thread: string | undefined;
  expireDays: number;
}

export type DriverResult =
  | { ok: true; thread: string; replyId: string }
  /** Cannot be done now (the service that holds the connection is not running); tried again later. */
  | { ok: false; reason: 'unavailable' }
  /** The channel will not take this person; `detail` is a fixed word. */
  | { ok: false; reason: 'refused'; detail: string };

/**
 * What a channel offers a dispatch: prepare one message for one person, never send it (PANT-2939).
 * Calls use Dial instead because the approved action has an immediate external effect.
 */
export interface DispatchDriver {
  readonly channel: DispatchChannel;
  /** True when this process can prepare for `connection` now. */
  ready(connection: string): boolean;
  prepare(work: DriverWork): Promise<DriverResult>;
}

export type DispatchDrivers = Partial<Record<DispatchChannel, DispatchDriver>>;

/** Places one call; spends the permit (`handOver` with `callText` and the number) before the carrier is asked. */
export type Dial = (slug: Slug, from: string, to: string, permit: SendPermit) => Promise<string>;
/** What a permit for a call is bound to, beside the number. */
export const CALL_TEXT = 'call';
export interface DispatchDeps {
  dial?: Dial | undefined;
  store: Store;
  /** The check before a call is placed (s46-gate); by default the one over `store`. */
  gate?: Pick<OutgoingGate, 'send'>;
  slug: Slug;
  drivers: DispatchDrivers;
  /** The receptionist's stored connections and whether it may respond at all. */
  connections(): Promise<MailConnections & { phone?: string | undefined }>;
  expireDays: number;
  fetch?: typeof fetch;
  now?: () => Date;
  /**
   * The shared contact check asked before a first message (PANT-4920); absent when none is chosen.
   * Opened once per engine; a checker that cannot be opened holds every first message.
   */
  contactCheck?: () => Promise<ContactCheck>;
}

/** The connections a channel may use: the mail connections that draft, and the LinkedIn paste. */
export function connectionAllows(channel: DispatchChannel, connection: string): boolean {
  if (channel === 'email') return /^channel\.gmail(:[a-z0-9_-]+)?$/.test(connection);
  if (channel === 'linkedin') return connection === DEFAULT_CONNECTION.linkedin;
  return channel === 'call' && connection === DEFAULT_CONNECTION.call;
}

export type SubmitResult =
  { ok: true; created: boolean; dispatch: DispatchRow; people: number } | { ok: false; reason: string };

export interface WorkReport {
  drafted: number;
  followUps: number;
  skipped: number;
  /** Queued people no driver could take now. */
  waiting: number;
  sent: number;
  webhook: DeliveryReport;
}

export type CancelResult = { ok: true; cancelled: number; dropped: number } | { ok: false; reason: 'not_found' };
export type RecordResult =
  | {
      ok: true;
      outcome: OutcomeRow | undefined;
      item: ItemRow;
      /** For a no or a wait: whether the shared contact check kept it; absent when there is none or no key. */
      contactCheck?: ContactHoldResult;
    }
  | { ok: false; reason: 'not_found' | 'final' | 'notes_needed' | 'wait_needs_notes' | 'wait_not_ahead' };

const MAX_ATTEMPTS = 3;
/** When a person the contact check holds without a date is asked about again. */
const CONTACT_HOLD_RETRY_MS = 24 * 3_600_000;
/** When a person is asked about again after the contact check could not be reached. */
const CONTACT_UNREACHABLE_RETRY_MS = 15 * 60_000;
/** How long a worker holds a person while it prepares a message. */
const CLAIM_MS = 5 * 60_000;

export const NOTES_MAX = 2000;

/** A message that arrived in a thread of a connection. */
export interface InboundNote {
  connection: string;
  thread: string;
  ref: string;
  scam?: boolean;
}

/**
 * A message arrived in a thread: if a dispatch started it, the person replied. A scam signal closes the
 * person instead. Called by the mail channel and by `linkedin.paste`; it does nothing for a thread no
 * dispatch started, and it records each message once.
 */
export async function noteInbound(store: Store, input: InboundNote, at: Date = new Date()): Promise<void> {
  const item = await itemByThread(store, input.connection, input.thread);
  if (item === undefined) return;
  if (input.scam === true) {
    await recordOutcomeRow(store, { item, kind: 'flagged_scam', at, messageRef: input.ref });
    await updateItem(store, item.id, { state: 'closed', followUpDueAt: null }, at);
    return;
  }
  await recordOutcomeRow(store, { item, kind: 'replied', at, messageRef: input.ref });
  if (item.state !== 'replied') await updateItem(store, item.id, { state: 'replied', followUpDueAt: null }, at);
}

export function createDispatchEngine(deps: DispatchDeps) {
  const { store, slug } = deps;
  const gate =
    deps.gate ?? createGate(store as ReceptionistStore, { now: () => (deps.now?.() ?? new Date()).getTime() });
  const waitFor = (item: ItemRow, reason: string | null) =>
    store.run('UPDATE dispatch_items SET wait_reason = ? WHERE id = ? AND wait_reason IS NOT ?', [
      reason,
      item.id,
      reason,
    ]);
  const now = () => deps.now?.() ?? new Date();

  let checker: Promise<ContactCheck> | undefined;
  /** The contact check, opened on first use; undefined when none is chosen. */
  function contactCheck(): Promise<ContactCheck> | undefined {
    if (deps.contactCheck === undefined) return undefined;
    checker ??= deps.contactCheck().catch(() => UNREACHABLE_CONTACT_CHECK);
    return checker;
  }

  /**
   * Asks the shared contact check whether a first message may go to this person (PANT-4920).
   * `taken`: skipped for good. `hold`, or no answer at all: waits until the date given, or a later look.
   * Silence is never read as free.
   */
  async function contactDoor(item: ItemRow, ref: string): Promise<'go' | 'skipped' | 'waiting'> {
    const opened = contactCheck();
    if (opened === undefined) return 'go';
    const who = contactKeyOfAddress(item.address);
    if (who === undefined) return 'go';
    const answer = await askContactCheck(await opened, who);
    if (answer.state === 'free') {
      if (item.notBefore !== null)
        await store.run('UPDATE dispatch_items SET not_before = NULL WHERE id = ?', [item.id]);
      return 'go';
    }
    if (answer.state === 'taken') {
      await skip(item, 'contact_taken', ref);
      return 'skipped';
    }
    const at = now().getTime();
    const until = answer.state === 'hold' && answer.until !== null ? Date.parse(answer.until) : Number.NaN;
    const next =
      Number.isFinite(until) && until > at
        ? until
        : at + (answer.state === 'hold' ? CONTACT_HOLD_RETRY_MS : CONTACT_UNREACHABLE_RETRY_MS);
    const notBefore = new Date(next).toISOString();
    await store.run('UPDATE dispatch_items SET not_before = ? WHERE id = ?', [notBefore, item.id]);
    await waitFor(
      item,
      answer.state === 'hold'
        ? `The shared contact check holds this person until ${notBefore}.`
        : `The shared contact check could not be reached; asking again at ${notBefore}.`,
    );
    return 'waiting';
  }

  async function outcome(
    item: ItemRow,
    kind: OutcomeKind,
    extra: { messageRef?: string; detail?: string; notes?: string } = {},
  ) {
    return recordOutcomeRow(store, { item, kind, at: now(), ...extra });
  }

  async function reload(item: ItemRow): Promise<ItemRow> {
    return (await getItem(store, item.id)) ?? item;
  }

  /** Whether a person may be messaged: the first reason it may not, or undefined. */
  async function refusal(item: ItemRow, db = store): Promise<SkipReason | undefined> {
    const marked = await db.get('SELECT 1 FROM outreach_marks WHERE contact=?', [item.contactId]);
    if (marked !== undefined) return 'marked_other_tool';
    const optedOut = await db.get(
      `SELECT 1 FROM dispatch_outcomes o JOIN dispatch_items i ON i.id = o.item_id
        WHERE i.contact_id = ? AND o.kind = 'opted_out'`,
      [item.contactId],
    );
    if (optedOut !== undefined) return 'opted_out';
    const active = await db.get(
      `SELECT 1 FROM dispatch_items WHERE contact_id=? AND id != ? AND state IN ('drafted','sent','replied')`,
      [item.contactId, item.id],
    );
    if (active !== undefined) return 'already_active';
    return undefined;
  }

  /** What the connection's autonomy mode lets a dispatch do now (D88). */
  async function autonomyOf(
    dispatch: DispatchRow,
  ): Promise<{ ok: true; mode: Autonomy; send: 'on_approval' | 'by_hand' } | { ok: false; reason: SkipReason }> {
    const { channels, responding } = await deps.connections();
    if (dispatch.channel === 'linkedin') {
      // Nothing is sent on LinkedIn by Cardea: drafts are held and the operator sends them by hand.
      return responding ? { ok: true, mode: 'draft_only', send: 'by_hand' } : { ok: false, reason: 'not_responding' };
    }
    const entry = channels.find((c) => connectionKey(c) === dispatch.connection);
    if (entry === undefined) return { ok: false, reason: 'no_connection' };
    const effective = effectiveAutonomy(entry, responding);
    if (effective.mode === 'observe_only') {
      if (effective.heldBy === 'operator_only') return { ok: false, reason: 'audience_operator_only' };
      if (effective.heldBy === 'not_responding') return { ok: false, reason: 'not_responding' };
      return { ok: false, reason: 'observe_only' };
    }
    return { ok: true, mode: effective.mode, send: sendsOnApproval(effective.mode) ? 'on_approval' : 'by_hand' };
  }

  async function skip(item: ItemRow, reason: SkipReason, messageRef = 'first') {
    await updateItem(store, item.id, { state: 'skipped', skipReason: reason }, now());
    await outcome(item, 'skipped', { messageRef, detail: reason });
  }

  /** Reads what became of the drafts: sent (by Cardea on approval, or by hand) or dropped. */
  async function sync(): Promise<number> {
    let sent = 0;
    const items = await store.all<{ id: string }>(
      "SELECT id FROM dispatch_items WHERE state IN ('drafted','sent') AND reply_id IS NOT NULL",
    );
    for (const { id } of items) {
      const item = await getItem(store, id);
      if (item?.replyId == null) continue;
      const reply = await getHeldReply(store, item.replyId);
      if (reply === undefined) continue;
      const dispatch = await getDispatch(store, item.dispatchId);
      if (dispatch === undefined) continue;
      const ref = item.followUpsMade === 0 ? 'first' : `f${item.followUpsMade}`;
      if (reply.state === 'sent' && (item.sentAt === null || (reply.sentAt ?? '') > item.sentAt)) {
        const at = reply.sentAt ?? now().toISOString();
        const due =
          dispatch.followUpAfterDays !== null && item.followUpsMade < dispatch.followUpMax
            ? new Date(Date.parse(at) + dispatch.followUpAfterDays * 86_400_000).toISOString()
            : null;
        await updateItem(store, item.id, { state: 'sent', sentAt: at, followUpDueAt: due }, now());
        await recordOutcomeRow(store, { item, kind: 'sent', at: new Date(at), messageRef: ref });
        sent += 1;
      } else if (reply.state === 'dropped') {
        if (item.state === 'drafted') await skip(item, 'dropped', ref);
        else if (item.followUpDueAt !== null) await updateItem(store, item.id, { followUpDueAt: null }, now());
      }
    }
    return sent;
  }

  async function prepareOne(
    dispatch: DispatchRow,
    item: ItemRow,
    kind: 'first' | 'follow_up',
  ): Promise<'done' | 'skipped' | 'waiting'> {
    const ref = kind === 'first' ? 'first' : `f${item.followUpsMade + 1}`;
    const driver = deps.drivers[dispatch.channel];
    if (driver === undefined) {
      await skip(item, 'unsupported_channel', ref);
      return 'skipped';
    }
    if (kind === 'first') {
      const why = await refusal(item);
      if (why !== undefined) {
        await skip(item, why, ref);
        return 'skipped';
      }
    }
    const allowed = await autonomyOf(dispatch);
    if (!allowed.ok) {
      if (kind === 'first') await skip(item, allowed.reason, ref);
      else {
        await updateItem(store, item.id, { followUpDueAt: null }, now());
        await outcome(item, 'skipped', { messageRef: ref, detail: allowed.reason });
      }
      return 'skipped';
    }
    if (!driver.ready(dispatch.connection)) return 'waiting';
    if (kind === 'first' && dispatch.submittedVia !== RECEPTIONIST_VIA) {
      const door = await contactDoor(item, ref);
      if (door !== 'go') return door;
    }
    // One worker takes a person at a time, and only while the person still waits for this very message:
    // the claim is one conditional write that a second worker, however late it read the row, cannot repeat.
    // It is a lease, so a worker that died does not hold the person for good.
    const at0 = now();
    const claimed = await store.run(
      `UPDATE dispatch_items SET attempts = attempts + 1, claimed_until = ?, updated_at = ?
        WHERE id = ? AND (claimed_until IS NULL OR claimed_until <= ?)
          AND ${
            kind === 'first'
              ? "state = 'queued'"
              : `state = 'sent' AND follow_up_due_at IS NOT NULL AND follow_ups_made = ${Math.trunc(item.followUpsMade)}`
          }`,
      [new Date(at0.getTime() + CLAIM_MS).toISOString(), at0.toISOString(), item.id, at0.toISOString()],
    );
    if (claimed.changes === 0) return 'waiting';
    const release = () =>
      store.run('UPDATE dispatch_items SET claimed_until = NULL WHERE id = ?', [item.id]).then(() => undefined);
    const wording = kind === 'first' ? dispatch.wording : (dispatch.followUpWording ?? dispatch.wording);
    let stopped: string | null = null;
    const result = await driver
      .prepare({
        slug,
        connection: dispatch.connection,
        kind,
        dispatchId: dispatch.id,
        itemId: item.id,
        sessionId: `dispatch:${item.id}:${ref}:${randomUUID().slice(0, 8)}`,
        person: { ref: item.ref, name: item.name ?? undefined, address: item.address, contactId: item.contactId },
        subject: dispatch.subject,
        text: fillWording(wording, item.name ?? undefined),
        thread: item.thread ?? undefined,
        expireDays: deps.expireDays,
      })
      .catch((error): DriverResult => {
        if (error instanceof StoppedError) stopped = error.message;
        return { ok: false, reason: 'unavailable' };
      });
    await waitFor(item, stopped);
    if (!result.ok) {
      await release();
      if (stopped !== null) {
        // Not a failed attempt: what must be read first could not be read just now.
        await store.run('UPDATE dispatch_items SET attempts = attempts - 1 WHERE id = ?', [item.id]);
        return 'waiting';
      }
      if (result.reason === 'refused') {
        await skip(item, 'driver_refused', ref);
        return 'skipped';
      }
      if (item.attempts + 1 >= MAX_ATTEMPTS && kind === 'first') {
        await skip(item, 'could_not_prepare', ref);
        return 'skipped';
      }
      return 'waiting';
    }
    const at = now().toISOString();
    await updateItem(
      store,
      item.id,
      {
        ...(kind === 'first'
          ? { state: 'drafted' as const, draftedAt: at }
          : { followUpsMade: item.followUpsMade + 1 }),
        // A mail that Cardea keeps has no thread yet; it gets one when it is written or sent.
        thread: result.thread === '' ? item.thread : result.thread,
        replyId: result.replyId,
        autonomy: allowed.mode,
        send: allowed.send,
        followUpDueAt: null,
      },
      now(),
    );
    await release();
    // The thread is Cardea's from the first message on: the replies are answered by this receptionist.
    if (result.thread !== '')
      await setThreadOwner(store, {
        connection: dispatch.connection,
        thread: result.thread,
        owner: 'cardea',
        by: 'dispatch',
      });
    const prepared = await reload(item);
    await recordOutcomeRow(store, {
      item: prepared,
      kind: 'dispatched',
      at: now(),
      messageRef: ref,
      detail: allowed.mode,
    });
    return 'done';
  }

  // Unlike a draft, a carrier request may have succeeded even if we lose its response.
  // Consume approval durably before POST. A worker crash must never cause another dial.
  async function dialOne(item: ItemRow): Promise<'waiting' | 'sent' | 'skipped'> {
    const { phone, responding } = await deps.connections();
    const at = now();
    /** Whether this call may be placed now; with `claim` it is marked as placed, once and for all. */
    const ready = (claim: boolean) =>
      store.transaction(async (tx) => {
        const current = await getItem(tx, item.id);
        if (
          current?.state !== 'queued' ||
          current.attempts !== 0 ||
          (await getDispatch(tx, item.dispatchId))?.cancelledAt !== null
        )
          return 'waiting';
        const why =
          (await refusal(item, tx)) ?? (!responding ? 'not_responding' : !phone ? 'no_connection' : undefined);
        if (why) {
          await updateItem(tx, item.id, { state: 'skipped', skipReason: why }, at);
          await recordOutcomeRow(tx, { item, kind: 'skipped', messageRef: 'first', detail: why, at });
          return 'skipped';
        }
        if (!deps.dial) return 'waiting';
        if (claim) await updateItem(tx, item.id, { state: 'sent', attempts: 1 }, at);
        return 'claimed';
      });
    const may = await ready(false);
    if (may !== 'claimed') return may;
    const { dial } = deps;
    if (!dial || !phone) throw new Error('Missing call driver or line');
    const given = await getDispatch(store, item.dispatchId);
    if (!given) return 'waiting';
    let asked = false;
    let taken = 'waiting' as Awaited<ReturnType<typeof ready>>;
    let thread: string | undefined;
    try {
      thread = await gate.send(
        {
          purpose: 'call',
          channelId: DEFAULT_CONNECTION.call,
          thread: '',
          text: CALL_TEXT,
          to: { phones: [item.address] },
          // Decided when the list was given: whoever wrote or called since is not called on top of it.
          seenAt: given.createdAt,
        },
        async (permit) => {
          asked = true;
          taken = await ready(true);
          if (taken !== 'claimed') throw new NotSentError('Not called: the list changed meanwhile.');
          return dial(slug, phone, item.address, permit);
        },
      );
    } catch (error) {
      if (asked && taken !== 'claimed') return taken as 'waiting' | 'skipped';
      if (!asked) {
        // Nobody was called: the person stays in the list, with the reason.
        await waitFor(item, error instanceof Error ? error.message : 'Not called.');
        return 'waiting';
      }
      if (error instanceof StoppedError) {
        await updateItem(store, item.id, { state: 'queued', attempts: 0 }, now());
        await waitFor(item, error.message);
        return 'waiting';
      }
    }
    if (!thread) {
      await skip(item, 'driver_refused');
      return 'skipped';
    }
    await waitFor(item, null);
    await updateItem(store, item.id, { thread, sentAt: at.toISOString() }, now());
    const sent = await reload(item);
    await outcome(sent, 'dispatched');
    await outcome(sent, 'sent');
    return 'sent';
  }

  async function work(): Promise<WorkReport> {
    const report: WorkReport = {
      drafted: 0,
      followUps: 0,
      skipped: 0,
      waiting: 0,
      sent: await sync(),
      webhook: { configured: false, delivered: 0, failed: 0 },
    };
    const queued = await store.all<{ id: string }>(
      `SELECT i.id FROM dispatch_items i JOIN dispatches d ON d.id = i.dispatch_id
        WHERE i.state='queued' AND d.cancelled_at IS NULL AND (i.not_before IS NULL OR i.not_before <= ?)
        ORDER BY d.created_at, i.position`,
      [now().toISOString()],
    );
    for (const { id } of queued) {
      const item = await getItem(store, id);
      const dispatch = item === undefined ? undefined : await getDispatch(store, item.dispatchId);
      if (item === undefined || dispatch === undefined || item.state !== 'queued') continue;
      if (dispatch.channel === 'call') {
        report[await dialOne(item)]++;
        continue;
      }
      const done = await prepareOne(dispatch, item, 'first');
      if (done === 'done') report.drafted += 1;
      else if (done === 'skipped') report.skipped += 1;
      else report.waiting += 1;
    }
    const due = await store.all<{ id: string }>(
      `SELECT i.id FROM dispatch_items i JOIN dispatches d ON d.id = i.dispatch_id
        WHERE i.state='sent' AND d.cancelled_at IS NULL AND i.follow_up_due_at IS NOT NULL AND i.follow_up_due_at <= ?
        ORDER BY i.follow_up_due_at`,
      [now().toISOString()],
    );
    for (const { id } of due) {
      const item = await getItem(store, id);
      const dispatch = item === undefined ? undefined : await getDispatch(store, item.dispatchId);
      if (item === undefined || dispatch === undefined || item.state !== 'sent') continue;
      if (item.followUpsMade >= dispatch.followUpMax) {
        await updateItem(store, item.id, { followUpDueAt: null }, now());
        continue;
      }
      const done = await prepareOne(dispatch, item, 'follow_up');
      if (done === 'done') report.followUps += 1;
      else if (done === 'skipped') report.skipped += 1;
      else report.waiting += 1;
    }
    report.webhook = await deliver();
    return report;
  }

  async function deliver(): Promise<DeliveryReport> {
    return deliverOutcomes(store, {
      slug,
      fetch: deps.fetch ?? fetch,
      now,
      async describe(o) {
        const dispatch = await getDispatch(store, o.dispatchId);
        const item = await getItem(store, o.itemId);
        return {
          source: dispatch?.source ?? '',
          list_ref: dispatch === undefined || dispatch.listRef === '' ? null : dispatch.listRef,
          person_ref: item?.ref ?? '',
          channel: dispatch?.channel ?? 'email',
          connection: dispatch?.connection ?? '',
        };
      },
    });
  }

  return {
    sync,
    work,
    deliver,

    /** Stores a list the pipeline handed over and works it now. The caller has the operator's approval. */
    async submit(list: DispatchList, via: string): Promise<SubmitResult> {
      const connection = list.connection ?? DEFAULT_CONNECTION[list.channel];
      if (!connectionAllows(list.channel, connection)) {
        return {
          ok: false,
          reason:
            list.channel === 'call'
              ? 'Calls require channel.phone-plivo.'
              : `Channel ${list.channel} does not use ${connection}; use ${DEFAULT_CONNECTION[list.channel]} or another account of it.`,
        };
      }
      if (list.channel === 'email') {
        const { channels } = await deps.connections();
        if (!channels.some((c) => connectionKey(c) === connection)) {
          return {
            ok: false,
            reason: `This receptionist has no connection ${connection}; run cardea channels list ${slug}.`,
          };
        }
      }
      const salt = await ensureContactSalt(store);
      if (list.channel === 'call' && !(await deps.connections()).phone)
        return { ok: false, reason: 'Set up this receptionist’s Plivo number in the phone wizard first.' };
      const kind = list.channel === 'call' ? 'phone' : list.channel;
      const people: NewPerson[] = [];
      for (const p of list.people) {
        const address = normaliseAddress(list.channel, p.address);
        if (address === undefined) return { ok: false, reason: `Person ${p.ref} has no usable address.` };
        people.push({
          ref: p.ref,
          name: p.name,
          address,
          note: p.note,
          contactId: deriveContactId(salt, kind, address),
        });
      }
      const made = await createDispatch(store, { list, connection, people, via, now: now() });
      return { ok: true, created: made.created, dispatch: made.dispatch, people: people.length };
    },

    list: (limit: number) => listDispatches(store, limit),
    show: (id: string) => getDispatch(store, id),
    items: (id: string) => listItems(store, id),
    counts: (id: string) => countItems(store, id),
    item: (id: string) => getItem(store, id),

    async cancel(id: string): Promise<CancelResult> {
      const dispatch = await getDispatch(store, id);
      if (dispatch === undefined) return { ok: false, reason: 'not_found' };
      if (dispatch.cancelledAt === null) {
        await store.run('UPDATE dispatches SET cancelled_at=? WHERE id=?', [now().toISOString(), id]);
      }
      let cancelled = 0;
      let dropped = 0;
      for (const item of await listItems(store, id)) {
        if (item.replyId !== null) {
          const reply = await getHeldReply(store, item.replyId);
          if (reply?.state === 'held') {
            const res = await dropHeldReply(store, reply.id, { reason: 'dispatch_cancelled', now: now() });
            if (res.ok) dropped += 1;
          }
        }
        if (item.state === 'queued' || item.state === 'drafted') {
          await updateItem(store, item.id, { state: 'cancelled', followUpDueAt: null }, now());
          await outcome(item, 'cancelled');
          cancelled += 1;
        } else if (item.state === 'sent') {
          await updateItem(store, item.id, { followUpDueAt: null }, now());
        }
      }
      return { ok: true, cancelled, dropped };
    },

    /** A person (or a call driver) records what became of one person: the outcomes no code can see. */
    async record(
      itemId: string,
      kind: RecordedOutcome | 'connected' | 'voicemail',
      notes?: string,
      /** With `handover_notes`: the person asked to wait until this day (YYYY-MM-DD). */
      waitUntil?: string,
    ): Promise<RecordResult> {
      const item = await getItem(store, itemId);
      if (item === undefined) return { ok: false, reason: 'not_found' };
      if (kind === 'handover_notes' && (notes === undefined || notes.trim() === '')) {
        return { ok: false, reason: 'notes_needed' };
      }
      if (waitUntil !== undefined && kind !== 'handover_notes') return { ok: false, reason: 'wait_needs_notes' };
      const waitAt = waitUntil === undefined ? undefined : Date.parse(`${waitUntil}T00:00:00.000Z`);
      if (waitAt !== undefined && !(waitAt > now().getTime())) return { ok: false, reason: 'wait_not_ahead' };
      if (item.state === 'skipped' || item.state === 'cancelled') return { ok: false, reason: 'final' };
      const n = await store.get<{ n: number }>(
        'SELECT count(*) AS n FROM dispatch_outcomes WHERE item_id=? AND kind=?',
        [item.id, kind],
      );
      const ref = kind === 'handover_notes' ? `n${(n?.n ?? 0) + 1}` : '';
      const text = notes === undefined ? undefined : notes.trim().slice(0, NOTES_MAX);
      const made = await outcome(item, kind, { messageRef: ref, ...(text === undefined ? {} : { notes: text }) });
      if (kind === 'booked' || kind === 'opted_out' || kind === 'flagged_scam') {
        if (item.replyId !== null) {
          const reply = await getHeldReply(store, item.replyId);
          if (reply?.state === 'held') await dropHeldReply(store, reply.id, { reason: `dispatch_${kind}`, now: now() });
        }
        await updateItem(store, item.id, { state: 'closed', followUpDueAt: null }, now());
      }
      if (waitAt !== undefined && item.followUpDueAt !== null && Date.parse(item.followUpDueAt) < waitAt) {
        // They asked to wait: no follow-up goes before the day they named.
        await updateItem(store, item.id, { followUpDueAt: new Date(waitAt).toISOString() }, now());
      }
      // A no or a wait given to Cardea is kept where every other tool asks too, so none of them writes (PANT-4920).
      const hold =
        kind === 'opted_out'
          ? ({ what: 'no' } as const)
          : waitUntil === undefined
            ? undefined
            : ({ what: 'wait', until: waitUntil } as const);
      const who = hold === undefined ? undefined : contactKeyOfAddress(item.address);
      const opened = who === undefined ? undefined : contactCheck();
      if (hold !== undefined && who !== undefined && opened !== undefined) {
        const kept = await recordContactHold(await opened, who, hold);
        return { ok: true, outcome: made, item: await reload(item), contactCheck: kept };
      }
      return { ok: true, outcome: made, item: await reload(item) };
    },

    inbound: (input: InboundNote) => noteInbound(store, input, now()),

    async outcomes(query: OutcomeQuery) {
      await sync();
      return listOutcomeRows(store, query);
    },
  };
}

export type DispatchEngine = ReturnType<typeof createDispatchEngine>;
