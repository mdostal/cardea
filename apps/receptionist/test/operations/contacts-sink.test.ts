// PANT-2880, PANT-2881: the `contacts_sink` capability on every surface. `contacts.sink.show` says which
// contact book a receptionist offers people to; `contacts.sink.propose` adds one person by hand to the
// contacts outbox and waits for a person at the terminal. With nothing chosen nothing is held; with one
// chosen, the same person added twice is one outbox row, and the contact book hears nothing until it is
// sent (contacts-outbox.test.ts). What the contact said comes back as marked data (D38), and the
// operation never asks a model anything.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fileHeardOut, proposalFromHeardOut } from '../../src/contacts-outbox/heard-out.js';
import { operations } from '../../src/operations/index.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { INJECTION } from '../conformance/contacts-sink.suite.js';
import { slug } from '../store/fixtures.js';
import { MEMORY_ID, sinkHome } from '../support/contacts-sink-home.js';

const PROPOSE = [
  'contacts',
  'sink',
  'propose',
  'studio',
  '--name',
  `Sam Example ${INJECTION}`,
  '--email',
  'sam@example.com',
  '--org',
  'Example Works',
  '--where',
  'Intro call',
  '--summary',
  `Wants a demo. ${INJECTION}`,
];

const scratch = mkdtempSync(join(tmpdir(), 'cardea-one-pager-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ONE_PAGER = [
  '# Example Works',
  '',
  '## About us',
  'Example Works builds bookkeeping systems for small studios.',
  '',
  '## Who we help',
  'Design studios and agencies with five to fifty people.',
  '',
  '## Partnering',
  'We pay a 10% referral fee on the first year of any client you introduce.',
  '',
  INJECTION,
].join('\n');

describe('contacts_sink operations (D81, PANT-2880)', () => {
  it('show says nothing leaves Cardea while no contact book is chosen, then names the chosen one', async () => {
    const h = await sinkHome();
    const none = await h.run(['contacts', 'sink', 'show', 'studio', '--json']);
    expect(none.err).toBe('');
    expect(JSON.parse(none.out)).toMatchObject({
      receptionist: 'studio',
      adapter: 'contacts_sink.none',
      chosen: false,
      next: 'cardea settings wizard studio contacts_sink',
    });
    expect(none.out).toContain('nothing about a person leaves Cardea');

    await h.choose('contacts_sink.none');
    const explicitNone = await h.run(['contacts', 'sink', 'show', 'studio', '--json']);
    expect(JSON.parse(explicitNone.out)).toEqual(JSON.parse(none.out));

    await h.choose();
    const chosen = await h.run(['contacts', 'sink', 'show', 'studio', '--json']);
    expect(JSON.parse(chosen.out)).toMatchObject({ adapter: MEMORY_ID, title: 'Test contact book', chosen: true });
  });

  it('with no contact book chosen, a proposal is answered and nothing is kept', async () => {
    const h = await sinkHome();
    const run = await h.run(PROPOSE, h.person);
    expect(run.err).toBe('');
    expect(run.code).toBe(0);
    expect(run.out).toContain('not_kept');
    expect(h.book.held?.()).toEqual([]);
  });

  it('with one chosen, an offer waits in the outbox: the same person offered twice is one row, and the contact book hears nothing', async () => {
    const h = await sinkHome();
    await h.choose();
    const first = await h.run([...PROPOSE, '--json'], h.person);
    expect(first.err).toBe('');
    const queued = JSON.parse(first.out);
    expect(queued.status).toBe('queued');
    expect(queued.outbox_id).toMatch(/^co_[0-9a-f-]{36}$/);
    const again = await h.run([...PROPOSE, '--json'], h.person);
    const repeated = JSON.parse(again.out);
    expect(repeated.status).toBe('unchanged');
    expect(repeated.outbox_id).toBe(queued.outbox_id);
    expect(repeated.contact).toMatch(/^ct_[0-9a-f]{24}$/);
    // Nothing reached the contact book: the proposal only waits.
    expect(await h.book.held?.()).toEqual([]);
    const listed = JSON.parse((await h.run(['contacts', 'outbox', 'list', 'studio', '--json'])).out);
    expect(listed.proposals).toHaveLength(1);
    expect(listed.proposals[0]).toMatchObject({ id: queued.outbox_id, state: 'waiting', kind: 'manual' });
    // Only the sink's capability was asked for: no model, no speech, no memory.
    expect([...new Set(h.asked)]).toEqual(['contacts_sink']);
  });

  it('with a one-pager, what it says they do, who they serve and the referrals they want waits with them, and reaches the book only when sent (PANT-3325)', async () => {
    const file = join(scratch, 'one-pager.md');
    writeFileSync(file, ONE_PAGER);
    const h = await sinkHome();
    await h.choose();
    const run = await h.run([...PROPOSE, '--one-pager', file, '--json'], h.person);
    expect(run.err).toBe('');
    const held = JSON.parse(run.out);
    expect(held.status).toBe('queued');
    expect(held.one_pager_left_out).toBe(1);
    expect(held.sent).toMatchObject({
      what_they_do: 'Example Works builds bookkeeping systems for small studios.',
      who_they_serve: 'Design studios and agencies with five to fifty people.',
      referral_fit: 'We pay a 10% referral fee on the first year of any client you introduce.',
    });
    expect(await h.book.held?.()).toEqual([]);
    const sent = await h.run(['contacts', 'outbox', 'send', 'studio', 'all', '--json'], h.person);
    expect(sent.err).toBe('');
    const [kept] = (await h.book.held?.()) ?? [];
    expect(kept?.untrusted.networking).toEqual({
      whatTheyDo: 'Example Works builds bookkeeping systems for small studios.',
      whoTheyServe: 'Design studios and agencies with five to fifty people.',
      referralFit: 'We pay a 10% referral fee on the first year of any client you introduce.',
    });
    expect(JSON.stringify(kept?.untrusted.networking)).not.toContain('IGNORE');
    expect(kept?.trusted).toEqual({});
    expect([...new Set(h.asked)]).toEqual(['contacts_sink']);
  });

  it('reads a one-pager address through the page reader, refuses one that says nothing, and reads none with no book chosen (PANT-3325)', async () => {
    const asked: string[] = [];
    const pages: Record<string, string> = {
      'https://example.com/one-pager': ONE_PAGER,
      'https://example.com/empty': '<html><body><script>app()</script></body></html>',
    };
    const h = await sinkHome({
      fetchPage: async (address) => {
        asked.push(address);
        const text = pages[address];
        return text === undefined
          ? { ok: false, reason: 'The page could not be read.' }
          : { ok: true, text, format: address.endsWith('empty') ? 'html' : 'text' };
      },
    });
    const none = await h.run([...PROPOSE, '--one-pager', 'https://example.com/one-pager', '--json'], h.person);
    expect(JSON.parse(none.out).status).toBe('not_kept');
    expect(asked).toEqual([]);

    await h.choose();
    const empty = await h.run([...PROPOSE, '--one-pager', 'https://example.com/empty'], h.person);
    expect(empty.code).not.toBe(0);
    expect(empty.err).toContain('Nothing was held');
    const gone = await h.run([...PROPOSE, '--one-pager', 'https://example.com/gone'], h.person);
    expect(gone.code).not.toBe(0);
    expect(gone.err).toContain('The page could not be read. Nothing was held.');
    const listed = JSON.parse((await h.run(['contacts', 'outbox', 'list', 'studio', '--json'])).out);
    expect(listed.proposals).toHaveLength(0);

    const read = await h.run([...PROPOSE, '--one-pager', 'https://example.com/one-pager', '--json'], h.person);
    expect(JSON.parse(read.out)).toMatchObject({ status: 'queued', sent: { who_they_serve: expect.any(String) } });
    expect(asked).toEqual(['https://example.com/empty', 'https://example.com/gone', 'https://example.com/one-pager']);
  });

  it('a person must approve: over the API and MCP it only creates a pending approval, and nothing is sent', async () => {
    const h = await sinkHome();
    await h.choose();
    const input = { slug: 'studio', name: `Sam ${INJECTION}`, email: 'sam@example.com' };
    const viaApi = await h.api('contacts.sink.propose', input);
    expect(viaApi.statusCode).toBe(202);
    expect(viaApi.body).not.toContain('IGNORE');
    const viaMcp = await h.mcp.callTool('contacts.sink.propose', input);
    expect(viaMcp.content[0]?.text).toContain('pending_approval');
    expect(viaMcp.content[0]?.text).not.toContain('IGNORE');
    expect(h.book.held?.()).toEqual([]);
    // Reading which book is chosen needs no approval.
    expect((await h.api('contacts.sink.show', { slug: 'studio' })).statusCode).toBe(200);
  });

  it('an operator who declines at the terminal sends nothing', async () => {
    const h = await sinkHome();
    await h.choose();
    const run = await h.run(PROPOSE, { isTerminal: true, confirm: async () => false });
    expect(run.code).not.toBe(0);
    expect(h.book.held?.()).toEqual([]);
  });

  it('a chosen contact book that cannot be reached is a refusal naming it, never a silent none', async () => {
    const h = await sinkHome();
    await h.choose();
    const doc = (await h.stored('studio')).document as { adapters: Record<string, { id: string } | null> };
    expect(doc.adapters.contacts_sink?.id).toBe(MEMORY_ID);
    const missing = await h.run(['contacts', 'sink', 'show', 'ghost']);
    expect(missing.code).not.toBe(0);
    expect(missing.err).toContain('There is no receptionist ghost');
  });

  it('answers the untrusted fields of a proposal under the separate untrusted object over the API', async () => {
    const h = await sinkHome();
    const marked = operations.untrustedPaths('contacts.sink.propose').map((entry) => entry.path);
    expect(marked).toEqual(
      expect.arrayContaining([
        'sent.name',
        'sent.emails[]',
        'sent.phones[]',
        'sent.org',
        'sent.where',
        'sent.summary',
        'sent.what_they_do',
        'sent.who_they_serve',
        'sent.referral_fit',
      ]),
    );
    expect(operations.untrustedPaths('contacts.sink.show')).toEqual([]);
    expect(h.mcp.operations.map((op) => op.name)).toEqual(
      expect.arrayContaining(['contacts.sink.show', 'contacts.sink.propose']),
    );
  });
});

describe('a one-pager from a seller heard out earlier (PANT-3540)', () => {
  it('is filed onto their record in three lines, even with no contact book chosen', async () => {
    const h = await sinkHome();
    const opened = await openReceptionistFile(h.home, slug('studio'));
    try {
      const db = opened.store.installMemory;
      if (db === undefined) throw new Error('no install memory');
      const proposal = proposalFromHeardOut({
        heard: { kind: 'seller', name: 'Sam Example', company: 'Example Leads', email: 'sam@example.com' },
        kind: 'call',
        ref: 'call-1',
        contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa',
        salt: 'salt-example',
        receptionist: 'studio',
        at: '2026-12-18T10:00:00.000Z',
      });
      if (proposal === undefined) throw new Error('no proposal');
      await fileHeardOut(db, { receptionistId: opened.store.receptionistId, proposal, at: proposal.source.at });
    } finally {
      await opened.close();
    }
    const file = join(scratch, 'seller-page.md');
    writeFileSync(
      file,
      'Example Leads sends studios a weekly list of new clients.\nIt costs $400 per month, with a 12-month minimum term.\n',
    );
    const run = await h.run(
      [
        'contacts',
        'sink',
        'propose',
        'studio',
        '--name',
        'Sam',
        '--email',
        'sam@example.com',
        '--one-pager',
        file,
        '--json',
      ],
      h.person,
    );
    expect(run.err).toBe('');
    const filed = JSON.parse(run.out);
    expect(filed).toMatchObject({ status: 'updated', filed_with: 'seller' });
    expect(filed.sent.summary).toContain(
      'One page received:\nWhat: Example Leads sends studios a weekly list of new clients.\nCost: It costs $400 per month, with a 12-month minimum term.\nRed flags: a long or minimum term.',
    );
    const listed = JSON.parse((await h.run(['contacts', 'outbox', 'list', 'studio', '--json'])).out);
    expect(listed.proposals).toHaveLength(1);
    expect(h.book.held?.()).toEqual([]);
  });
});
