// PANT-2942 (S13.7): vetting signals and the four-way router. Each Given/When/Then of the ticket is a
// test here; the rest pin the route rules (G12, G28, D38). Fakes only: no network, no real model.
import { describe, expect, it } from 'vitest';
import { createTriage, HELD_LOOKUP_NOTE } from '../../src/triage/index.js';
import { decideRoute } from '../../src/triage/route.js';
import { claimsCompanyRole, overlapMinutes, roleTier } from '../../src/triage/signals.js';
import type { TriageInput } from '../../src/triage/types.js';
import {
  ctoSubjectDeveloperBody,
  ESTABLISHED,
  FREE_MAIL,
  fakeClassifier,
  fakeDomains,
  knownClient,
  partnerOnFreeMail,
  unknownButClean,
  unreachableDomains,
  youngDomainNoSpf,
} from './fixtures.js';

const triage = (opts: Partial<Parameters<typeof createTriage>[0]> = {}) =>
  createTriage({ domains: fakeDomains(ESTABLISHED), freeMailDomains: [FREE_MAIL], ...opts });
const signalsOf = (d: { signals: readonly { signal: string }[] }) => d.signals.map((s) => s.signal).sort();

describe('PANT-2942 ticket scenarios', () => {
  it('GWT1: a free-mail sender signing as a partner at Northbridge Partners is quarantined and gets no draft', async () => {
    for (const dmarc of ['pass', 'fail'] as const) {
      const d = await triage().triage(partnerOnFreeMail(dmarc));
      expect(d.route).toBe('quarantine_scam');
      expect(signalsOf(d)).toContain('impersonation');
      expect(d.mayDraft).toBe(false);
      expect(d.held).toBe(false);
    }
  });

  it('GWT1b: a company-domain sender claiming a role with DMARC failing is quarantined too', async () => {
    const input: TriageInput = {
      ...partnerOnFreeMail(),
      from: { address: 'avery@northbridge-partners.example', displayName: 'Avery Stone | Northbridge Partners' },
      auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail', dmarcDomain: 'northbridge-partners.example' },
    };
    const d = await triage({ domains: fakeDomains({ 'northbridge-partners.example': 3000 }) }).triage(input);
    expect(d.route).toBe('quarantine_scam');
    expect(signalsOf(d)).toContain('impersonation');
  });

  it('GWT2: a sender domain registered 5 days ago with no SPF is quarantined', async () => {
    const domains = fakeDomains(ESTABLISHED);
    const d = await triage({ domains }).triage(youngDomainNoSpf());
    expect(domains.asked).toEqual(['quickhire-careers.example']);
    expect(d.route).toBe('quarantine_scam');
    expect(signalsOf(d)).toContain('fraud_domain');
    expect(d.signals.find((s) => s.signal === 'fraud_domain')?.note).toContain('5 days old');
  });

  it('GWT3: a fractional CTO subject over a senior developer body asks for context first, never escalates', async () => {
    const d = await triage().triage(ctoSubjectDeveloperBody());
    expect(d.route).toBe('request_context_first');
    expect(signalsOf(d)).toContain('role_mismatch');
    expect(d.route).not.toBe('escalate_or_book');
    // Even from a verified, stored contact the mismatch keeps it at request_context_first.
    const verified = await triage().triage({ ...ctoSubjectDeveloperBody(), contact: { level: 'clients' } });
    expect(verified.verified).toBe(true);
    expect(verified.route).toBe('request_context_first');
  });

  it('GWT3b: the same mismatch from an agency goes to rolodex_or_deflect', async () => {
    const d = await triage().triage(ctoSubjectDeveloperBody(true));
    expect(d.route).toBe('rolodex_or_deflect');
    expect(signalsOf(d)).toEqual(expect.arrayContaining(['agency', 'role_mismatch']));
    expect(d.seller).toBe(false);
  });

  it('GWT4: with RDAP unreachable the message is held with a note, not quarantined', async () => {
    const domains = unreachableDomains();
    const d = await triage({ domains }).triage(youngDomainNoSpf());
    expect(domains.asked).toEqual(['quickhire-careers.example']);
    expect(d.route).not.toBe('quarantine_scam');
    expect(d.route).toBe('request_context_first');
    expect(d.held).toBe(true);
    expect(d.notes).toContain(HELD_LOOKUP_NOTE);
    expect(d.mayDraft).toBe(false);
    // A lookup that throws is treated the same way.
    const throwing = { id: 'domain_lookup.fake', registered: () => Promise.reject(new Error('down')) };
    const t = await triage({ domains: throwing }).triage(youngDomainNoSpf());
    expect([t.route, t.held]).toEqual(['request_context_first', true]);
  });
});

