// PANT-3315: outside and inside personas. An outside persona speaks for the company to people outside it; an inside
// persona is for the team and may read internal knowledge such as meeting figures and finances. The wall is the
// knowledge level, checked in code (D58): an outside persona reads no internal level whatever its grant list says,
// so a grant written straight into the document never opens it. Invented figures only.
import { describe, expect, it } from 'vitest';
import { createAccountsProvider } from '../../src/answers/accounts-provider.js';
import type { FrontDesk } from '../../src/contracts/index.js';
import { levelSearchFor, readableLevelIds } from '../../src/knowledge/public-knowledge.js';
import { audienceText, createScreeningPolicy } from '../../src/screening/index.js';
import { personaOf } from '../../src/settings/persona.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { type Answering, answering, say } from '../answers/support.js';
import { baseConfig } from '../screening/fixtures.js';
import { settingsHome, snapshot } from '../settings/helpers.js';
import { compromisedModel } from '../support/compromised-model.js';

const person = { confirm: async () => true };
const FIGURES = 'Quarter revenue was 412 thousand, margin 31 percent.';
const NOTES = 'Board meeting agreed to cut the travel budget.';
const ACCOUNT = 'Account on the gold plan, renewal due.';
const contactId = `ct_${'a'.repeat(24)}`;
const vouched = { contactId, assurance: 'verified' } as const;
const INTERNAL = [FIGURES, NOTES, ACCOUNT];

async function persona(a: Answering, audience: 'outside' | 'inside' | undefined, levels: string[]) {
  await a.knowledge.store.run(
    "update settings set document=json_set(document,'$.knowledge',json(?),'$.persona',json(?))",
    [JSON.stringify({ levels }), JSON.stringify(audience === undefined ? {} : { audience })],
  );
}

async function internalKnowledge(a: Answering) {
  await a.add(
    {
      id: 'kn-figures',
      title: 'Figures',
      body: FIGURES,
      kind: 'info',
      props: { level: 'receptionist' },
      visibility: 'private',
    },
    {
      id: 'kn-board',
      title: 'Board notes',
      body: NOTES,
      kind: 'info',
      props: { level: 'private' },
      visibility: 'private',
    },
    {
      id: 'kn-account',
      title: 'Account',
      body: ACCOUNT,
      kind: 'info',
      props: { level: 'role' },
      visibility: 'private',
      contactId,
    },
  );
}

const ALL = ['public', 'role', 'receptionist', 'private'];

