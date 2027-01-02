// PANT-5009: the optional Portunus secret backend, against an in-memory fake of the `portunus` command.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeSecretKey, parseSecretKey } from '@cardea/conversation';
import { beforeEach, describe, expect, it } from 'vitest';
import { openSecretBackend, secretBackendId } from '../../src/adapters/secret-backend.js';
import { localSecretsPath } from '../../src/adapters/secrets-local.js';
import {
  forgetPortunusValues,
  PORTUNUS_TEMP_DIR,
  type PortunusProcess,
  type PortunusSpawner,
  portunusConfigPath,
  portunusReference,
} from '../../src/adapters/secrets-portunus.js';

// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-portunus-value-5009';
const CHANGED = 'placeholder-portunus-value-changed';
const key = parseSecretKey('front-desk/llm.openai/API_KEY');
const NAME = encodeSecretKey(key);
const REF = portunusReference('example', key);

interface FakeRef {
  project: string;
  state: string;
  value: string;
  tags: string;
}

interface Call {
  args: string[];
  env: Readonly<Record<string, string>>;
  input: string;
}

/** An in-memory `portunus`: the registry, the vault, and the way it writes a value to a temp file. */
class FakePortunus {
  readonly refs = new Map<string, FakeRef>();
  readonly calls: Call[] = [];
  mode: 'up' | 'missing' | 'hang' | 'fail' = 'up';
  /** When set, `resolve` prints this path instead of the temp file it wrote. */
  printPath: string | undefined;

  put(name: string, value: string, project = 'example', state = 'enabled'): void {
    this.refs.set(name, { project, state, value, tags: 'source=vault:main' });
  }

  readonly spawn: PortunusSpawner = (_command, args, env) => {
    const listeners: {
      data: ((chunk: string) => void)[];
      close: ((code: number) => void)[];
      error: ((e: Error) => void)[];
    } = { data: [], close: [], error: [] };
    const proc: PortunusProcess = {
      stdin: {
        end: (chunk = '') => {
          this.calls.push({ args: [...args], env, input: chunk });
          setImmediate(() => {
            if (this.mode === 'missing') {
              for (const l of listeners.error) l(new Error('spawn portunus ENOENT'));
              return;
            }
            if (this.mode === 'hang') return;
            const { code, out } = this.mode === 'fail' ? { code: 1, out: '' } : this.handle([...args], env, chunk);
            if (out !== '') for (const l of listeners.data) l(out);
            for (const l of listeners.close) l(code);
          });
        },
      },
      stdout: { on: (_event, listener) => listeners.data.push((chunk) => listener(chunk)) },
      on: ((event: 'close' | 'error', listener: never) => {
        (listeners[event] as unknown[]).push(listener);
      }) as PortunusProcess['on'],
      kill: () => {},
    };
    return proc;
  };

  private handle(args: string[], env: Readonly<Record<string, string>>, input: string): { code: number; out: string } {
    expect(args.slice(0, 2)).toEqual(['--home', env.PORTUNUS_HOME]);
    const [cmd, ...rest] = args.slice(2);
    if (cmd === 'reg' && rest[0] === 'json') {
      const out: Record<string, unknown> = {};
      for (const [name, ref] of this.refs) out[name] = { name, project: ref.project, state: ref.state };
      return { code: 0, out: JSON.stringify(out) };
    }
    if (cmd === 'reg' && rest[0] === 'rm') {
      this.refs.delete(rest[1] as string);
      return { code: 0, out: '' };
    }
    if (cmd === 'resolve') {
      const name = /^\{\{secret:([^}]+)\}\}$/.exec(input)?.[1] as string;
      const ref = this.refs.get(name);
      if (ref === undefined || ref.state !== 'enabled') return { code: 1, out: '' };
      const path = join(env.TMPDIR as string, `portunus-${Math.random().toString(36).slice(2)}`);
      writeFileSync(path, ref.value, { mode: 0o600 });
      return { code: 0, out: `${this.printPath ?? path}\n` };
    }
    if (cmd === 'drop') {
      const [name, , , , project, , tags] = rest;
      this.refs.set(name as string, {
        project: project as string,
        state: 'dropped',
        value: input,
        tags: tags as string,
      });
      return { code: 0, out: '' };
    }
    if (cmd === 'state') {
      const ref = this.refs.get(rest[0] as string);
      if (ref === undefined) return { code: 1, out: '' };
      ref.state = rest[1] as string;
      return { code: 0, out: '' };
    }
    return { code: 2, out: '' };
  }
}

function freshHome(): { home: string; vault: string } {
  const root = mkdtempSync(join(tmpdir(), 'cardea-portunus-'));
  const home = join(root, 'home');
  const vault = join(root, 'vault');
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(vault, { mode: 0o700 });
  return { home, vault };
}

function writeConfig(home: string, config: Record<string, unknown>, mode = 0o600): void {
  const path = portunusConfigPath(home);
  writeFileSync(path, JSON.stringify(config), { mode });
  chmodSync(path, mode);
}

