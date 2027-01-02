// `cardea doctor` (B3.10, B3.19): one test per broken thing it must report, each on its own broken
// home under the per-test scratch directory, never the default data directory. A loose mode is a
// `fail`, never a `warn`; every `fail` and `warn` carries a fix; no finding holds the token.

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { join } from 'node:path';
import type { AdapterDescriptor, DoctorFinding } from '@cardea/conversation';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AdapterDoctorTarget,
  adapterFindings,
  type DoctorProbes,
  publicBaseUrlProblem,
  runDoctor,
} from '../../src/core/doctor.js';
import type { HomePath } from '../../src/home/resolve.js';
import { cardea } from '../cli/helpers.js';
import { memoryBackend } from '../support/adapter-home.js';
import { fakeAccess, USER_SID } from '../support/fake-access.js';
import { freePort } from '../support/free-port.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import { NUMBERS_ALPHA } from '../wizard/setup-support.js';

let savedUmask: number;
const servers: Server[] = [];

beforeEach(() => {
  // The loose default of a shell, so a file written by a test gets 0644 unless it says otherwise.
  savedUmask = process.umask(0o022);
});

afterEach(async () => {
  process.umask(savedUmask);
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** Holds a loopback port for the rest of the test and returns it. */
async function holdPort(): Promise<number> {
  const server = createServer();
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

/** A home that does not exist yet, inside the per-test scratch directory. */
function scratchHome(name = 'instance'): HomePath {
  return join(testHomeRoot(), name) as HomePath;
}

/** A healthy instance with the receptionist `studio`. */
async function initialisedHome(name = 'instance'): Promise<HomePath> {
  const home = scratchHome(name);
  const run = await cardea(
    { CARDEA_HOME: home },
    'init',
    '--yes',
    '--receptionist',
    'studio',
    '--brand',
    'Example Studio',
    '--blurb',
    'Design consulting.',
    // `init` is the setup wizard: a scripted run gives the recording choice outright.
    '--no-record-audio',
  );
  expect(run.exitCode, run.err).toBe(0);
  return home;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

const HEALTHY: DoctorProbes = {
  nodeVersion: '24.18.1',
  sqlite: async () => ({ hasFts5: true, foreignKeys: true }),
  hooksInstalled: () => undefined,
  memory: () => ({ totalBytes: 16 * GB, availableBytes: 12 * GB }),
};

async function doctor(
  home: HomePath,
  env: NodeJS.ProcessEnv = {},
  probes: DoctorProbes = {},
): Promise<DoctorFinding[]> {
  // A freed port can be handed out again at once, so the operator port must not be the public one.
  let port = env.CARDEA_PORT;
  while (port === undefined || (env.CARDEA_PORT === undefined && port === env.CARDEA_PUBLIC_PORT)) {
    port = String(await freePort());
  }
  return runDoctor({ home, env: { CARDEA_PORT: port, ...env }, probes: { ...HEALTHY, ...probes } });
}

const at = (findings: DoctorFinding[], level: DoctorFinding['level']) => findings.filter((f) => f.level === level);

/** The one finding at `level` whose message matches `pattern`; it must carry a fix when it is a problem. */
function finding(findings: DoctorFinding[], level: DoctorFinding['level'], pattern: RegExp): DoctorFinding {
  const matches = at(findings, level).filter((f) => pattern.test(f.message));
  expect(matches, JSON.stringify(findings, null, 2)).toHaveLength(1);
  const [found] = matches as [DoctorFinding];
  if (level === 'fail' || level === 'warn') expect(found.fix ?? '').not.toBe('');
  return found;
}

describe('meeting seats (PANT-2888)', () => {
  // The service, its reserve, and two meetings in a browser at 800 MB each.
  const sizedForTwo = (350 + 512 + 2 * 800) * MB;

  it('reports the headroom of a machine with room to spare', async () => {
    const found = finding(await doctor(await initialisedHome()), 'ok', /^Meeting seats/);
    expect(found.message).toBe(
      'Meeting seats: memory for 19 meetings in a browser, 14 fit now (12288 MB free of 16384 MB; a seat needs 800 MB)',
    );
  });

  it('notes a machine smaller than the meeting limit, and says what is held', async () => {
    const memory = () => ({ totalBytes: sizedForTwo, availableBytes: sizedForTwo - 350 * MB });
    const found = finding(await doctor(await initialisedHome(), {}, { memory }), 'note', /^Meeting seats/);
    expect(found.message).toMatch(/memory for 2 meetings in a browser, 2 fit now/);
    expect(found.message).toMatch(/max_concurrent_meetings is 5, so a join past 2 is held/);
  });

  it('warns when no meeting fits in a browser at all, and reads the stored seat size', async () => {
    const home = await initialisedHome();
    const set = await cardea({ CARDEA_HOME: home }, 'settings', 'install', 'set', 'meeting_seat_mb', '4000');
    expect(set.exitCode, set.err).toBe(0);
    const memory = () => ({ totalBytes: 4 * GB, availableBytes: 3 * GB });
    const found = finding(await doctor(home, {}, { memory }), 'warn', /^Meeting seats/);
    expect(found.message).toMatch(/memory for 0 meetings .*a seat needs 4000 MB\)\. No meeting can be joined/);
  });
});

describe('secrets backend (PANT-5009)', () => {
  function portunusHome(config: string): HomePath {
    const home = scratchHome('portunus');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const path = join(home, 'secrets-portunus.json');
    writeFileSync(path, config, { mode: 0o600 });
    chmodSync(path, 0o600);
    return home;
  }

  it('says nothing about keys when they come from the local secrets file', async () => {
    const home = scratchHome('local-keys');
    mkdirSync(home, { recursive: true, mode: 0o700 });
    expect((await doctor(home)).filter((f) => f.message.startsWith('Adapter keys'))).toEqual([]);
  });

  it('notes that keys come from Portunus, and for which install', async () => {
    const home = portunusHome(JSON.stringify({ version: 1, install: 'example', home: '/var/lib/portunus/example' }));
    finding(await doctor(home), 'note', /^Adapter keys: read from Portunus \(secrets\.portunus\) as install example/);
  });

  it('fails a Portunus config it cannot use, naming the fix', async () => {
    const home = portunusHome('{"version": 1, "install": "example"');
    finding(await doctor(home), 'fail', /^Adapter keys: .*not valid JSON/);
  });
});

describe('runDoctor', () => {
  it('finds no fail or warn on a fresh instance with a free port', async () => {
    const findings = await doctor(await initialisedHome());
    expect(at(findings, 'fail')).toEqual([]);
    expect(at(findings, 'warn')).toEqual([]);
    expect(at(findings, 'ok').length).toBeGreaterThan(0);
  });

  it('fails a Node older than the minimum', async () => {
    const findings = await doctor(await initialisedHome(), {}, { nodeVersion: '22.11.0' });
    expect(finding(findings, 'fail', /22\.11\.0/).fix).toMatch(/Node 24\.15/);
  });

  it('warns when SQLite has no FTS5', async () => {
    const findings = await doctor(
      await initialisedHome(),
      {},
      { sqlite: async () => ({ hasFts5: false, foreignKeys: true }) },
    );
    finding(findings, 'warn', /FTS5/);
    expect(at(findings, 'fail')).toEqual([]);
  });

  it('fails when SQLite does not enforce foreign keys', async () => {
    const findings = await doctor(
      await initialisedHome(),
      {},
      { sqlite: async () => ({ hasFts5: true, foreignKeys: false }) },
    );
    finding(findings, 'fail', /foreign keys/);
  });

  it('fails a home inside a git checkout', async () => {
    const home = await initialisedHome();
    mkdirSync(join(testHomeRoot(), '.git'));
    const findings = await doctor(home);
    expect(finding(findings, 'fail', /git work tree/).fix).toMatch(/outside any git repository/);
  });

  it('fails a home that is not initialised and names cardea init', async () => {
    const home = scratchHome();
    mkdirSync(home, { mode: 0o700 });
    const findings = await doctor(home);
    expect(finding(findings, 'fail', /cardea init/).fix).toMatch(/cardea init/);
  });

  const LOOSE = [
    ['the instance database', 'instance.db'],
    ['the instance WAL', 'instance.db-wal'],
    ['the instance shared memory file', 'instance.db-shm'],
    ['the instance secrets.env', SECRETS_FILE],
    ['a receptionist database', 'receptionists/studio/cardea.db'],
    ['a receptionist WAL', 'receptionists/studio/cardea.db-wal'],
    ['a receptionist shared memory file', 'receptionists/studio/cardea.db-shm'],
    ['a receptionist secrets.env', 'receptionists/studio/secrets.env'],
  ] as const;

  it.each(LOOSE)('fails a loose mode on %s, never only warns', async (_kind, relative) => {
    const home = await initialisedHome();
    const path = join(home, relative);
    // A journal file may be gone after a clean close; write one the way a loose umask would leave it.
    try {
      chmodSync(path, 0o644);
    } catch {
      writeFileSync(path, '', { mode: 0o644 });
    }
    const findings = await doctor(home);
    const loose = finding(findings, 'fail', /mode 0644/);
    expect(loose.message).toContain(path);
    expect(loose.fix).toBe(`Run chmod 600 ${path}`);
    expect(at(findings, 'warn').filter((f) => f.message.includes(path))).toEqual([]);
  });

  it('fails a group-readable mode as well as a world-readable one', async () => {
    const home = await initialisedHome();
    chmodSync(join(home, SECRETS_FILE), 0o640);
    finding(await doctor(home), 'fail', /mode 0640/);
  });

  describe('on Windows, by access list instead of mode (PANT-3727)', () => {
    it('reports the files private when only the user, SYSTEM and Administrators may open them', async () => {
      const home = await initialisedHome();
      // A loose mode says nothing on Windows; the access list decides.
      chmodSync(join(home, SECRETS_FILE), 0o644);
      const access = fakeAccess();
      const findings = await doctor(home, {}, { access });
      finding(findings, 'ok', /files are private \(only you, SYSTEM and Administrators may open them\)$/);
      expect(at(findings, 'fail').filter((f) => /mode|private/.test(f.message))).toEqual([]);
      expect(access.reads).toBe(1);
    });

    it('fails a file anyone else may open, with the icacls command that fixes it', async () => {
      const home = await initialisedHome();
      const path = join(home, 'receptionists', 'studio', SECRETS_FILE);
      const access = fakeAccess({ sddl: { [path]: `O:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FR;;;BU)` } });
      const open = finding(await doctor(home, {}, { access }), 'fail', /is not private/);
      expect(open.message).toBe(`${path} is not private: Users may open it.`);
      expect(open.fix).toBe(`Run icacls "${path}" /inheritance:r /grant:r *${USER_SID}:F *S-1-5-18:F *S-1-5-32-544:F`);
    });

    it('fails, never passes, when Windows cannot report who may open the files', async () => {
      const home = await initialisedHome();
      const access = fakeAccess({
        readSddl: () => {
          throw new Error('Windows did not report who may open them (no answer)');
        },
      });
      const blind = finding(await doctor(home, {}, { access }), 'fail', /^Could not check who may open/);
      expect(blind.message).toMatch(/no answer/);
      expect(blind.fix).toMatch(/icacls, whoami and PowerShell/);
    });
  });

  it('fails when the operator port is in use', async () => {
    const port = await holdPort();
    const findings = await doctor(await initialisedHome(), { CARDEA_PORT: String(port) });
    expect(finding(findings, 'fail', new RegExp(`:${port} is in use`)).fix).toMatch(/CARDEA_PORT/);
  });

  it('fails when the public port is in use', async () => {
    const port = await holdPort();
    const findings = await doctor(await initialisedHome(), {
      CARDEA_PUBLIC_PORT: String(port),
      CARDEA_PUBLIC_BASE_URL: 'https://cardea.example.com',
    });
    expect(finding(findings, 'fail', /public port .* is in use/).fix).toMatch(/CARDEA_PUBLIC_PORT/);
  });

  it('fails a listener setting resolveListenConfig refuses', async () => {
    const findings = await doctor(await initialisedHome(), { CARDEA_PORT: 'eighty' });
    finding(findings, 'fail', /CARDEA_PORT/);
  });

  it('fails a voice port that collides with the operator port (PANT-3634)', async () => {
    const findings = await doctor(await initialisedHome(), {
      CARDEA_PORT: '40010',
      CARDEA_VOICE_PORT_BASE: '40008',
    });
    expect(finding(findings, 'fail', /Local voice port 40010 \(from CARDEA_VOICE_PORT_BASE\)/).fix).toMatch(
      /CARDEA_VOICE_PORT_BASE/,
    );
  });

  it('fails a voice link port on the public port, and a bad voice setting (PANT-3634)', async () => {
    const home = await initialisedHome();
    finding(await doctor(home, { CARDEA_VOICE_LINK_PORT: '8753' }), 'fail', /8753 \(from CARDEA_VOICE_LINK_PORT\)/);
    finding(await doctor(home, { CARDEA_VOICE_LINK_PORT: 'high' }), 'fail', /CARDEA_VOICE_LINK_PORT must be/);
  });

  it('reports voice ports that clear the install’s other ports (PANT-3634)', async () => {
    const findings = await doctor(await initialisedHome(), {
      CARDEA_VOICE_PORT_BASE: '41000',
      CARDEA_VOICE_LINK_PORT: '41003',
    });
    finding(findings, 'ok', /Local voice ports for 1 receptionist clear/);
  });

  it('fails a registry row whose receptionist directory is missing', async () => {
    const home = await initialisedHome();
    rmSync(join(home, 'receptionists', 'studio'), { recursive: true });
    const findings = await doctor(home);
    expect(finding(findings, 'fail', /studio is in the registry/).fix).toMatch(/backup/);
  });

  it('warns about a receptionist directory with no registry row', async () => {
    const home = await initialisedHome();
    mkdirSync(join(home, 'receptionists', 'stray'), { mode: 0o700 });
    const findings = await doctor(home);
    finding(findings, 'warn', /stray is not in the registry/);
  });

  it('notes a work directory left by an unfinished create', async () => {
    const home = await initialisedHome();
    mkdirSync(join(home, 'receptionists', '.tmp-stray-0123456789abcdef'), { mode: 0o700 });
    const findings = await doctor(home);
    finding(findings, 'note', /unfinished create/);
    expect(at(findings, 'warn')).toEqual([]);
  });

  it('warns when CARDEA_HOST is 0.0.0.0 outside a container', async () => {
    const findings = await doctor(await initialisedHome(), { CARDEA_HOST: '0.0.0.0' });
    expect(finding(findings, 'warn', /0\.0\.0\.0/).fix).toMatch(/CARDEA_IN_CONTAINER/);
  });

  it('only notes a non-loopback bind inside a container, saying the port must not be published', async () => {
    const findings = await doctor(await initialisedHome(), { CARDEA_HOST: '0.0.0.0', CARDEA_IN_CONTAINER: '1' });
    finding(findings, 'note', /must never be published to the internet/);
    expect(at(findings, 'warn')).toEqual([]);
  });

  it('public base url is checked when the public listener is on', async () => {
    const home = await initialisedHome();
    const withPublic = async (url?: string) =>
      doctor(home, {
        CARDEA_PUBLIC_PORT: String(await freePort()),
        ...(url === undefined ? {} : { CARDEA_PUBLIC_BASE_URL: url }),
      });

    expect(finding(await withPublic(), 'warn', /CARDEA_PUBLIC_BASE_URL is not set/).fix).toMatch(/https:/);
    expect(at(await withPublic('https://cardea.example.com'), 'fail')).toEqual([]);

    const refused = [
      ['http://cardea.example.com', /not an https URL/],
      ['https://user:hunter2-secret@cardea.example.com', /holds credentials/],
      ['https://cardea.example.com/?token=abc123secret', /holds a query/],
      ['https://cardea.example.com/#frag-secret', /holds a fragment/],
      ['not a url', /is not a URL/],
    ] as const;
    for (const [url, why] of refused) {
      const findings = await withPublic(url);
      finding(findings, 'fail', why);
      // The value may hold a credential, so no finding repeats it.
      expect(JSON.stringify(findings)).not.toContain(url);
    }

    // With the public listener off the variable is only noted.
    const off = await doctor(home, { CARDEA_PUBLIC_BASE_URL: 'http://cardea.example.com' });
    expect(at(off, 'fail')).toEqual([]);
    finding(off, 'note', /public listener is off/);
  });

  it('notes that the repository hooks are not installed', async () => {
    const findings = await doctor(await initialisedHome(), {}, { hooksInstalled: () => false });
    expect(finding(findings, 'note', /hooks/).fix).toBe('Run npm run hooks:install.');
    expect(at(await doctor(await initialisedHome('other'), {}, { hooksInstalled: () => true }), 'note')).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/hooks/) })]),
    );
  });

  it('reports a check that throws as a fail naming it, and still runs the others', async () => {
    const findings = await doctor(
      await initialisedHome(),
      {},
      {
        sqlite: async () => {
          throw new Error('probe exploded');
        },
        nodeVersion: '22.0.0',
      },
    );
    expect(finding(findings, 'fail', /The SQLite check could not run: probe exploded/).fix).toBeDefined();
    finding(findings, 'fail', /22\.0\.0/);
    expect(findings.some((f) => /operator port/.test(f.message))).toBe(true);
  });

  it('reports every problem at once', async () => {
    const home = await initialisedHome();
    chmodSync(join(home, SECRETS_FILE), 0o644);
    rmSync(join(home, 'receptionists', 'studio'), { recursive: true });
    const findings = await doctor(home, { CARDEA_PORT: String(await holdPort()) }, { nodeVersion: '20.0.0' });
    expect(at(findings, 'fail').length).toBeGreaterThanOrEqual(4);
  });

  it('never puts the operator token in a finding', async () => {
    const home = await initialisedHome();
    const token = /CARDEA_OPERATOR_TOKEN=(\S+)/.exec(readFileSync(join(home, SECRETS_FILE), 'utf8'))?.[1];
    expect(token).toBeDefined();
    chmodSync(join(home, SECRETS_FILE), 0o644);
    const findings = await doctor(home, { CARDEA_PUBLIC_PORT: String(await freePort()) });
    expect(JSON.stringify(findings)).not.toContain(token);
  });
});

