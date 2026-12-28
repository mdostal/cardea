// `cardea token show` and `cardea token rotate` (f3-token-cmds) on the real program, the real
// operations and the real composition root. Every home is fresh, under TMPDIR; every token is one
// `cardea init` generated for the test.

import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { Secret } from '@cardea/conversation';
import { secretsPath, writeHeaderFile } from '../../src/home/token.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { testHomeRoot } from '../support/test-home.js';
import { withoutGetuid } from '../support/without-getuid.js';
import { cardea, cardeaWith, startedServices } from './helpers.js';

const ROTATE = 'rotate the operator token';
const SHOW = 'show the operator token';

function scratch(): string {
  return testHomeRoot();
}

async function initialised(): Promise<HomePath> {
  const home = join(scratch(), 'instance') as HomePath;
  const studio = ['--receptionist', 'studio', '--brand', 'Example Studio', '--blurb', 'Design consulting.'];
  // `init` is the setup wizard: a scripted run gives the recording choice outright.
  expect((await cardea({ CARDEA_HOME: home }, 'init', '--yes', ...studio, '--no-record-audio')).exitCode).toBe(0);
  return home;
}

function tokenOf(home: HomePath): string {
  const token = /^CARDEA_OPERATOR_TOKEN=(.+)$/m.exec(readFileSync(secretsPath(home), 'utf8'))?.[1];
  if (token === undefined) throw new Error('no operator token in secrets.env');
  return token;
}

describe('cardea token rotate', () => {
  it('rotate invalidates the old token', async () => {
    const home = await initialised();
    const before = readFileSync(secretsPath(home), 'utf8');
    const old = tokenOf(home);

    const run = await cardea({ CARDEA_HOME: home }, 'token', 'rotate', '--confirm', ROTATE, '--json');
    expect(run).toMatchObject({ exitCode: 0, err: '' });
    const output = JSON.parse(run.out) as { rotated: boolean; tokenId: string };
    expect(output).toEqual({ rotated: true, tokenId: expect.stringMatching(/^sha256:[0-9a-f]{12}$/) });

    const fresh = tokenOf(home);
    expect(fresh).not.toBe(old);
    expect(fresh).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes, base64url
    expect(run.out).not.toContain(fresh);
    expect(run.out).not.toContain(old);
    // Only the token line changed; the file stays private and no temp file is left behind.
    const after = readFileSync(secretsPath(home), 'utf8');
    expect(after.split('\n').filter((l) => !l.startsWith('CARDEA_OPERATOR_TOKEN='))).toEqual(
      before.split('\n').filter((l) => !l.startsWith('CARDEA_OPERATOR_TOKEN=')),
    );
    expect(after.match(/^CARDEA_OPERATOR_TOKEN=/gm)).toHaveLength(1);
    expect(statSync(secretsPath(home)).mode & 0o777).toBe(0o600);
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    const registry = await openSystemStore(home);
    try {
      const kinds = (await registry.listSystemAudit()).map((row) => row.kind);
      expect(kinds.filter((kind) => kind === 'token_rotated')).toHaveLength(1);
    } finally {
      await registry.close();
    }
  });

  it('asks for typed confirmation', async () => {
    const home = await initialised();
    const old = tokenOf(home);

    // Off a terminal and without --confirm: refused, naming the flag.
    const piped = await cardea({ CARDEA_HOME: home }, 'token', 'rotate');
    expect(piped.exitCode).toBe(1);
    expect(piped.err).toContain(`--confirm "${ROTATE}"`);
    expect(tokenOf(home)).toBe(old);

    // A wrong sentence, typed or given: refused, the token unchanged.
    const ask = vi.fn(async () => 'yes');
    const wrong = await cardeaWith({ isTerminal: true, ask }, { CARDEA_HOME: home }, 'token', 'rotate');
    expect(ask).toHaveBeenCalledWith(expect.stringContaining(ROTATE));
    expect(wrong.exitCode).toBe(1);
    expect(tokenOf(home)).toBe(old);
    expect((await cardea({ CARDEA_HOME: home }, 'token', 'rotate', '--confirm', 'yes')).exitCode).toBe(1);
    expect(tokenOf(home)).toBe(old);

    // The sentence typed at the terminal rotates.
    const typed = await cardeaWith(
      { isTerminal: true, ask: async () => ROTATE },
      { CARDEA_HOME: home },
      'token',
      'rotate',
    );
    expect(typed).toMatchObject({ exitCode: 0, err: '' });
    expect(tokenOf(home)).not.toBe(old);

    // `token show` asks too, and prints nothing on a wrong answer.
    const current = tokenOf(home);
    const refused = await cardeaWith(
      { isTerminal: true, ask: async () => 'y' },
      { CARDEA_HOME: home },
      'token',
      'show',
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.out).not.toContain(current);
    expect(refused.err).not.toContain(current);
    const showAsk = vi.fn(async () => SHOW);
    const shown = await cardeaWith({ isTerminal: true, ask: showAsk }, { CARDEA_HOME: home }, 'token', 'show');
    expect(showAsk).toHaveBeenCalledWith(expect.stringContaining(SHOW));
    expect(shown).toMatchObject({ exitCode: 0, out: `${current}\n`, err: '' });
  });

  it('rotate while running: old token refused, new accepted', async () => {
    const home = await initialised();
    expect((await cardea({ CARDEA_HOME: home }, 'start')).exitCode).toBe(0);
    const [service] = startedServices();
    const status = async (token: string) =>
      (await fetch(`${service?.operatorUrl}/api/v1/status`, { headers: { authorization: `Bearer ${token}` } })).status;

    const old = tokenOf(home);
    expect(await status(old)).toBe(200);
    expect((await cardea({ CARDEA_HOME: home }, 'token', 'rotate', '--confirm', ROTATE)).exitCode).toBe(0);
    expect(await status(old)).toBe(401);
    expect(await status(tokenOf(home))).toBe(200);
  });

  it('rotate is an admin operation that never returns the token', () => {
    const op = operations.get('token.rotate');
    expect(op?.scopes).toEqual(['admin']);
    expect(Object.keys(op?.output.shape ?? {}).sort()).toEqual(['rotated', 'tokenId']);
  });
});