function setup(extra: Record<string, unknown> = {}) {
  const { home, vault } = freshHome();
  writeConfig(home, { version: 1, install: 'example', home: vault, ...extra });
  const fake = new FakePortunus();
  const warnings: string[] = [];
  let clock = 1_000_000;
  const open = (env: Record<string, string> = {}) =>
    openSecretBackend({
      home,
      env,
      portunus: {
        spawn: fake.spawn,
        now: () => clock,
        warn: (line) => warnings.push(line),
        timeoutMs: 50,
        childBase: { PATH: '/usr/bin:/bin', HOME: home },
      },
    });
  return { home, vault, fake, warnings, open, advance: (ms: number) => (clock += ms) };
}

async function failure(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a failure');
}

beforeEach(() => forgetPortunusValues());

describe('choosing the backend (PANT-5009)', () => {
  it('uses secrets.local when the home has no Portunus config', async () => {
    const { home } = freshHome();
    writeFileSync(localSecretsPath(home), `${NAME}=from-env-file\n`, { mode: 0o600 });
    expect(secretBackendId({ home })).toBe('secrets.local');
    expect(await openSecretBackend({ home, env: {} }).read(key)).toBe('from-env-file');
  });

  it('uses secrets.portunus when the home holds a valid config', () => {
    const { home } = setup();
    expect(secretBackendId({ home })).toBe('secrets.portunus');
  });

  it.each([
    ['not JSON', (home: string) => writeFileSync(portunusConfigPath(home), '{', { mode: 0o600 }), /not valid JSON/],
    [
      'an unknown field',
      (home: string) => writeConfig(home, { version: 1, install: 'a', home: '/v', extra: 1 }),
      /not a valid/,
    ],
    ['a relative home', (home: string) => writeConfig(home, { version: 1, install: 'a', home: 'v' }), /absolute/],
    [
      'an install that is not a slug',
      (home: string) => writeConfig(home, { version: 1, install: 'A_B', home: '/v' }),
      /slug/,
    ],
    ['a loose mode', (home: string) => writeConfig(home, { version: 1, install: 'a', home: '/v' }, 0o644), /chmod 600/],
    [
      'a symlink',
      (home: string) => {
        const real = join(home, 'real.json');
        writeFileSync(real, JSON.stringify({ version: 1, install: 'a', home: '/v' }), { mode: 0o600 });
        symlinkSync(real, portunusConfigPath(home));
      },
      /symlink/,
    ],
  ])('refuses a config with %s instead of falling back silently', (_what, plant, message) => {
    const { home } = freshHome();
    plant(home);
    expect(() => openSecretBackend({ home, env: {} })).toThrow(message);
  });
});

