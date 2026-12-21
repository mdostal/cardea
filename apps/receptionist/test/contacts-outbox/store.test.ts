// PANT-2881: the outbox table and the proposal a call makes. A row is keyed on the sink's own
// idempotency key, so the same conversation is one row however often it is offered; a dropped row
// stays dropped unless a person offers it again by hand; the outbox has a size limit; forgetting a
// contact removes what waits for them; and a call that learned nobody offers nobody.
import { describe, expect, it } from 'vitest';
import { proposalFromCall } from '../../src/contacts-outbox/call.js';
import {
  countByState,
  enqueue,
  getRow,
  listRows,
  markDropped,
  markFailed,
  markSent,
  OUTBOX_OPEN_LIMIT,
} from '../../src/contacts-outbox/store.js';
import { type ContactProposal, contactProposalSchema } from '../../src/contracts/contacts-sink.js';
import { openInstallMemoryStore } from '../../src/store/install-memory-store.js';
import { makeHome, onCleanup } from '../store/fixtures.js';

const AT = '2026-12-18T10:00:00.000Z';
const LATER = '2026-12-18T11:00:00.000Z';

async function db() {
  const home = makeHome();
  const store = await openInstallMemoryStore(home);
  onCleanup(() => store.close());
  return store;
}

const proposal = (ref: string, over: { name?: string; contact?: string } = {}): ContactProposal =>
  contactProposalSchema.parse({
    source: { system: 'cardea', install: 'in_example', receptionist: 'studio', kind: 'call', ref, at: AT },
    cardeaContactId: over.contact ?? 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
    untrusted: { name: over.name ?? 'Sam Example', phones: ['+12025550147'] },
    trusted: { outcome: 'message_taken' },
  });

describe('the contacts outbox table', () => {
  it('holds a proposal once: the same conversation and person offered twice is one waiting row', async () => {
    const store = await db();
    const first = await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-1'), at: AT });
    expect(first.status).toBe('queued');
    const again = await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-1'), at: LATER });
    expect(again).toMatchObject({ status: 'unchanged', state: 'waiting' });
    expect(again.status === 'unchanged' && first.status === 'queued' && again.id === first.id).toBe(true);
    expect(await countByState(store, 'rc-1')).toEqual({ waiting: 1, sent: 0, dropped: 0, failed: 0 });
    // Another receptionist, the same conversation id: its own row.
    expect((await enqueue(store, { receptionistId: 'rc-2', proposal: proposal('call-1'), at: AT })).status).toBe(
      'queued',
    );
  });

  it('a row keeps its state through a retry: sent stays sent, dropped stays dropped, failed stays failed', async () => {
    const store = await db();
    const made = await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-1'), at: AT });
    if (made.status !== 'queued') throw new Error('not queued');
    await markFailed(store, made.id, 'sink_error: Down', AT);
    expect((await getRow(store, 'rc-1', made.id))?.state).toBe('failed');
    await markSent(store, made.id, { adapter: 'contacts_sink.test', record: 'rec-1', status: 'created' }, LATER);
    const sent = await getRow(store, 'rc-1', made.id);
    expect(sent).toMatchObject({ state: 'sent', attempts: 2, last_error: null, sink_record: 'rec-1', sent_at: LATER });
    expect(await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-1'), at: LATER })).toMatchObject({
      status: 'unchanged',
      state: 'sent',
    });

    const other = await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-2'), at: AT });
    if (other.status !== 'queued') throw new Error('not queued');
    expect(await markDropped(store, 'rc-1', other.id, LATER)).toBe(true);
    expect(await markDropped(store, 'rc-1', other.id, LATER)).toBe(false);
    expect(await markDropped(store, 'rc-1', made.id, LATER)).toBe(false);
    expect(await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-2'), at: LATER })).toMatchObject({
      status: 'unchanged',
      state: 'dropped',
    });
  });

  it('a person offering the contact again by hand replaces the held details and waits again', async () => {
    const store = await db();
    const made = await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('manual-1'), at: AT });
    if (made.status !== 'queued') throw new Error('not queued');
    const same = await enqueue(store, {
      receptionistId: 'rc-1',
      proposal: proposal('manual-1'),
      at: LATER,
      revise: true,
    });
    expect(same).toMatchObject({ status: 'unchanged' });
    await markSent(store, made.id, { adapter: 'contacts_sink.test', record: 'rec-1', status: 'created' }, AT);
    const changed = await enqueue(store, {
      receptionistId: 'rc-1',
      proposal: proposal('manual-1', { name: 'Sam Q. Example' }),
      at: LATER,
      revise: true,
    });
    expect(changed).toMatchObject({ status: 'updated', id: made.id, state: 'waiting' });
    const row = await getRow(store, 'rc-1', made.id);
    expect(row).toMatchObject({ state: 'waiting', sent_at: null });
    expect(row?.proposal.untrusted.name).toBe('Sam Q. Example');
    // A dropped one comes back too.
    await markDropped(store, 'rc-1', made.id, LATER);
    expect(
      await enqueue(store, {
        receptionistId: 'rc-1',
        proposal: proposal('manual-1', { name: 'Sam Q. Example' }),
        at: LATER,
        revise: true,
      }),
    ).toMatchObject({ status: 'updated', state: 'waiting' });
  });

  it('refuses a row past the limit instead of growing the file, and lists newest first', async () => {
    const store = await db();
    for (let i = 0; i < OUTBOX_OPEN_LIMIT; i += 1) {
      await store.run(
        `insert into contacts_outbox (id, receptionist_id, state, idempotency_key, source_kind, source_ref, contact_id, proposal_json, created_at, updated_at)
         values (?, 'rc-1', 'waiting', ?, 'call', ?, 'ct_aaaaaaaaaaaaaaaaaaaaaaaa', ?, ?, ?)`,
        [`co_fill-${i}`, `k-${i}`, `r-${i}`, JSON.stringify(proposal(`r-${i}`)), AT, AT],
      );
    }
    expect((await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('over'), at: AT })).status).toBe('full');
    // Another receptionist is not held back by it.
    expect((await enqueue(store, { receptionistId: 'rc-2', proposal: proposal('over'), at: AT })).status).toBe(
      'queued',
    );
    expect(await listRows(store, 'rc-1', { limit: 3 })).toHaveLength(3);
  });

  it('forgetting a contact removes what waits for them, and only them', async () => {
    const store = await db();
    await enqueue(store, { receptionistId: 'rc-1', proposal: proposal('call-1'), at: AT });
    await enqueue(store, {
      receptionistId: 'rc-1',
      proposal: proposal('call-2', { contact: 'ct_bbbbbbbbbbbbbbbbbbbbbbbb' }),
      at: AT,
    });
    const gone = await store.forgetContacts(['ct_aaaaaaaaaaaaaaaaaaaaaaaa']);
    expect(gone.recordsRemoved).toBe(1);
    expect((await listRows(store, 'rc-1')).map((row) => row.contact_id)).toEqual(['ct_bbbbbbbbbbbbbbbbbbbbbbbb']);
  });
});

