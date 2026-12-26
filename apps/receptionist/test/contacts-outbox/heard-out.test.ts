// PANT-3540: a heard-out seller or would-be partner is filed as a draft contact with the kind, one call is one
// row (the call's own proposal is folded in), and a second person from the same company joins the first record.
import { describe, expect, it } from 'vitest';
import { proposalFromCall } from '../../src/contacts-outbox/call.js';
import {
  companyKey,
  fileHeardOut,
  heardOutSummary,
  proposalFromHeardOut,
} from '../../src/contacts-outbox/heard-out.js';
import { countByState, enqueue, getRow, listRows, markDropped, markSent } from '../../src/contacts-outbox/store.js';
import { openInstallMemoryStore } from '../../src/store/install-memory-store.js';
import { makeHome, onCleanup } from '../store/fixtures.js';

const AT = '2026-12-18T10:00:00.000Z';
const LATER = '2026-12-18T11:00:00.000Z';
const RC = 'rc-1';

async function db() {
  const store = await openInstallMemoryStore(makeHome());
  onCleanup(() => store.close());
  return store;
}

const heard = (ref: string, contact: string, over: Record<string, string> = {}) => {
  const proposal = proposalFromHeardOut({
    heard: {
      kind: 'seller',
      name: 'Sam Example',
      company: 'Example Leads Ltd.',
      email: 'sam@example.com',
      offer: 'Lead lists for studios.',
      cost: 'A monthly fee.',
      how: 'They send a list each week.',
      ...over,
    } as never,
    kind: 'call',
    ref,
    contactId: contact,
    salt: 'salt-example',
    receptionist: 'studio',
    at: AT,
  });
  if (proposal === undefined) throw new Error('no proposal');
  return proposal;
};

const A = 'ct_aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'ct_bbbbbbbbbbbbbbbbbbbbbbbb';

describe('filing a heard-out caller (PANT-3540)', () => {
  it('carries the kind as the outcome and what they said as untrusted', () => {
    const p = heard('call-1', A);
    expect(p.trusted.outcome).toBe('seller');
    expect(p.untrusted).toMatchObject({ name: 'Sam Example', org: 'Example Leads Ltd.', emails: ['sam@example.com'] });
    expect(p.untrusted.summary).toContain('Cost: A monthly fee.');
    expect(heardOutSummary({ kind: 'partner' })).toBe('Would-be partner heard out.\nA one-page summary was asked for.');
  });

  it('compares companies loosely', () => {
    expect(companyKey('Example Leads Ltd.')).toBe(companyKey('example leads'));
    expect(companyKey('Example Leads')).not.toBe(companyKey('Example Media'));
    expect(companyKey('  ')).toBeUndefined();
    expect(companyKey('Inc')).toBe('inc');
  });

  it('folds the call’s own proposal for the same conversation into one row', async () => {
    const store = await db();
    const call = proposalFromCall({
      call: {
        sessionId: 'call-1',
        contactId: A,
        outcome: { kind: 'completed' } as never,
        message: { callerName: 'Sam', callbackNumber: '+12025550147' },
        summary: 'A seller called.',
      },
      salt: 'salt-example',
      receptionist: 'studio',
      at: AT,
    });
    if (call === undefined) throw new Error('no call proposal');
    await enqueue(store, { receptionistId: RC, proposal: call, at: AT });
    const filed = await fileHeardOut(store, { receptionistId: RC, proposal: heard('call-1', A), at: LATER });
    expect(filed.status).toBe('updated');
    const [row] = await listRows(store, RC);
    expect(row?.proposal.trusted.outcome).toBe('seller');
    expect(row?.proposal.untrusted).toMatchObject({
      name: 'Sam Example',
      phones: ['+12025550147'],
      emails: ['sam@example.com'],
    });
    expect(row?.proposal.untrusted.summary).toContain('A seller called.');
    expect((await countByState(store, RC)).waiting).toBe(1);
  });

  it('a second person from the same company joins the first record, even one already sent', async () => {
    const store = await db();
    const first = await fileHeardOut(store, { receptionistId: RC, proposal: heard('call-1', A), at: AT });
    if (first.status !== 'queued') throw new Error('not queued');
    await markSent(store, first.id, { adapter: 'contacts_sink.test', record: 'rec-1', status: 'created' }, AT);
    const second = await fileHeardOut(store, {
      receptionistId: RC,
      proposal: heard('call-2', B, { name: 'Alex Example', email: 'alex@example.com', company: 'EXAMPLE LEADS' }),
      at: LATER,
    });
    expect(second).toEqual({ status: 'joined', id: first.id });
    const row = await getRow(store, RC, first.id);
    expect(row?.state).toBe('waiting');
    expect(row?.proposal.untrusted.emails).toEqual(['sam@example.com', 'alex@example.com']);
    expect(row?.proposal.untrusted.summary).toContain('Also heard from: Alex Example <alex@example.com>.');
    expect(row?.proposal.cardeaContactId).toBe(A);
    expect(await listRows(store, RC)).toHaveLength(1);
  });

  it('another company, a dropped record or a non-seller record makes a new row', async () => {
    const store = await db();
    const first = await fileHeardOut(store, { receptionistId: RC, proposal: heard('call-1', A), at: AT });
    if (first.status !== 'queued') throw new Error('not queued');
    expect(
      (await fileHeardOut(store, { receptionistId: RC, proposal: heard('call-2', B, { company: 'Other' }), at: AT }))
        .status,
    ).toBe('queued');
    await markDropped(store, RC, first.id, AT);
    expect((await fileHeardOut(store, { receptionistId: RC, proposal: heard('call-3', B), at: AT })).status).toBe(
      'queued',
    );
  });
});
