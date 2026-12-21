// PANT-2881: the contacts outbox on every surface (D81, D41, D27). A person offered to the contact book
// waits in the outbox; nothing reaches the sink until the operator sends it, and over the API and MCP
// a send only creates a pending approval that a person approves at the terminal. A send is once: a
// retry of a sent row, or of a row whose first try failed, ends in one record. A failing contact book
// leaves the row failed and retryable. What the contact said comes back only as marked data.
import { describe, expect, it } from 'vitest';
import { CONTACTS_SINK_CAPABILITY } from '../../src/contracts/contacts-sink.js';
import { INJECTION } from '../conformance/contacts-sink.suite.js';
import { MEMORY_ID, sinkHome } from '../support/contacts-sink-home.js';

type Home = Awaited<ReturnType<typeof sinkHome>>;

const person = (email: string, extra: string[] = []) => [
  'contacts',
  'sink',
  'propose',
  'studio',
  '--name',
  `Sam ${INJECTION}`,
  '--email',
  email,
  '--summary',
  `Wants a demo. ${INJECTION}`,
  ...extra,
  '--json',
];

async function hold(h: Home, email: string): Promise<string> {
  const made = await h.run(person(email), h.person);
  expect(made.err).toBe('');
  return JSON.parse(made.out).outbox_id as string;
}

const listed = async (h: Home, ...more: string[]) =>
  JSON.parse((await h.run(['contacts', 'outbox', 'list', 'studio', '--json', ...more])).out);