describe('publicBaseUrlProblem', () => {
  it('accepts a plain https URL with a path', () => {
    expect(publicBaseUrlProblem('https://cardea.example.com/base')).toBeUndefined();
  });

  it('refuses an empty query or fragment marker', () => {
    expect(publicBaseUrlProblem('https://cardea.example.com/?')).toBe('holds a query');
    expect(publicBaseUrlProblem('https://cardea.example.com/#')).toBe('holds a fragment');
  });
});

describe('cardea doctor', () => {
  it('prints a JSON array with --json and exits non-zero on a fail', async () => {
    const home = scratchHome();
    const run = await cardea({ CARDEA_HOME: home, CARDEA_PORT: String(await freePort()) }, 'doctor', '--json');
    expect(run.exitCode).toBe(1);
    const findings = JSON.parse(run.out) as DoctorFinding[];
    expect(Array.isArray(findings)).toBe(true);
    expect(findings.some((f) => f.level === 'fail' && /cardea init/.test(f.fix ?? ''))).toBe(true);
  });

  it('exits 0 on a healthy instance and includes the adapter findings', async () => {
    const home = await initialisedHome();
    const run = await cardea({ CARDEA_HOME: home, CARDEA_PORT: String(await freePort()) }, 'doctor', '--json');
    const findings = JSON.parse(run.out) as DoctorFinding[];
    expect(at(findings, 'fail'), run.out).toEqual([]);
    expect(run.exitCode).toBe(0);
    expect(findings.some((f) => f.message.startsWith('studio '))).toBe(true);
  });

  it('prints one table row per finding without --json', async () => {
    const run = await cardea({ CARDEA_HOME: scratchHome(), CARDEA_PORT: String(await freePort()) }, 'doctor');
    expect(run.exitCode).toBe(1);
    expect(run.out.split('\n')[0]).toMatch(/^level\s+message/);
    expect(run.out).toMatch(/^fail\s+/m);
  });
});