describe('secrets.portunus (PANT-5009)', () => {
  it('reads a value from the temp file Portunus names, then deletes the file', async () => {
    const { home, vault, fake, open } = setup();
    fake.put(REF, VALUE);
    expect(await open().read(key)).toBe(VALUE);

    const resolve = fake.calls.find((c) => c.args[2] === 'resolve') as Call;
    expect(resolve.input).toBe(`{{secret:${REF}}}`);
    expect(resolve.env).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: home,
      PORTUNUS_HOME: vault,
      TMPDIR: join(home, PORTUNUS_TEMP_DIR),
      DOSTAL_AGENT: 'cardea-example',
      PORTUNUS_NO_UPDATE_CHECK: '1',
      PORTUNUS_NO_DESKTOP_NOTIFY: '1',
    });
    expect(readdirSync(join(home, PORTUNUS_TEMP_DIR))).toEqual([]);
  });

  it('lets the environment and *_FILE override Portunus, as secrets.local does', async () => {
    const { home, fake, open } = setup();
    fake.put(REF, VALUE);
    const file = join(home, 'key.txt');
    writeFileSync(file, 'from-file\n', { mode: 0o600 });
    expect(await open({ [NAME]: 'from-env' }).read(key)).toBe('from-env');
    expect(await open({ [`${NAME}_FILE`]: file }).read(key)).toBe('from-file');
    expect(fake.calls).toEqual([]);
  });

  it('treats a missing or not-enabled reference as not set', async () => {
    const { fake, open, advance } = setup();
    expect(await open().read(key)).toBeUndefined();
    advance(301_000);
    fake.put(REF, VALUE, 'example', 'dropped');
    expect(await open().read(key)).toBeUndefined();
    expect(fake.calls.some((c) => c.args[2] === 'resolve')).toBe(false);
  });

  it("refuses another install's key, for read, save and delete, without resolving it", async () => {
    const { fake, open } = setup();
    fake.put(REF, VALUE, 'other-install');
    const backend = open();
    for (const work of [backend.read(key), backend.write(key, CHANGED), backend.remove(key)]) {
      expect(await failure(work)).toMatch(/belongs to another install/);
    }
    expect(fake.calls.map((c) => c.args[2])).not.toContain('resolve');
    expect(fake.calls.map((c) => c.args[2])).not.toContain('drop');
    expect(fake.refs.get(REF)?.value).toBe(VALUE);
  });

  it('picks up a changed key after refreshSeconds, without a restart', async () => {
    const { fake, open, advance } = setup({ refreshSeconds: 60 });
    fake.put(REF, VALUE);
    const backend = open();
    expect(await backend.read(key)).toBe(VALUE);
    fake.put(REF, CHANGED);
    advance(30_000);
    expect(await backend.read(key)).toBe(VALUE);
    advance(31_000);
    expect(await backend.read(key)).toBe(CHANGED);
    // A backend opened elsewhere in the process sees the same value.
    expect(await open().read(key)).toBe(CHANGED);
  });

  it('asks Portunus once when several reads of one key run together', async () => {
    const { fake, open } = setup();
    fake.put(REF, VALUE);
    const values = await Promise.all([open().read(key), open().read(key), open().read(key)]);
    expect(values).toEqual([VALUE, VALUE, VALUE]);
    expect(fake.calls.filter((c) => c.args[2] === 'resolve')).toHaveLength(1);
  });

  it('keeps the last value when Portunus stops answering, and says so by name only', async () => {
    const { fake, warnings, open, advance } = setup();
    fake.put(REF, VALUE);
    const backend = open();
    expect(await backend.read(key)).toBe(VALUE);
    advance(301_000);
    fake.mode = 'missing';
    expect(await backend.read(key)).toBe(VALUE);
    fake.mode = 'hang';
    expect(await backend.read(key)).toBe(VALUE);
    expect(warnings).toEqual([
      `secrets.portunus: Portunus did not answer (unavailable); using the value read earlier for ${NAME}`,
      `secrets.portunus: Portunus did not answer (timeout); using the value read earlier for ${NAME}`,
    ]);
  });

  it('fails plainly when Portunus is down and nothing was read, unless the local file is the fallback', async () => {
    const down = setup();
    down.fake.mode = 'fail';
    expect(await failure(down.open().read(key))).toBe(
      `secrets.portunus: cannot read ${NAME}: Portunus did not answer (failed).`,
    );

    forgetPortunusValues();
    const withFallback = setup({ fallback: 'local' });
    withFallback.fake.mode = 'missing';
    writeFileSync(localSecretsPath(withFallback.home), `${NAME}=from-env-file\n`, { mode: 0o600 });
    expect(await withFallback.open().read(key)).toBe('from-env-file');
    expect(withFallback.warnings).toEqual([
      `secrets.portunus: Portunus did not answer (unavailable); reading ${NAME} from the local secrets file`,
    ]);
  });

  it('never runs Portunus against a missing home, so it cannot make a new vault there', async () => {
    const { vault, fake, open } = setup();
    const backend = open();
    rmSync(vault, { recursive: true });
    expect(await failure(backend.read(key))).toMatch(/\(no-home\)/);
    expect(fake.calls).toEqual([]);
    expect(existsSync(vault)).toBe(false);
  });

  it('refuses a temp path outside its own directory and leaves that file alone', async () => {
    const { home, fake, open } = setup();
    fake.put(REF, VALUE);
    const elsewhere = join(home, 'elsewhere.txt');
    writeFileSync(elsewhere, 'not-ours', { mode: 0o600 });
    fake.printPath = elsewhere;
    expect(await failure(open().read(key))).toMatch(/\(unexpected-output\)/);
    expect(existsSync(elsewhere)).toBe(true);
  });

  it('saves a key born here through standard input, tagged source=here, and enables it', async () => {
    const { fake, open } = setup();
    const backend = open();
    await backend.write(key, VALUE);
    expect(fake.refs.get(REF)).toEqual({
      project: 'example',
      state: 'enabled',
      value: VALUE,
      tags: 'source=here,cardea_key=front-desk/llm.openai/API_KEY',
    });
    const drop = fake.calls.find((c) => c.args[2] === 'drop') as Call;
    expect(drop.input).toBe(VALUE);
    expect(await backend.read(key)).toBe(VALUE);

    await backend.remove(key);
    expect(fake.refs.has(REF)).toBe(false);
    expect(await backend.read(key)).toBeUndefined();
    // Removing a key that is not there asks nothing more of Portunus than the registry.
    await backend.remove(key);
  });

  it('puts no value in an argument, a warning or an error', async () => {
    const { fake, warnings, open, advance } = setup({ fallback: 'none' });
    const messages: string[] = [];
    const backend = open();
    await backend.write(key, VALUE);
    fake.put(REF, VALUE, 'other-install');
    advance(301_000);
    messages.push(await failure(backend.read(key)));
    messages.push(await failure(backend.write(key, VALUE)));
    fake.put(REF, VALUE);
    expect(await backend.read(key)).toBe(VALUE);
    advance(301_000);
    fake.mode = 'fail';
    expect(await backend.read(key)).toBe(VALUE);
    messages.push(await failure(backend.write(key, VALUE)));
    messages.push(await failure(backend.remove(key)));

    const seen = [...messages, ...warnings, ...fake.calls.flatMap((c) => [...c.args, ...Object.values(c.env)])];
    expect(seen.length).toBeGreaterThan(10);
    for (const text of seen) expect(text).not.toContain(VALUE);
  });
});