describe('contacts outbox operations (PANT-2881)', () => {
  it('holds every proposal: nothing reaches the contact book until it is sent', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await hold(h, 'sam@example.com');
    expect(id).toMatch(/^co_/);
    expect(await h.book.held?.()).toEqual([]);
    const out = await listed(h);
    expect(out).toMatchObject({
      chosen: true,
      auto_send: false,
      counts: { waiting: 1, sent: 0, dropped: 0, failed: 0 },
    });
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0]).toMatchObject({ id, state: 'waiting', kind: 'manual', sent_at: null });
    expect(await h.book.held?.()).toEqual([]);
  });

  it('with no contact book chosen nothing is held, and a send says why it cannot go', async () => {
    const h = await sinkHome();
    const made = JSON.parse((await h.run(person('sam@example.com'), h.person)).out);
    expect(made).toMatchObject({ status: 'not_kept', outbox_id: null });
    expect((await listed(h)).proposals).toEqual([]);
    const sent = await h.run(['contacts', 'outbox', 'send', 'studio', 'all'], h.person);
    expect(sent.code).not.toBe(0);
    expect(sent.err).toContain('No contact book is connected');
  });

  it('over the API and MCP a send only creates a pending approval; approving at the terminal sends it once', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await hold(h, 'sam@example.com');

    const viaApi = await h.api('contacts.outbox.send', { slug: 'studio', id });
    expect(viaApi.statusCode).toBe(202);
    expect(viaApi.body).not.toContain('IGNORE');
    const approval = (viaApi.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    const viaMcp = await h.mcp.callTool('contacts.outbox.send', { slug: 'studio', id });
    expect(viaMcp.content[0]?.text).toContain('pending_approval');
    expect(await h.book.held?.()).toEqual([]);
    expect((await listed(h)).proposals[0].state).toBe('waiting');

    const approved = await h.approvals.approve(approval, 'operator-example');
    expect(approved.ok).toBe(true);
    const held = await h.book.held?.();
    expect(held).toHaveLength(1);
    // What the contact said stays in the untrusted half of the record.
    expect(held?.[0]?.untrusted.name).toContain(INJECTION);
    expect(JSON.stringify(held?.[0]?.trusted)).not.toContain('IGNORE');
    const after = await listed(h);
    expect(after.proposals[0]).toMatchObject({ id, state: 'sent' });
    expect(after.counts).toEqual({ waiting: 0, sent: 1, dropped: 0, failed: 0 });
  });

  it('a person at the terminal who declines sends nothing, and --yes cannot stand in for them', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await hold(h, 'sam@example.com');
    const declined = await h.run(['contacts', 'outbox', 'send', 'studio', id], {
      isTerminal: true,
      confirm: async () => false,
    });
    expect(declined.code).not.toBe(0);
    const scripted = await h.run(['contacts', 'outbox', 'send', 'studio', id, '--yes']);
    expect(scripted.code).not.toBe(0);
    expect(await h.book.held?.()).toEqual([]);
  });

  it('a retry is idempotent: a sent row is never offered again, and send all sends each row once', async () => {
    const h = await sinkHome();
    await h.choose();
    const first = await hold(h, 'sam@example.com');
    await hold(h, 'riley@example.com');
    const sent = JSON.parse((await h.run(['contacts', 'outbox', 'send', 'studio', 'all', '--json'], h.person)).out);
    expect(sent).toMatchObject({ sent: 2, failed: 0 });
    expect(await h.book.held?.()).toHaveLength(2);
    // Again: the rows are already sent and the contact book is not asked.
    const calls: unknown[] = [];
    const real = h.book.propose.bind(h.book);
    h.book.propose = async (proposal) => {
      calls.push(proposal);
      return real(proposal);
    };
    const again = JSON.parse((await h.run(['contacts', 'outbox', 'send', 'studio', first, '--json'], h.person)).out);
    expect(again.results).toEqual([{ id: first, result: 'already_sent' }]);
    const all = JSON.parse((await h.run(['contacts', 'outbox', 'send', 'studio', 'all', '--json'], h.person)).out);
    expect(all.results).toEqual([]);
    expect(calls).toEqual([]);
    expect(await h.book.held?.()).toHaveLength(2);
  });

  it('a contact book that fails leaves the row failed and retryable, and the retry makes one record', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await hold(h, 'sam@example.com');
    const real = h.book.propose.bind(h.book);
    h.book.propose = async () => {
      throw Object.assign(new Error('token sk-live-0123 rejected'), { name: 'BookDown' });
    };
    const failed = JSON.parse((await h.run(['contacts', 'outbox', 'send', 'studio', id, '--json'], h.person)).out);
    expect(failed).toMatchObject({ sent: 0, failed: 1 });
    expect(failed.results[0]).toMatchObject({ id, result: 'failed', note: 'sink_error: BookDown' });
    // The failure's own words are not kept or shown.
    expect(JSON.stringify(failed)).not.toContain('sk-live');
    const row = (await listed(h, '--state', 'failed')).proposals[0];
    expect(row).toMatchObject({ id, state: 'failed', attempts: 1, last_error: 'sink_error: BookDown' });
    expect(JSON.stringify(row)).not.toContain('sk-live');

    h.book.propose = real;
    const retried = JSON.parse((await h.run(['contacts', 'outbox', 'send', 'studio', 'all', '--json'], h.person)).out);
    expect(retried).toMatchObject({ sent: 1, failed: 0 });
    expect(await h.book.held?.()).toHaveLength(1);
    expect((await listed(h)).proposals[0]).toMatchObject({ id, state: 'sent', attempts: 2, last_error: null });
  });

  it('a contact book that hangs is a failed send, not a hung one', async () => {
    const h = await sinkHome();
    await h.choose();
    const id = await hold(h, 'sam@example.com');
    const { sendRow } = await import('../../src/contacts-outbox/send.js');
    const { openInstallMemoryStore } = await import('../../src/store/install-memory-store.js');
    const db = await openInstallMemoryStore(h.home);
    try {
      const { getRow } = await import('../../src/contacts-outbox/store.js');
      const row = await db.get<{ receptionist_id: string }>(
        'select receptionist_id from contacts_outbox where id = ?',
        [id],
      );
      const found = await getRow(db, row?.receptionist_id ?? '', id);
      if (found === undefined) throw new Error('row missing');
      const done = await sendRow(
        db,
        found,
        { ...h.book, propose: () => new Promise(() => {}) },
        MEMORY_ID,
        () => new Date().toISOString(),
        {
          timeoutMs: 20,
        },
      );
      expect(done).toEqual({ id, result: 'failed', error: 'timeout' });
    } finally {
      await db.close();
    }
  });

  it('drop throws a row away without sending; a sent row cannot be dropped; dropped stays dropped', async () => {
    const h = await sinkHome();
    await h.choose();
    const a = await hold(h, 'sam@example.com');
    const b = await hold(h, 'riley@example.com');
    const dropped = JSON.parse((await h.run(['contacts', 'outbox', 'drop', 'studio', a, '--json'])).out);
    expect(dropped).toMatchObject({ dropped: 1 });
    expect(await h.book.held?.()).toEqual([]);
    expect(JSON.parse((await h.run(['contacts', 'outbox', 'drop', 'studio', a, '--json'])).out).results[0].result).toBe(
      'already_dropped',
    );
    // A dropped row is not sent by `send all`.
    await h.run(['contacts', 'outbox', 'send', 'studio', 'all'], h.person);
    expect(await h.book.held?.()).toHaveLength(1);
    const refused = JSON.parse((await h.run(['contacts', 'outbox', 'drop', 'studio', b, '--json'])).out);
    expect(refused.results[0]).toMatchObject({ id: b, result: 'refused' });
    // Offering the dropped person again by hand puts them back to wait.
    const again = JSON.parse((await h.run(person('sam@example.com'), h.person)).out);
    expect(again).toMatchObject({ status: 'updated', outbox_id: a });
    expect((await listed(h, '--state', 'waiting')).proposals.map((p: { id: string }) => p.id)).toEqual([a]);
    // `drop all` empties what waits.
    expect(JSON.parse((await h.run(['contacts', 'outbox', 'drop', 'studio', 'all', '--json'])).out).dropped).toBe(1);
  });

  it('refuses an id that is not one, and one that is not there', async () => {
    const h = await sinkHome();
    await h.choose();
    expect((await h.run(['contacts', 'outbox', 'drop', 'studio', 'not-an-id'])).code).not.toBe(0);
    const missing = await h.run(['contacts', 'outbox', 'drop', 'studio', 'co_00000000-0000-4000-8000-000000000000']);
    expect(missing.code).not.toBe(0);
    expect(missing.err).toContain('There is no proposal');
  });

  it('answers what the contact said under the separate untrusted object, never in a prompt path', async () => {
    const h = await sinkHome();
    const marked = (name: string) => h.mcp.operations.find((op) => op.name === name);
    expect(marked('contacts.outbox.list')).toBeDefined();
    expect(marked('contacts.outbox.send')).toBeDefined();
    expect(marked('contacts.outbox.drop')).toBeDefined();
    await h.choose();
    await hold(h, 'sam@example.com');
    const viaApi = await h.api('contacts.outbox.list', { slug: 'studio' });
    expect(viaApi.statusCode).toBe(200);
    const body = viaApi.json() as {
      data: { proposals: Record<string, unknown>[] };
      untrusted: Record<string, { text: string; source: string }>;
    };
    expect(body.untrusted['proposals[0].name']?.text).toContain(INJECTION);
    expect(body.untrusted['proposals[0].summary']?.source).toBe('summary');
    expect(JSON.stringify(body.data)).not.toContain('IGNORE');
    expect(CONTACTS_SINK_CAPABILITY).toBe('contacts_sink');
  });
});