// B6.17: a receptionist whose adapter requires a protected value that is missing is never reported
// ready. The adapter check itself reports it, whatever the adapter's own doctor says.
// Not shaped like any provider's key, so the repository scan stays clean.
const VALUE = 'placeholder-account-value-0007';

function target(adapter: AdapterDescriptor<string>, values: Record<string, string> = {}): AdapterDoctorTarget {
  return {
    receptionist: 'studio',
    displayName: 'Example Studio',
    adapter,
    dir: `receptionists/studio/adapters/${adapter.id}`,
    backend: memoryBackend(values),
    env: () => undefined,
  };
}

const missing = {
  receptionist: 'studio',
  adapter: 'numbers.alpha',
  level: 'fail',
  message: 'numbers.alpha: required secret missing: ACCOUNT_KEY',
  // The exact command that gives it, and what a missing carrier key blocks (PANT-2743).
  fix: 'Give ACCOUNT_KEY at a terminal: cardea settings wizard studio numbers; it is kept in secrets.env in the Cardea home. Until it is given, studio answers no phone calls; then finish the phone with cardea settings wizard studio phone.',
};

describe('R0.5 doctor: required secrets (B6.17)', () => {
  it('required secret missing is a fail', async () => {
    // The adapter's own doctor says it is ready; the missing required value is still a fail, with the fix.
    const findings = await adapterFindings(target(NUMBERS_ALPHA));
    expect(findings).toEqual([missing, expect.objectContaining({ level: 'ok', message: 'numbers.alpha is ready' })]);

    // An empty value is no value.
    expect(await adapterFindings(target(NUMBERS_ALPHA, { 'studio/numbers.alpha/ACCOUNT_KEY': '' }))).toContainEqual(
      missing,
    );
    // Another receptionist's value, and an install default the adapter may not use, do not count.
    const elsewhere = await adapterFindings(
      target(NUMBERS_ALPHA, {
        'personal/numbers.alpha/ACCOUNT_KEY': VALUE,
        '_install/numbers.alpha/ACCOUNT_KEY': VALUE,
      }),
    );
    expect(elsewhere).toContainEqual(missing);
    expect(JSON.stringify(elsewhere)).not.toContain(VALUE);
  });

  it('a required secret that is set, and an optional one that is not, are no finding', async () => {
    // SIGNING_KEY is optional and unset; ACCOUNT_KEY is set.
    const findings = await adapterFindings(target(NUMBERS_ALPHA, { 'studio/numbers.alpha/ACCOUNT_KEY': VALUE }));
    expect(findings).toEqual([expect.objectContaining({ level: 'ok', message: 'numbers.alpha is ready' })]);
    expect(JSON.stringify(findings)).not.toContain(VALUE);
  });
});
