// PANT-5009: the Portunus secret backend against the real `portunus` command, in a scratch vault.
// Opt-in: set CARDEA_PORTUNUS_BIN to the path of a `portunus` binary. Nothing outside a temp directory is touched:
// the child's HOME and the Portunus home both live in it.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseSecretKey } from '@cardea/conversation';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openSecretBackend } from '../../src/adapters/secret-backend.js';
import { forgetPortunusValues, portunusConfigPath, portunusReference } from '../../src/adapters/secrets-portunus.js';

const BIN = process.env.CARDEA_PORTUNUS_BIN ?? '';
// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-portunus-real-5009';
const CHANGED = 'placeholder-portunus-real-changed';
const key = parseSecretKey('front-desk/llm.openai/API_KEY');
const otherKey = parseSecretKey('front-desk/tts.openai/API_KEY');
const REF = portunusReference('example', key);
const OTHER = portunusReference('example', otherKey);

let root = '';
let home = '';
let vault = '';
let clock = 1_000_000;
const warnings: string[] = [];

function childEnv(): Record<string, string> {
  return {
    PATH: `${dirname(BIN)}:/usr/bin:/bin`,
    HOME: root,
    TMPDIR: join(root, 'tmp'),
    PORTUNUS_NO_UPDATE_CHECK: '1',
    PORTUNUS_NO_DESKTOP_NOTIFY: '1',
  };
}

/** Runs the real `portunus` on the scratch vault, as the person who runs the server would. */
function portunus(args: string[], input = ''): string {
  const run = spawnSync(BIN, ['--home', vault, ...args], { input, env: childEnv(), encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`portunus ${args[0]} exited ${run.status}`);
  return run.stdout;
}

function seed(ref: string, value: string, project: string): void {
  portunus(['drop', ref, ref, '--stdin', '--project', project, '--tags', 'source=vault:main'], value);
  portunus(['state', ref, 'enabled']);
}

const open = () =>
  openSecretBackend({
    home,
    env: {},
    portunus: { now: () => clock, warn: (line) => warnings.push(line), childBase: childEnv() },
  });

/** Every file under `dir`, read as text. */
function everyFile(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
}

describe.skipIf(BIN === '')('secrets.portunus with the real portunus command (PANT-5009)', () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'cardea-portunus-real-'));
    home = join(root, 'home');
    vault = join(root, 'vault');
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(join(root, 'tmp'), { mode: 0o700 });
    portunus(['reg', 'json']); // makes the scratch vault
    chmodSync(vault, 0o700);
    seed(REF, VALUE, 'example');
    seed(OTHER, VALUE, 'another');
    const config = portunusConfigPath(home);
    writeFileSync(
      config,
      JSON.stringify({ version: 1, install: 'example', home: vault, command: [BIN], refreshSeconds: 60 }),
      { mode: 0o600 },
    );
    chmodSync(config, 0o600);
  }, 60_000);

  afterAll(() => {
    if (root !== '') rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => forgetPortunusValues());

  it('starts with its key from Portunus', async () => {
    expect(await open().read(key)).toBe(VALUE);
  }, 60_000);

  it("is refused another install's key", async () => {
    await expect(open().read(otherKey)).rejects.toThrow(/belongs to another install/);
  }, 60_000);

  it('picks up a changed key after refreshSeconds', async () => {
    const backend = open();
    expect(await backend.read(key)).toBe(VALUE);
    seed(REF, CHANGED, 'example');
    expect(await backend.read(key)).toBe(VALUE);
    clock += 61_000;
    expect(await backend.read(key)).toBe(CHANGED);
  }, 60_000);

  it('saves a key born here, tagged source=here, and deletes it', async () => {
    const born = parseSecretKey('front-desk/calendar.google/REFRESH_TOKEN');
    await open().write(born, VALUE);
    forgetPortunusValues();
    expect(await open().read(born)).toBe(VALUE);
    const registry = JSON.parse(portunus(['reg', 'json'])) as Record<string, { tags?: unknown }>;
    expect(JSON.stringify(registry[portunusReference('example', born)]?.tags)).toContain('here');
    await open().remove(born);
    forgetPortunusValues();
    expect(await open().read(born)).toBeUndefined();
  }, 60_000);

  it('leaves no value in any file: not the vault, its audit log, nor the temp directory', () => {
    for (const text of everyFile(root)) {
      expect(text).not.toContain(VALUE);
      expect(text).not.toContain(CHANGED);
    }
    expect(warnings.join('\n')).not.toContain(VALUE);
  });
});