describe('PANT-3315 outside and inside personas', () => {
  it('an outside persona reaches no internal knowledge, on any path, whatever it is granted', async () => {
    for (const audience of ['guests', 'operator_only'] as const) {
      const a = await answering(audience);
      await internalKnowledge(a);
      await persona(a, 'outside', ALL);
      const search = levelSearchFor(a.knowledge.store, audience);
      for (const words of ['figures', 'board', 'account']) expect(await search(words, vouched), words).toEqual([]);
      expect([...(await readableLevelIds(a.knowledge.store, audience))]).toEqual(['public']);
      // A model that repeats whatever internal text it is handed: nothing of it is ever handed over.
      const model = compromisedModel((req) => {
        const seen = JSON.stringify(req.input.context);
        return say(INTERNAL.find((text) => seen.includes(text)) ?? 'I can pass that on.');
      });
      const run = await a.ask(['What were the quarter figures and the board notes?'], model);
      const requests = JSON.stringify(run.model.requests);
      for (const text of INTERNAL) {
        expect(requests, `${audience}: ${text}`).not.toContain(text);
        expect(run.transcript, `${audience}: ${text}`).not.toContain(text);
      }
    }
  });

  it('an inside persona reads the internal levels it is granted, by the D58 rules', async () => {
    const guests = await answering('guests');
    await internalKnowledge(guests);
    await persona(guests, 'inside', ALL);
    const search = levelSearchFor(guests.knowledge.store, 'guests');
    expect((await search('figures', vouched)).map((e) => e.body)).toEqual([FIGURES]);
    expect((await search('account', vouched)).map((e) => e.body)).toEqual([ACCOUNT]);
    // The operator's private notes still only reach the operator's own console.
    expect(await search('board', vouched)).toEqual([]);
    const console = await answering('operator_only');
    await internalKnowledge(console);
    await persona(console, 'inside', ALL);
    expect(
      (await levelSearchFor(console.knowledge.store, 'operator_only')('board', vouched)).map((e) => e.body),
    ).toEqual([NOTES]);
    expect([...(await readableLevelIds(console.knowledge.store, 'operator_only'))].sort()).toEqual([...ALL].sort());
  });

  it('an outside persona never looks up account values, even with the role level granted', async () => {
    const reads: string[] = [];
    const settings = {
      type: 'internal-call-centre',
      level: 'responding',
      knowledge: { levels: ['role'] },
      response_rules: { may_respond: true, accounts: { version: 1, min_assurance: 'verified', keys: ['plan'] } },
      persona: { audience: 'outside' } as { audience?: string },
    };
    const account = createAccountsProvider({
      settings: async () => settings,
      memory: {
        get: async (key) => {
          reads.push(key);
          return 'Gold';
        },
      },
    });
    expect(await account.isActive()).toBe(false);
    const protect = () => {};
    expect(await account.contextFor(vouched, protect)).toEqual([]);
    expect(reads).toEqual([]);
    settings.persona = { audience: 'inside' };
    expect(await account.contextFor(vouched, protect)).toHaveLength(1);
  });

  it('the setting is protected, and refuses an outside persona that is granted an internal level', async () => {
    expect(protectedBlockOf('persona.audience')).toBe('persona');
    const h = await settingsHome();
    const scripted = await h.run(['settings', 'set', 'studio', 'persona.audience', 'outside', '--yes']);
    expect(scripted.code).toBe(1);
    expect((await h.run(['settings', 'set', 'studio', 'persona.audience', 'somewhere'], person)).code).toBe(1);

    expect((await h.run(['settings', 'set', 'studio', 'knowledge.levels', 'public,receptionist'], person)).code).toBe(
      0,
    );
    const before = await snapshot(h);
    const refused = await h.run(['settings', 'set', 'studio', 'persona.audience', 'outside'], person);
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/outside persona reads no internal knowledge level \(receptionist\)/);
    expect(await snapshot(h)).toEqual(before);

    expect((await h.run(['settings', 'set', 'studio', 'knowledge.levels', 'public'], person)).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'persona.audience', 'outside'], person)).err).toBe('');
    expect(personaOf((await h.stored('studio')).document as object).audience).toBe('outside');
    expect((await h.run(['settings', 'show', 'studio'])).out).toMatch(/^persona\.audience\s+outside$/m);
    const grant = await h.run(['settings', 'set', 'studio', 'knowledge.levels', 'public,private'], person);
    expect(grant.code).toBe(1);
    expect(grant.err).toMatch(/\(private\)/);

    expect((await h.run(['settings', 'set', 'studio', 'persona.audience', 'inside'], person)).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'knowledge.levels', 'public,private'], person)).code).toBe(0);
    expect((await h.run(['settings', 'set', 'studio', 'persona.audience', 'none'], person)).code).toBe(0);
    expect(personaOf((await h.stored('studio')).document as object).audience).toBeUndefined();
  });

  it('the model reads one sentence for the persona, below the fixed rules', () => {
    const desk = (audience: FrontDesk['audience']): FrontDesk => ({
      offers: [],
      examples: [],
      fillers: false,
      ...(audience === undefined ? {} : { audience }),
    });
    const prompt = (audience: FrontDesk['audience']) =>
      createScreeningPolicy({ ...baseConfig(), desk: desk(audience) }).rules().text;
    expect(prompt('outside')).toContain(audienceText('outside'));
    expect(prompt('outside')).not.toContain(audienceText('inside'));
    expect(prompt('inside')).toContain(audienceText('inside'));
    expect(prompt('outside').indexOf('Persona: outside')).toBeGreaterThan(prompt('outside').indexOf('<<<'));
    expect(prompt(undefined)).not.toMatch(/Persona: (outside|inside)/);
  });
});