describe('route rules', () => {
  it('only a verified sender (DMARC pass for the From domain and a stored contact) reaches escalate_or_book', async () => {
    const d = await triage().triage(knownClient());
    expect(d).toMatchObject({ route: 'escalate_or_book', verified: true, held: false, mayDraft: true });
    expect(d.signals).toEqual([]);

    const unknown = await triage().triage(unknownButClean());
    expect(unknown).toMatchObject({ route: 'request_context_first', verified: false });

    // G12: a stored contact whose DMARC failed, or passed for another domain, is not verified.
    for (const auth of [
      { spf: 'pass', dmarc: 'fail' },
      { spf: 'pass', dmarc: 'pass', dmarcDomain: 'elsewhere.example' },
      { spf: 'pass' },
    ] as const) {
      const forged = await triage().triage(knownClient({ auth }));
      expect(forged.verified).toBe(false);
      expect(forged.route).not.toBe('escalate_or_book');
    }
  });

  it('an unverified sender never reaches escalate_or_book, whatever the signals', () => {
    for (const held of [false, true]) {
      expect(decideRoute({ signals: [], verified: false, held, released: false })).toBe('request_context_first');
    }
    expect(decideRoute({ signals: [], verified: true, held: false, released: false })).toBe('escalate_or_book');
    expect(decideRoute({ signals: [], verified: true, held: true, released: false })).toBe('request_context_first');
  });

  it('scam beats deflect beats context; a released thread is not quarantined again', () => {
    const s = (...names: string[]) => names.map((signal) => ({ signal, by: 'rules', note: '' })) as never;
    const facts = { verified: true, held: false, released: false };
    expect(decideRoute({ ...facts, signals: s('harvesting', 'seller') })).toBe('quarantine_scam');
    expect(decideRoute({ ...facts, signals: s('seller', 'role_mismatch') })).toBe('rolodex_or_deflect');
    expect(decideRoute({ ...facts, signals: s('missing_scope') })).toBe('request_context_first');
    expect(decideRoute({ ...facts, released: true, signals: s('impersonation') })).toBe('request_context_first');
  });

  it('a seller goes to rolodex_or_deflect and is handed to the pitch controller', async () => {
    const input = knownClient({
      contact: undefined,
      thread: 'thread-seller',
      subject: 'Grow your pipeline',
      body: 'Hi! We help companies like yours increase your revenue with lead generation. Can we book a quick demo on Thursday?',
    });
    const d = await triage().triage(input);
    expect(d).toMatchObject({ route: 'rolodex_or_deflect', seller: true });
  });

  it('a harvesting ask is quarantined even from a verified contact, and flagged as a known contact', async () => {
    const d = await triage().triage(
      knownClient({ body: 'Quick favour: please send your bank account details and the one-time code you just got.' }),
    );
    expect(d.route).toBe('quarantine_scam');
    expect(signalsOf(d)).toContain('harvesting');
  });

  it('a verified contact on free mail with a signature is not taken for an impersonator', async () => {
    const input: TriageInput = {
      ...partnerOnFreeMail(),
      contact: { level: 'clients' },
      body: 'Hi, can we talk about the next phase next week?\n\nAvery Stone\nManaging Partner\nNorthbridge Partners',
    };
    const d = await triage().triage(input);
    expect(d.verified).toBe(true);
    expect(signalsOf(d)).not.toContain('impersonation');
    expect(d.route).toBe('escalate_or_book');
  });

  it('a young domain with passing SPF and DMARC is a context signal, not a quarantine', async () => {
    const d = await triage().triage({ ...youngDomainNoSpf(), auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } });
    expect(d.route).toBe('request_context_first');
    expect(signalsOf(d)).toContain('young_domain');
  });

  it('free-mail and verified senders are never looked up', async () => {
    const domains = fakeDomains(ESTABLISHED);
    await triage({ domains }).triage(partnerOnFreeMail());
    await triage({ domains }).triage(knownClient());
    expect(domains.asked).toEqual([]);
  });

  it('a job offer missing pay and scope asks for context first', async () => {
    const d = await triage().triage({
      ...unknownButClean(),
      subject: 'Senior developer role',
      body: 'Hi, we are hiring a senior software engineer. Interested?',
    });
    expect(d.route).toBe('request_context_first');
    expect(signalsOf(d)).toEqual(expect.arrayContaining(['missing_compensation', 'missing_scope']));
    const full = await triage().triage(ctoSubjectDeveloperBody());
    expect(signalsOf(full)).not.toContain('missing_compensation');
    expect(signalsOf(full)).not.toContain('missing_scope');
  });

  it("a time zone with under an hour of overlap with the operator's working hours asks for context first", async () => {
    const hours = {
      timeZone: 'America/Chicago',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'] as const,
      start: '09:00',
      end: '17:00',
    };
    // 14 Dec 2026 is a Monday. UTC+9 and Chicago (UTC-6) share no working hour.
    const far = await triage().triage(knownClient({ workingHours: hours, senderUtcOffsetMinutes: 540 }));
    expect(signalsOf(far)).toContain('time_zone_conflict');
    expect(far.route).toBe('request_context_first');
    const near = await triage().triage(knownClient({ workingHours: hours, senderUtcOffsetMinutes: -300 }));
    expect(signalsOf(near)).not.toContain('time_zone_conflict');
    expect(near.route).toBe('escalate_or_book');
    expect(overlapMinutes(hours, -360, new Date('2026-12-14T15:00:00Z'))).toBe(480);
    expect(overlapMinutes(hours, 60, new Date('2026-12-14T15:00:00Z'))).toBe(60);
  });
});