describe('the proposal a finished call makes', () => {
  const call = (message: { callerName?: string; callbackNumber?: string } | undefined, sessionId = 'sess-1') => ({
    sessionId,
    contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
    outcome: { kind: 'message_taken' as const, messageId: 'm1', why: 'no_fit' as const },
    message,
    summary: 'They asked for a demo.',
  });
  const make = (message: Parameters<typeof call>[0], sessionId?: string) =>
    proposalFromCall({ call: call(message, sessionId), salt: 'salt-example', receptionist: 'studio', at: AT });

  it('puts what the caller said in the untrusted half and what Cardea knows in the trusted half', () => {
    const made = make({ callerName: 'Sam <b>Example</b>', callbackNumber: '+1 (202) 555-0147' });
    expect(made?.untrusted).toMatchObject({
      name: 'Sam <b>Example</b>',
      phones: ['+12025550147'],
      summary: 'They asked for a demo.',
    });
    expect(made?.trusted).toEqual({ outcome: 'message_taken' });
    expect(made?.source).toMatchObject({ system: 'cardea', receptionist: 'studio', kind: 'call', ref: 'sess-1' });
    expect(made?.source.install).toMatch(/^in_[0-9a-f]{20}$/);
  });

  it('offers nobody when the call learned no name and no usable number', () => {
    expect(make(undefined)).toBeUndefined();
    expect(make({})).toBeUndefined();
    expect(make({ callbackNumber: 'call me tomorrow' })).toBeUndefined();
    expect(make({ callerName: '   ' })).toBeUndefined();
    expect(make({ callbackNumber: '+12025550147' })?.untrusted.name).toBeUndefined();
  });

  it('turns a session id the contract would refuse into one it accepts', () => {
    const made = make({ callerName: 'Sam' }, 'weird session/id with spaces');
    expect(made?.source.ref).toMatch(/^call-[0-9a-f]{24}$/);
  });
});