describe('contacts_sink.auto_send (PANT-2881, D41)', () => {
  const key = ['settings', 'set', 'studio', 'contacts_sink.auto_send'];

  it('is off by default; turning it on needs a person at the terminal, turning it off does not', async () => {
    const h = await sinkHome();
    const shown = await h.run(['settings', 'show', 'studio']);
    expect(shown.out).toMatch(/contacts_sink\.auto_send\s+false/);
    expect(JSON.parse((await h.run(['contacts', 'sink', 'show', 'studio', '--json'])).out).auto_send).toBe(false);

    const scripted = await h.run([...key, 'true', '--yes']);
    expect(scripted.code).not.toBe(0);
    expect((await h.stored('studio')).document).not.toHaveProperty('contacts_sink');

    const viaApi = await h.api('settings.set', { slug: 'studio', key: 'contacts_sink.auto_send', value: 'true' });
    expect(viaApi.statusCode).toBe(202);
    const pending = (viaApi.json() as { data: { pending_approval: { id: string } } }).data.pending_approval.id;
    expect((await h.stored('studio')).document).not.toHaveProperty('contacts_sink');

    const approved = await h.approvals.approve(pending, 'operator-example');
    expect(approved.ok).toBe(true);
    expect(JSON.parse((await h.run(['contacts', 'sink', 'show', 'studio', '--json'])).out).auto_send).toBe(true);

    // Off again: a safer setting, so no approval is asked.
    const off = await h.run([...key, 'false']);
    expect(off.err).toBe('');
    expect(JSON.parse((await h.run(['contacts', 'sink', 'show', 'studio', '--json'])).out).auto_send).toBe(false);
  });

  it('a person at the terminal can turn it on', async () => {
    const h = await sinkHome();
    const on = await h.run([...key, 'true'], h.person);
    expect(on.err).toBe('');
    expect(on.code).toBe(0);
    expect(JSON.parse((await h.run(['contacts', 'sink', 'show', 'studio', '--json'])).out).auto_send).toBe(true);
  });
});
