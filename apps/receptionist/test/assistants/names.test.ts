// PANT-3519: what the operator calls each receptionist. Four of one company, a rename, a clash and two
// organisations, over the real registry; and that the name reaches nobody but the operator. Invented names only.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { RolePairing } from '../../src/assistants/model.js';
import { type NameRow, operatorNameField, shownNames } from '../../src/assistants/names.js';
import {
  readAssistants,
  readShownNames,
  writeAssistant,
  writeJob,
  writeOperatorName,
  writePairing,
} from '../../src/assistants/store.js';
import { coreServices } from '../../src/core/init.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { bindOperations, ForbiddenOperationError } from '../../src/operations/registry.js';
import { SETUP_HELPER_SLUG } from '../../src/setup-chat/helper.js';
import { settingsHome } from '../settings/helpers.js';

const ada = { slug: 'ada', name: 'Ada', personality: {}, character: null, derived: false };
const nora = { ...ada, slug: 'nora', name: 'Nora' };

const row = (slug: string, over: Partial<NameRow> = {}): NameRow => ({ slug, operatorName: null, job: null, ...over });
const pair = (role: string, defaultAssistant: string, audience: RolePairing['audience'] = 'outside'): RolePairing => ({
  role,
  audience,
  defaultAssistant,
  allowed: [],
  derived: false,
});
const names = (rows: NameRow[], pairings: RolePairing[]) =>
  [...shownNames(rows, { assistants: [ada, nora], pairings }).values()].map((one) => one.name);

describe('the usual name', () => {
  it('says who answers and what it does, for four receptionists of one company', () => {
    const rows = [row('acme'), row('acme-screener'), row('acme-sales'), row('acme-team')];
    const pairings = [
      pair('acme', 'nora'),
      pair('acme-screener', 'ada'),
      pair('acme-sales', 'ada'),
      pair('acme-team', 'nora', 'inside'),
    ];
    expect(names(rows, pairings)).toEqual(['Nora, front desk', 'Ada, screener', 'Ada, sales', 'Nora, team assistant']);
  });

  it('uses the job setup stored, until the role moves to the other side', () => {
    expect(names([row('acme', { job: 'sales' })], [pair('acme', 'ada')])).toEqual(['Ada, sales']);
    expect(names([row('acme', { job: 'sales' })], [pair('acme', 'ada', 'inside')])).toEqual(['Ada, team assistant']);
  });

  it('is the job alone when no assistant was named, and the setup helper is itself', () => {
    expect(names([row('acme'), row(SETUP_HELPER_SLUG)], [])).toEqual(['Front desk', 'Cardea setup']);
  });
});

describe('two receptionists never show the same text', () => {
  it('adds the job on a clash, then the short name', () => {
    const own = (slug: string, job: string) => row(slug, { operatorName: 'Reception', job });
    expect(names([own('a', 'sales'), own('b', 'general-screener')], [])).toEqual([
      'Reception, sales',
      'Reception, screener',
    ]);
    expect(names([own('a', 'sales'), own('b', 'sales')], [])).toEqual(['Reception, sales (a)', 'Reception, sales (b)']);
  });

  it('counts names that only differ in case, spacing or width as the same', () => {
    const shown = names([row('a', { operatorName: 'Desk' }), row('b', { operatorName: 'ＤＥＳＫ' })], []);
    expect(shown).toEqual(['Desk, front desk (a)', 'ＤＥＳＫ, front desk (b)']);
  });

  it('holds when a typed name copies one made by the clash rule', () => {
    const shown = names(
      [
        row('a', { operatorName: 'Desk, front desk (b)' }),
        row('b', { operatorName: 'Desk' }),
        row('c', { operatorName: 'Desk' }),
      ],
      [],
    );
    expect(new Set(shown).size).toBe(3);
  });

  it('refuses characters nobody can see, and more than 60', () => {
    for (const bad of ['De\u200Bsk', 'De\u202Esk', 'De\nsk', 'x'.repeat(61)])
      expect(operatorNameField.safeParse(bad).success).toBe(false);
    expect(operatorNameField.parse('  Front, weekdays ')).toBe('Front, weekdays');
  });
});

