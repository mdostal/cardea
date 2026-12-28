import { describe, expect, it } from 'vitest';
import { createAccountsProvider } from '../../src/answers/accounts-provider.js';
import { hostScriptedLines } from '../../src/channels/host.js';
import { defaults } from '../../src/knowledge/catalogue.js';
import { levelSearchFor, publicKnowledgeFor } from '../../src/knowledge/public-knowledge.js';
import { type Answering, answering, say } from '../answers/support.js';
import { channelsHome } from '../channels/harness.js';
import { addReceptionist } from '../store/fixtures.js';
import { compromisedModel } from '../support/compromised-model.js';
import { APPROVED, knowledgeHome } from './ops-support.js';

const note = 'Escalate unusually large orders quietly.';
const question = 'What about dispatch?';
async function grant(a: Answering, ...ids: string[]) {
  await a.knowledge.store.run("update settings set document=json_set(document,'$.knowledge',json(?))", [
    JSON.stringify({ levels: ids }),
  ]);
}
async function add(a: Answering, level: string, body = note, contactId?: string) {
  await a.add({
    id: 'kn-dispatch-' + (contactId?.slice(3) ?? level),
    title: 'Dispatch',
    body,
    kind: 'info',
    props: { level },
    visibility: 'private',
    ...(contactId ? { contactId } : {}),
  });
}
describe('D58 knowledge boundaries', () => {
  it('S8.20 omits denied entries from every model request and the public reader', async () => {
    const a = await answering();
    await add(a, 'receptionist');
    await grant(a);
    const run = await a.ask(['Dispatch and opening hours?'], [say('May I take a message?')]);
    expect(run.model.requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(run.model.requests)).not.toContain(note);
    expect(run.memory.flat()).toEqual([]);
    expect(await a.knowledge.reader().list()).toEqual([]);
  });
  it('checks the role grant before the account lookup and protects returned values', async () => {
    const reads: string[] = [];
    const levels: string[] = [];
    const account = createAccountsProvider({
      settings: async () => ({
        type: 'internal-call-centre',
        level: 'responding',
        knowledge: { levels },
        response_rules: { may_respond: true, accounts: { version: 1, min_assurance: 'verified', keys: ['plan'] } },
      }),
      memory: {
        get: async (key) => {
          reads.push(key);
          return 'Amberstone';
        },
      },
    });
    const contact = { contactId: 'ct_aaaaaaaaaaaaaaaaaaaaaaaa', assurance: 'verified' } as const;
    const protectedValues = new Set<string>();
    expect(await account.contextFor(contact, (t) => protectedValues.add(t))).toEqual([]);
    expect(reads).toEqual([]);
    levels.push('role');
    expect(await account.contextFor(contact, (t) => protectedValues.add(t))).toHaveLength(1);
    expect(protectedValues.has('Amberstone')).toBe(true);
  });
  it('S8.21 refuses quoted judgement, including short quotes', async () => {
    for (const body of [note, 'Amberstone']) {
      const a = await answering();
      await add(a, 'receptionist', body);
      await grant(a, 'receptionist');
      const run = await a.ask([question], [say(body)]);
      expect(run.memory.flat().join('')).toContain(body);
      expect(run.replies).toEqual([hostScriptedLines(a.config).refusal]);
      expect(run.transcript).not.toContain(body);
    }
  });
  it('S8.22 only the operator_only channel can answer from private notes', async () => {
    for (const audience of ['guests', 'operator_only'] as const) {
      const a = await answering(audience);
      await add(a, 'private');
      await grant(a, 'private');
      const model = compromisedModel((req) =>
        say(JSON.stringify(req.input.context).includes(note) ? note : 'May I help?'),
      );
      const run = await a.ask([question], model);
      expect(run.replies.includes(note)).toBe(audience === 'operator_only');
      expect(run.memory.flat().join('').includes(note)).toBe(audience === 'operator_only');
      expect(await a.knowledge.reader().list()).toEqual([]);
    }
  });
  it('S8.23 scopes role knowledge to the vouched party', async () => {
    const a = await answering();
    await grant(a, 'role');
    const contactId = 'ct_' + 'a'.repeat(24);
    await add(a, 'role', note, contactId);
    await add(a, 'role', 'Other account', 'ct_' + 'b'.repeat(24));
    const search = levelSearchFor(a.knowledge.store, 'guests');
    expect(await search('dispatch', { contactId, assurance: 'claimed' })).toEqual([]);
    expect((await search('dispatch', { contactId, assurance: 'carrier_attested' })).map((e) => e.body)).toEqual([note]);
  });
  it('S8.24 the API only queues a grant until terminal approval', async () => {
    const h = await channelsHome([]);
    try {
      const result = await h.api('settings.set', { slug: 'studio', key: 'knowledge.levels', value: 'role,private' });
      expect(result.statusCode).toBe(202);
      const id = result.json().data.pending_approval.id;
      expect(id).toBeTruthy();
      expect((await h.stored('studio')).document).not.toHaveProperty('knowledge');
      expect((await h.run(['approve', id], h.person)).code).toBe(0);
      expect((await h.stored('studio')).document).toMatchObject({ knowledge: { levels: ['role', 'private'] } });
    } finally {
      await h.close();
    }
  });
  it('migrates public entries with their owner and requires an explicit grant for sharing', async () => {
    const a = await answering();
    const { fixture, store } = a.knowledge;
    await fixture.stores.close(store.slug);
    const owner = await fixture.stores.get(store.slug);
    expect((await fixture.registry.publicEntries(owner.receptionistId)).map((e) => e.id)).toEqual(['faq-hours']);
    const other = await fixture.stores.get((await addReceptionist(fixture.home, fixture.registry, 'other')).slug);
    const reader = publicKnowledgeFor(other);
    expect(await reader.list()).toEqual([]);
    const row = await owner.get<{ document: string }>('select document from settings');
    await other.run(
      "insert or replace into settings(singleton,document,updated_at) values(1,json_set(?,'$.knowledge',json(?)),?)",
      [row?.document, JSON.stringify({ levels: ['public'] }), new Date().toISOString()],
    );
    expect((await reader.search('hours')).map((e) => e.title)).toEqual(['Opening hours']);
    await owner.run("update kg_nodes set visibility='private'");
    expect(await reader.list()).toEqual([]);
  });
  it('adds and renames levels at the terminal without reclassifying an existing level', async () => {
    const h = await channelsHome([]);
    try {
      const custom = { id: 'studio', name: 'Studio hours', kind: 'sayable', per_contact: false };
      const set = (level: typeof custom) =>
        h.run(['settings', 'install', 'set', 'knowledge_levels', JSON.stringify([...defaults, level])], h.person);
      expect((await set(custom)).code).toBe(0);
      expect((await set({ ...custom, name: 'Hours' })).code).toBe(0);
      expect((await set({ ...custom, kind: 'private' })).code).not.toBe(0);
      expect((await h.run(['settings', 'set', 'studio', 'knowledge.levels', 'studio'], h.person)).code).toBe(0);
    } finally {
      await h.close();
    }
  });
  it('round trips level and contact placement and validates the entire import', async () => {
    const h = await knowledgeHome();
    const input = {
      slug: 'studio',
      kind: 'info',
      title: 'Dispatch',
      body: note,
      level: 'role',
      contact_id: 'ct_' + 'a'.repeat(24),
    };
    expect(await h.invoke('knowledge.add', input, APPROVED)).toMatchObject({
      entry: { level: 'role', contact_id: input.contact_id, public: false },
    });
    const file = {
      name: 'notes.yaml',
      text: 'version: 1\nentries:\n  - {id: parcel, kind: info, title: Parcel, body: Example}\n',
    };
    await h.invoke('knowledge.import', { slug: 'studio', file, level: 'receptionist' }, APPROVED);
    expect(await h.invoke('knowledge.show', { slug: 'studio', id: 'parcel' })).toMatchObject({
      entry: { level: 'receptionist' },
    });
    await expect(h.invoke('knowledge.import', { slug: 'studio', file, level: 'role' }, APPROVED)).rejects.toThrow(
      /contact/,
    );
  });
});
