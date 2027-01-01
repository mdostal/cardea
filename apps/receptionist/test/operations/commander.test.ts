import { type Answers, Secret } from '@cardea/conversation';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { formatError, formatOutput } from '../../src/cli/output.js';
import { bindCliRuntime, type CliRuntime, registerOperationCommand } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import { initOperation } from '../../src/operations/ops/init.js';
import { receptionistAddOperation, receptionistListOperation } from '../../src/operations/ops/receptionist.js';
import { SETUP_OPTIONS } from '../../src/operations/ops/setup.js';
import { createOperationRegistry } from '../../src/operations/registry.js';
import type { AnyOperation, OperationServices } from '../../src/operations/types.js';
import type { Slug } from '../../src/store/slug.js';
import { unusedSettingsServices, unusedSetupServices } from '../support/settings-stubs.js';

function services(): OperationServices {
  return {
    initInstance: vi.fn(async (home, input) => ({
      ok: true as const,
      home,
      slug: input.answers.slug as Slug,
      created: ['registry', 'receptionist'] as const,
      existed: ['home'] as const,
    })),
    createReceptionist: vi.fn(async (_home, input) => ({
      ok: true as const,
      slug: input.answers.slug as Slug,
      recovered: false,
    })),
    listReceptionists: vi.fn(async () => [
      { slug: 'studio' as Slug, brand: 'Example Studio', state: 'ready' as const },
    ]),
    receptionistStatus: vi.fn(async () => [{ slug: 'studio', brand: 'Example Studio', state: 'ready' as const }]),
    doctor: vi.fn(async () => [{ level: 'ok' as const, message: 'all good' }]),
    rotateOperatorToken: vi.fn(async () => ({ tokenId: 'sha256:000000000000' })),
    listAdapters: vi.fn(async () => ({ capabilities: [], adapters: [] })),
    showAdapter: vi.fn(async () => undefined),
    checkAdapter: vi.fn(async () => ({ ok: false as const, reason: 'not used in this test' })),
    ...unusedSettingsServices,
    settingsWizard: unusedSetupServices.settingsWizard,
    callRecords: vi.fn(async () => {
      throw new Error('callRecords is not used here');
    }),
  };
}

function cli(overrides: Partial<CliRuntime> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const runtime: CliRuntime = {
    registry: operations,
    services: services(),
    env: process.env,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    setExitCode: vi.fn(),
    ...overrides,
  };
  const program = new Command('cardea').exitOverride();
  bindCliRuntime(program, runtime);
  const receptionist = program.command('receptionist');
  registerOperationCommand(program, initOperation, {
    name: 'init',
    options: [
      { flags: '--receptionist <slug>', field: 'receptionist', description: 'first receptionist' },
      { flags: '--brand <name>', field: 'brand', description: 'brand' },
      { flags: '--blurb <text>', field: 'blurb', description: 'blurb' },
    ],
  });
  registerOperationCommand(receptionist, receptionistAddOperation, {
    name: 'add',
    arguments: [{ name: 'slug', field: 'slug', description: 'the slug' }],
    options: SETUP_OPTIONS,
  });
  registerOperationCommand(receptionist, receptionistListOperation, { name: 'list' });
  const run = (...argv: string[]) => program.parseAsync(argv, { from: 'user' });
  return { program, runtime, run, out, err };
}