describe('receptionist.rename', () => {
  it('renames, goes back to the usual name, and is the same on the terminal', async () => {
    const h = await settingsHome();
    await h.add('studio-sales');
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    await writePairing(h.home, pair('studio-sales', 'ada'));
    const list = async () =>
      (
        JSON.parse((await h.run(['receptionist', 'list', '--json'])).out) as {
          receptionists: { slug: string; name: string; named: boolean; brand: string }[];
        }
      ).receptionists.map(({ slug, name, named, brand }) => [slug, name, named, brand]);
    expect(await list()).toEqual([
      ['studio', 'Front desk', false, 'Example Studio'],
      ['studio-sales', 'Ada, sales', false, 'Example Studio'],
    ]);
    expect((await h.run(['receptionist', 'rename', 'studio', 'Weekday desk'])).err).toBe('');
    expect((await list())[0]).toEqual(['studio', 'Weekday desk', true, 'Example Studio']);
    expect((await h.run(['receptionist', 'rename', 'studio'])).err).toBe('');
    expect((await list())[0]).toEqual(['studio', 'Front desk', false, 'Example Studio']);
    expect((await h.run(['receptionist', 'rename', 'nobody', 'Desk'])).err).toContain(
      'There is no receptionist nobody',
    );
  });

  it('changes nothing but the label, and says the clash name it now shows', async () => {
    const h = await settingsHome();
    await h.add('annex');
    const before = await readAssistants(h.home);
    await writeJob(h.home, 'annex', 'general-screener');
    await writeOperatorName(h.home, 'annex', 'Desk');
    const ctx = createOperationContext({
      home: h.home,
      services: { ...coreServices } as never,
      via: 'mcp',
      scopes: ['read', 'write'],
    });
    const bound = bindOperations(operations, { id: 'tok_test', scopes: ['read', 'write'], receptionists: 'all' });
    expect(await bound.invoke(ctx, 'receptionist.rename', { slug: 'studio', name: 'desk' })).toEqual({
      slug: 'studio',
      name: 'desk, front desk',
      named: true,
    });
    expect(await readAssistants(h.home)).toEqual(before);
  });

  it('a token limited to another receptionist can neither rename it nor learn that it is there', async () => {
    const h = await settingsHome();
    await h.add('annex');
    const access = { id: 'tok_annex', scopes: ['read', 'write'] as const, receptionists: ['annex'] };
    const ctx = createOperationContext({
      home: h.home,
      services: { ...coreServices } as never,
      via: 'api',
      scopes: ['read', 'write'],
    });
    const bound = bindOperations(operations, { ...access, scopes: [...access.scopes] });
    await expect(bound.invoke(ctx, 'receptionist.rename', { slug: 'studio', name: 'Desk' })).rejects.toThrow(
      ForbiddenOperationError,
    );
    // Both read "Front desk", and this one is not told of a clash it may not see.
    expect(await bound.invoke(ctx, 'receptionist.list', {})).toMatchObject({
      receptionists: [{ slug: 'annex', name: 'Front desk' }],
    });
    expect((await readShownNames(h.home, ['studio', 'annex'])).get('annex')?.name).toBe('Front desk (annex)');
  });
});

describe('the name is for the operator only', () => {
  it('is read by the list and rename operations and nothing that talks to a caller or a model', () => {
    const src = fileURLToPath(new URL('../../src/', import.meta.url));
    const readers = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .filter((file) =>
        /readShownNames|\boperator_name\b|\bshownNames\b|\/names\.js'/.test(readFileSync(join(src, file), 'utf8')),
      )
      .map((file) => relative('.', file).replaceAll('\\', '/'))
      .sort();
    // wizard/steps/roles.ts reads only the short-name endings; the share index keeps the name out of shared lessons;
    // a packed install takes the names along (PANT-2886); an approval names who it is about, for the operator only.
    expect(readers).toEqual([
      'assistants/names.ts',
      'assistants/store.ts',
      'lifecycle/install-pack.ts',
      'operations/ops/plain-words.ts',
      'operations/ops/receptionist.ts',
      'share/install-index.ts',
      'wizard/steps/roles.ts',
    ]);
  });
});
