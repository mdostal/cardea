import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SLUG } from '../support/fake-providers.js';
import { meetingsHome } from './meetings-home.js';

it('holds the networking chat and labelled transcript, matches contacts and protects evidence on every surface', async () => {
  const h = await meetingsHome();
  try {
    const path = join(import.meta.dirname, '../meetings/chat/fixtures/speed-networking-meet.txt');
    const id = JSON.parse(
      (
        await h.must([
          'meetings',
          'chat',
          'import',
          SLUG,
          path,
          '--title',
          'Mixer',
          '--date',
          '2026-12-10',
          '--format',
          'meet',
          '--yes',
          '--json',
        ])
      ).out,
    ).meeting;
    const input = { slug: SLUG, id };
    const address = 'avery@lindqvist-atelier.example.com';
    expect((await h.api('contacts.add', { slug: SLUG, name: 'Existing Example', email: address })).status).toBe(200);
    await h.withStore(async (_, db) => {
      await db.run(
        "insert into calls(id,contact_id,started_at,ended_at,channel_id,runtime_id,model_id,rules_hash,outcome_kind,outcome_json,counters_json,recording_state,meeting_id) values('test-call','key','start','end','fake','fake','fake','hash','ended','{}','{}','on',?)",
        [id],
      );
      await db.run(
        "insert into call_turns(call_id,idx,role,text,speaker) values('test-call',1,'party','voice@example.org','Voice Example'),('test-call',2,'assistant','agent@example.org','Agent'),('test-call',3,'party','unknown@example.org',null)",
      );
    });
    const run = async (action: string, ...args: string[]) =>
      JSON.parse((await h.must(['meetings', 'contacts', action, SLUG, id, ...args, '--yes', '--json'])).out);
    expect((await run('extract')).added).toBe(15);
    expect((await run('extract')).added).toBe(0);
    const rows = JSON.parse((await h.must(['meetings', 'contacts', 'list', SLUG, id, '--json'])).out).contacts;
    expect(
      rows.map(
        (row: { fields: { field: string; value: string }[] }) =>
          row.fields.find((v) => v.field === 'name')?.value.split(' ')[0],
      ),
    ).toEqual([
      'Avery',
      'Bram',
      'Celeste',
      'Dario',
      'Elif',
      'Farrah',
      'Gideon',
      'Hollis',
      'Imogen',
      'Jasper',
      'Kirra',
      'Lorcan',
      'Mireille',
      'Nikolai',
      'Voice',
    ]);
    expect(rows[0]).toMatchObject({ state: 'draft', update: true, matches: ['Existing Example'] });
    expect(rows.at(-1).fields[0]).toMatchObject({
      source: 'transcript',
      message: 'test-call:1',
      value: 'voice@example.org',
    });
    const api = (await h.api('meetings.contacts.list', input)).body;
    const mcp = await h.mcp.callTool('meetings.contacts.list', input);
    expect(mcp.isError, mcp.content[0]?.text).toBeFalsy();
    for (const envelope of [api, JSON.parse((mcp.content[0]?.text ?? '').replace(/^[^{]*/, ''))]) {
      expect(JSON.stringify(envelope.data)).not.toMatch(/Avery|Existing Example|example\.org/);
      expect(JSON.stringify(envelope.untrusted)).toContain(address);
      expect(JSON.stringify(envelope.untrusted)).toContain('Existing Example');
    }
    const first = rows[0].id;
    expect((await run('approve', first)).state).toBe('approved');
    const change = { ...input, contact: first, field: 'role', value: 'Designer' };
    const ask = (await h.api('meetings.contacts.edit', change)).body;
    const confirm = ask.error.message.replace(/^Confirmation required: /, '');
    expect(confirm).not.toContain('Designer');
    const edited = (await h.api('meetings.contacts.edit', { ...change, confirm })).body.data;
    expect(edited.state).toBe('draft');
    expect(edited.id).not.toBe(first);
    expect((await run('reject', edited.id)).state).toBe('rejected');
    expect((await run('extract')).added).toBe(0);
    const review = (await h.api('meetings.contacts.list', input)).body;
    expect(review.data.contacts[0]).toMatchObject({ id: edited.id, state: 'rejected' });
    expect(JSON.stringify(review.untrusted)).toContain('Designer');
    await h.withStore(async (_, db) => {
      await db.run("delete from call_turns where call_id='test-call'");
      expect(await db.get('select count(*) as n from meeting_contacts')).toEqual({ n: 14 });
      await db.run('delete from meetings where id=?', [id]);
      expect(await db.get('select count(*) as n from meeting_contacts')).toEqual({ n: 0 });
    });
    expect(h.logText()).not.toMatch(/Designer|Avery|example\.org/);
  } finally {
    await h.close();
  }
});