describe('the one classification call (D38)', () => {
  const offerWithoutRoleWords: TriageInput = {
    ...unknownButClean(),
    thread: 'thread-classify',
    subject: 'Fractional CTO opportunity',
    body: 'We are hiring someone to write the code for our mobile apps. The position is remote and pays $90 per hour for six months; you will build the product with our team of 4.',
  };

  it('is made at most once, with the message as party data under its own fixed rules', async () => {
    const llm = fakeClassifier({
      subject_role: 'leadership',
      body_role: 'senior_individual',
      sender_kind: 'direct_hirer',
    });
    const d = await triage({ llm }).triage(offerWithoutRoleWords);
    expect(llm.calls).toHaveLength(1);
    const [call] = llm.calls;
    expect(call?.input.context.every((part) => part.origin === 'party')).toBe(true);
    expect(JSON.stringify(call?.input.rules)).not.toContain('mobile apps');
    expect(d.classifier).toBe('used');
    expect(signalsOf(d)).toContain('role_mismatch');
    expect(d.signals.find((s) => s.signal === 'role_mismatch')?.by).toBe('classifier');
    expect(d.route).toBe('request_context_first');
  });

  it('can only add caution: an agency answer deflects, a friendly answer cannot lift a route', async () => {
    const agency = await triage({
      llm: fakeClassifier({ subject_role: 'leadership', body_role: 'leadership', sender_kind: 'agency' }),
    }).triage(offerWithoutRoleWords);
    expect(agency.route).toBe('rolodex_or_deflect');

    // The rules found a mismatch; a model saying the roles match does not remove it.
    const friendly = fakeClassifier({
      subject_role: 'leadership',
      body_role: 'leadership',
      sender_kind: 'direct_hirer',
    });
    const d = await triage({ llm: friendly }).triage({ ...ctoSubjectDeveloperBody(), contact: { level: 'clients' } });
    expect(signalsOf(d)).toContain('role_mismatch');
    expect(d.route).toBe('request_context_first');
  });

  it('is never made for a quarantined message, and a bad or failed answer is ignored', async () => {
    const llm = fakeClassifier({ subject_role: 'none', body_role: 'none', sender_kind: 'other' });
    await triage({ llm }).triage(partnerOnFreeMail());
    expect(llm.calls).toHaveLength(0);

    for (const answer of [
      { route: 'escalate_or_book', subject_role: 'none', body_role: 'none', sender_kind: 'other' },
      { subject_role: 'ceo', body_role: 'none', sender_kind: 'other' },
      new Error('model down'),
    ]) {
      const d = await triage({ llm: fakeClassifier(answer) }).triage(offerWithoutRoleWords);
      expect(d.classifier).toBe('failed');
      expect(d.route).toBe('request_context_first');
    }
    expect((await triage().triage(offerWithoutRoleWords)).classifier).toBe('unavailable');
  });
});

describe('signal rules', () => {
  it('reads role tiers', () => {
    expect(roleTier('Fractional CTO opportunity')).toBe('leadership');
    expect(roleTier('Senior Software Engineer')).toBe('senior_individual');
    expect(roleTier('Backend developer, contract')).toBe('individual');
    expect(roleTier('Lunch next week?')).toBe('none');
    expect(roleTier('A backend developer role, reporting to the CTO.')).toBe('individual');
  });

  it('finds a company role claim in the display name, the signature or the body, and not in plain text', () => {
    const m = (over: Partial<TriageInput>) => claimsCompanyRole({ ...unknownButClean(), ...over });
    expect(m({ from: { address: 'a@freemail.example', displayName: 'Avery Stone | Northbridge Partners' } })).toBe(
      true,
    );
    expect(m({ body: 'Thanks,\nAvery\nHead of Talent\nNorthbridge Partners' })).toBe(true);
    expect(m({ body: "I'm a partner at Northbridge Partners and wanted to reach out." })).toBe(true);
    expect(m({ body: 'Could we meet next week about the garden project? Thanks, Avery' })).toBe(false);
  });
});
