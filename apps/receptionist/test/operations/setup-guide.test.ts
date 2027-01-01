// PANT-3396: setup.overview says where an install stands, setup.prepare fills an empty home, and a command under
// `cardea setup` reaches the home it was given.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { withApprovalsStore } from '../../src/control/approvals/store.js';
import { initInstance } from '../../src/core/init.js';
import { instanceServices } from '../../src/core/main.js';
import type { HomePath } from '../../src/home/resolve.js';
import { operations } from '../../src/operations/index.js';
import { personCommand } from '../../src/operations/ops/setup-guide.js';
import type { Slug } from '../../src/store/slug.js';
import { SECRETS_FILE } from '../support/secrets-file.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (): HomePath => {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-setup-guide-')) as HomePath;
  dirs.push(dir);
  return dir;
};

const services = () => instanceServices(process.env);
const overview = async (home: HomePath, receptionists?: string[]) =>
  (await operations.invoke(
    {
      home,
      services: services(),
      actor: 'operator',
      via: receptionists === undefined ? 'cli' : 'api',
      ...(receptionists && { receptionists }),
    },
    'setup.overview',
    {},
  )) as any;

async function twoReceptionists(): Promise<HomePath> {
  const home = scratch();
  for (const slug of ['studio', 'clinic']) {
    const made =
      slug === 'studio'
        ? await initInstance(home, { slug: slug as Slug, brand: 'Example Studio', blurb: 'Design consulting.' })
        : await services().createReceptionist(home, {
            answers: { slug, brand: 'Example Clinic', blurb: 'A clinic.', 'recording.audio_default': false },
            by: { actor: 'operator', via: 'cli' },
          } as never);
    expect(made.ok, JSON.stringify(made)).toBe(true);
  }
  return home;
}

it('reads an empty home without creating anything', async () => {
  const home = scratch();
  expect(await overview(home)).toMatchObject({
    prepared: false,
    receptionists: [],
    waiting_for_person: [],
    next: { step: 'prepare', tool: 'setup.prepare' },
  });
  expect(readdirSync(home)).toEqual([]);
});

it('names what waits for a person with the command for this home, and hides other receptionists from a bound token', async () => {
  const home = await twoReceptionists();
  const request = (receptionistSlug: string | null, summary: string) =>
    withApprovalsStore(home, (store) =>
      store.request({
        operation: 'settings.set',
        receptionistSlug,
        input: { slug: receptionistSlug, key: 'level', value: 'responding' },
        summary,
        surface: 'mcp',
      } as never),
    );
  await request('studio', 'Let studio answer.');
  await request('clinic', 'Let clinic answer.');
  await request(null, 'Change the install.');

  const all = await overview(home);
  expect(all.receptionists.map((one: any) => one.slug).sort()).toEqual(['clinic', 'studio']);
  const approvals = all.waiting_for_person.filter((one: any) => one.kind === 'approval');
  expect(approvals.map((one: any) => one.what).sort()).toEqual([
    'Change the install.',
    'Let clinic answer.',
    'Let studio answer.',
  ]);
  for (const one of approvals) {
    expect(one.command).toContain(`CARDEA_HOME=${home}`);
    expect(one.command).toMatch(new RegExp(`approve ${one.approval_id}$`));
  }
  // Neither has a model yet: only a person picks one, and there is no test talk before that.
  expect(all.receptionists.map((one: any) => one.test_talk_ready)).toEqual([false, false]);
  expect(all.next).toMatchObject({ step: 'wait_for_person', tool: null });

  const bound = await overview(home, ['studio']);
  expect(JSON.stringify(bound)).not.toMatch(/clinic/i);
});

it('leaves CARDEA_HOME out of a command for the usual home', () => {
  const data = scratch();
  const usual = join(data, 'cardea') as HomePath;
  expect(personCommand(usual, 'approve a1', { XDG_DATA_HOME: data })).not.toContain('CARDEA_HOME');
  expect(personCommand(join(data, 'other home') as HomePath, 'approve a1', { XDG_DATA_HOME: data })).toMatch(
    /^CARDEA_HOME='[^']*\/other home' .* approve a1$/,
  );
});

it('a command under `cardea setup` acts on the home given with --home, wherever the flag stands', async () => {
  const usual = scratch();
  for (const place of ['before', 'after']) {
    const home = scratch();
    const flag = ['--home', home];
    const codes: number[] = [];
    const program = createProgram({
      registry: operations,
      services: services(),
      env: { CARDEA_HOME: usual },
      stdout: () => {},
      stderr: () => {},
      setExitCode: (code) => codes.push(code),
    });
    await program.parseAsync(
      ['setup', ...(place === 'before' ? flag : []), 'prepare', ...(place === 'after' ? flag : [])],
      {
        from: 'user',
      },
    );
    expect(codes.filter((code) => code !== 0)).toEqual([]);
    expect(readdirSync(home), place).toContain(SECRETS_FILE);
  }
  expect(readdirSync(usual)).toEqual([]);
});

it('leaves a hosted key for later when a receptionist is asked for over MCP, also once a person approved it', async () => {
  const home = scratch();
  const context = { home, services: services(), actor: 'operator' as const };
  await operations.invoke({ ...context, via: 'mcp' }, 'setup.prepare', {});
  const add = (slug: string, from: object) =>
    operations.invoke({ ...context, ...from } as never, 'receptionist.add', {
      slug,
      brand: 'Example Studio',
      blurb: 'Design consulting.',
      'recording.audio_default': false,
      'adapters.llm': 'llm.openai',
    });
  await add('asked', { via: 'mcp' });
  await add('approved', { via: 'cli', requestedVia: 'mcp' });
  // At the terminal a missing key is still a mistake to correct.
  await expect(add('typed', { via: 'cli' })).rejects.toThrow(/API_KEY/);
  const { receptionists, waiting_for_person: waiting } = await overview(home);
  expect(receptionists.map((one: any) => one.slug).sort()).toEqual(['approved', 'asked']);
  expect(waiting.map((one: any) => [one.kind, one.receptionist]).sort()).toEqual([
    ['protected_value', 'approved'],
    ['protected_value', 'asked'],
  ]);
});