describe('cardea token show', () => {
  it('refuses stdout when not a terminal', async () => {
    const home = await initialised();
    const run = await cardea({ CARDEA_HOME: home }, 'token', 'show');
    expect(run.exitCode).toBe(1);
    expect(run.out).toBe('');
    expect(run.err).toContain('--header-file');
    expect(run.err).not.toContain(tokenOf(home));
    // A terminal without a way to ask is refused the same way.
    expect((await cardeaWith({ isTerminal: true }, { CARDEA_HOME: home }, 'token', 'show')).exitCode).toBe(1);
  });

  it('header file is 0600', async () => {
    const home = await initialised();
    const file = join(scratch(), 'cardea.header');
    const run = await cardea({ CARDEA_HOME: home }, 'token', 'show', '--header-file', file);
    expect(run).toMatchObject({ exitCode: 0, err: '' });
    expect(run.out).toContain(`curl -H @${file}`);
    expect(run.out).not.toContain(tokenOf(home));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8')).toBe(`Authorization: Bearer ${tokenOf(home)}\n`);

    // Its own header file may be rewritten, e.g. after a rotation.
    expect((await cardea({ CARDEA_HOME: home }, 'token', 'rotate', '--confirm', ROTATE)).exitCode).toBe(0);
    expect((await cardea({ CARDEA_HOME: home }, 'token', 'show', '--header-file', file)).exitCode).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe(`Authorization: Bearer ${tokenOf(home)}\n`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('header file refuses symlink, git tree and foreign file', async () => {
    const home = await initialised();
    const token = tokenOf(home);
    const refused = async (file: string, reason: RegExp) => {
      const run = await cardea({ CARDEA_HOME: home }, 'token', 'show', '--header-file', file);
      expect(run.exitCode).toBe(1);
      expect(run.err).toMatch(reason);
      expect(`${run.out}${run.err}`).not.toContain(token);
    };

    const target = join(scratch(), 'target');
    writeFileSync(target, '');
    const link = join(scratch(), 'link.header');
    symlinkSync(target, link);
    await refused(link, /symlink/);
    expect(readFileSync(target, 'utf8')).toBe('');

    const repo = join(scratch(), 'repo');
    mkdirSync(join(repo, '.git'), { recursive: true });
    await refused(join(repo, 'cardea.header'), /git work tree/);
    expect(readdirSync(repo)).toEqual(['.git']);

    const foreign = join(scratch(), 'notes.txt');
    writeFileSync(foreign, 'keep me\n', { mode: 0o600 });
    await refused(foreign, /did not write/);
    expect(readFileSync(foreign, 'utf8')).toBe('keep me\n');
  });

  it('an existing header file whose owner cannot be checked is not counted as Cardea\'s own (PANT-3717)', async () => {
    const file = join(scratch(), 'own.header');
    writeHeaderFile(file, Secret.of('first-token'));
    const written = readFileSync(file, 'utf8');
    await withoutGetuid(() =>
      expect(() => writeHeaderFile(file, Secret.of('second-token'))).toThrow(/did not write/),
    );
    expect(readFileSync(file, 'utf8')).toBe(written);
    // With the owner check back, its own header file is replaced as before.
    writeHeaderFile(file, Secret.of('second-token'));
    expect(readFileSync(file, 'utf8')).toBe('Authorization: Bearer second-token\n');
  });

  it('show is excluded from the control surfaces', () => {
    expect(COMMAND_EXCLUSIONS).toContainEqual({
      command: 'token show',
      reason: 'prints the operator token; never exposed over a control surface',
    });
  });
});