describe('registerOperationCommand', () => {
  it('maps arguments and flags to the input and prints the result with the next step', async () => {
    const { runtime, run, out, err } = cli();
    await run('receptionist', 'add', 'personal', '--yes', '--brand', 'Example Studio', '--blurb', 'Personal calendar.');
    expect(err).toEqual([]);
    // The flags and the argument are the answers document the operation hands to setup.
    expect(runtime.services.createReceptionist).toHaveBeenCalledWith(process.env.CARDEA_HOME, {
      answers: { slug: 'personal', brand: 'Example Studio', blurb: 'Personal calendar.' },
      by: { actor: 'operator', via: 'cli' },
    });
    expect(out.join('')).toBe('slug: personal\nrecovered: false\nNext: cardea receptionist list\n');
  });

  it('a setup command asks a person for the rest unless --yes is given, and hands over what was typed', async () => {
    // Not shaped like any provider's key, so the repository scan stays clean.
    const typed = Secret.of('placeholder-typed-value-0021');
    const collect = vi.fn(async (answers: Answers) => ({
      ok: true as const,
      answers: { brand: 'Asked Brand', ...answers, blurb: 'Asked at the terminal.', 'recording.audio_default': true },
      secrets: new Map([['numbers.alpha.ACCOUNT_KEY', typed]]),
    }));
    const asked = cli({ collect });
    await asked.run('receptionist', 'add', 'personal', '--brand', 'Example Studio');
    expect(asked.err).toEqual([]);
    // The front end got the flags as answers, and the operation got its answers and the typed values.
    // `receptionist add` names its home, whose short names the suggested one avoids (PANT-2741).
    expect(collect).toHaveBeenCalledWith(
      { slug: 'personal', brand: 'Example Studio' },
      { wizard: 'add', home: process.env.CARDEA_HOME },
      process.env.CARDEA_HOME,
    );
    expect(asked.runtime.services.createReceptionist).toHaveBeenCalledWith(process.env.CARDEA_HOME, {
      answers: {
        slug: 'personal',
        brand: 'Example Studio',
        blurb: 'Asked at the terminal.',
        'recording.audio_default': true,
      },
      by: { actor: 'operator', via: 'cli' },
      secrets: new Map([['numbers.alpha.ACCOUNT_KEY', typed]]),
    });
    expect(asked.out.join('')).not.toContain(typed.reveal());

    // `init` calls the slug `receptionist`; the front end and the service both see `slug`. The front
    // end is told the home, where it keeps setup's progress between runs (PANT-3360).
    await asked.run('init', '--receptionist', 'studio');
    expect(collect).toHaveBeenLastCalledWith({ slug: 'studio' }, undefined, process.env.CARDEA_HOME);
    expect(asked.runtime.services.initInstance).toHaveBeenCalledWith(
      process.env.CARDEA_HOME,
      expect.objectContaining({ answers: expect.objectContaining({ slug: 'studio', brand: 'Asked Brand' }) }),
    );

    // --yes asks nothing: the flags are the answers, and no value was typed.
    collect.mockClear();
    const scripted = cli({ collect });
    await scripted.run('receptionist', 'add', 'personal', '--yes', '--brand', 'B', '--blurb', 'b', '--no-record-audio');
    expect(collect).not.toHaveBeenCalled();
    expect(scripted.runtime.services.createReceptionist).toHaveBeenCalledWith(process.env.CARDEA_HOME, {
      answers: { slug: 'personal', brand: 'B', blurb: 'b', 'recording.audio_default': false },
      by: { actor: 'operator', via: 'cli' },
    });

    // Leaving the terminal creates nothing and is reported as one error line.
    const left = cli({ collect: async () => ({ ok: false, reason: 'Setup was cancelled. Nothing was created.' }) });
    await left.run('receptionist', 'add', 'personal');
    expect(left.err.join('')).toBe('error: Setup was cancelled. Nothing was created.\n');
    expect(left.runtime.services.createReceptionist).not.toHaveBeenCalled();
  });

  it('uses the operation description and prints JSON with --json', async () => {
    const { program, run, out } = cli();
    expect(program.commands.find((c) => c.name() === 'init')?.description()).toBe(initOperation.description);
    await run('receptionist', 'list', '--json');
    expect(JSON.parse(out.join(''))).toEqual({
      receptionists: [
        {
          slug: 'studio',
          brand: 'Example Studio',
          name: 'studio',
          named: false,
          state: 'ready',
          job: null,
          audience: null,
          assistant: null,
          line_ids: [],
        },
      ],
    });
  });

  it('resolves the home from --home before CARDEA_HOME', async () => {
    const { runtime, run } = cli();
    const other = `${process.env.CARDEA_HOME}-other`;
    await run('init', '--home', other, '--receptionist', 'studio', '--brand', 'Example Studio', '--blurb', 'b');
    expect(runtime.services.initInstance).toHaveBeenCalledWith(other, expect.anything());
  });

  it('names the flag or argument to fix and sets exit code 1', async () => {
    const { runtime, run, err } = cli();
    await run('receptionist', 'add', 'Bad Slug', '--brand', '', '--blurb', 'x');
    expect(runtime.setExitCode).toHaveBeenCalledWith(1);
    const text = err.join('');
    expect(text).toMatch(/^error: <slug>: slug "Bad Slug" contains a character other than/m);
    expect(text).toMatch(/^error: --brand: brand is empty/m);
    expect(runtime.services.createReceptionist).not.toHaveBeenCalled();
  });

  it('prints a service failure as one error line', async () => {
    const s = services();
    s.createReceptionist = async () => ({ ok: false, reason: 'receptionist "studio" exists; choose another slug' });
    const { runtime, run, err, out } = cli({ services: s });
    await run('receptionist', 'add', 'studio', '--brand', 'B', '--blurb', 'b');
    expect(err.join('')).toBe('error: receptionist "studio" exists; choose another slug\n');
    expect(out).toEqual([]);
    expect(runtime.setExitCode).toHaveBeenCalledWith(1);
  });

  it('asks for confirmation: --yes where scriptable, a person otherwise', async () => {
    const handler = vi.fn(async () => ({ done: true }));
    const confirmed = (scriptable: boolean): AnyOperation => ({
      name: 'example.reset',
      description: 'Reset the example.',
      input: z.strictObject({}),
      output: z.strictObject({ done: z.boolean() }),
      surfaces: { cli: true, api: true, mcp: true },
      scopes: ['admin'],
      mutates: true,
      confirm: { required: () => true, describe: () => 'This resets the example.', scriptable },
      handler,
    });
    const setup = (op: AnyOperation, confirm?: CliRuntime['confirm']) => {
      const c = cli({ registry: createOperationRegistry([op]), ...(confirm ? { confirm } : {}) });
      registerOperationCommand(c.program, op, { name: 'reset' });
      return c;
    };

    const scripted = setup(confirmed(true));
    await scripted.run('reset');
    expect(scripted.err.join('')).toBe('error: This resets the example. Re-run with --yes to confirm.\n');
    await scripted.run('reset', '--yes');
    expect(handler).toHaveBeenCalledTimes(1);

    const human = setup(confirmed(false));
    await human.run('reset', '--yes');
    expect(human.err.join('')).toMatch(/A person must confirm this in an interactive terminal; --yes does not apply/);
    expect(handler).toHaveBeenCalledTimes(1);

    const asked = vi.fn(async () => false);
    const declined = setup(confirmed(false), asked);
    await declined.run('reset');
    expect(asked).toHaveBeenCalledWith('This resets the example.');
    expect(declined.err.join('')).toBe('error: Cancelled; nothing changed.\n');

    const accepted = setup(confirmed(false), async () => true);
    await accepted.run('reset');
    expect(accepted.out.join('')).toBe('done: true\n');
    expect(handler).toHaveBeenCalledTimes(2);

    // A person at the terminal is asked for a scriptable change too (PANT-3749).
    const ask = vi.fn(async () => 'yes');
    const reset = confirmed(true);
    const there = cli({ registry: createOperationRegistry([reset]), isTerminal: true, ask });
    registerOperationCommand(there.program, reset, { name: 'reset' });
    await there.run('reset');
    expect(there.err).toEqual([]);
    expect(ask).toHaveBeenCalledWith('This resets the example. Type yes to confirm.');
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('refuses an operation that is not in the bound registry', async () => {
    const { program, run, err } = cli({ registry: createOperationRegistry([]) });
    expect(program.commands.length).toBeGreaterThan(0);
    await run('receptionist', 'list');
    expect(err.join('')).toBe('error: The operation receptionist.list is not in the registry.\n');
  });
});

describe('cli/output', () => {
  it('prints scalars, lists, tables and the next step', () => {
    expect(
      formatOutput(
        { home: '/h', created: ['registry', 'receptionist'], existed: [], next: 'cardea receptionist list' },
        { json: false },
      ),
    ).toBe('home: /h\ncreated: registry, receptionist\nexisted: none\nNext: cardea receptionist list\n');
    expect(
      formatOutput(
        {
          receptionists: [
            { slug: 'studio', brand: 'Example Studio', state: 'ready' },
            { slug: 'personal', brand: 'B', state: 'blocked' },
          ],
        },
        { json: false },
      ),
    ).toBe('slug      brand           state\nstudio    Example Studio  ready\npersonal  B               blocked\n');
  });

  it('escapes control characters so a value cannot drive the terminal', () => {
    const text = formatOutput({ brand: 'A\u001b[2Jfake\nNext: rm' }, { json: false });
    expect(text).toBe('brand: A\\u{001b}[2Jfake\\u{000a}Next: rm\n');
    expect(formatError('bad\u0007')).toBe('error: bad\\u{0007}\n');
  });
});
