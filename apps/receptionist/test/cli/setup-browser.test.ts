// `cardea setup browser` (PANT-3320): a brand-new install to its first receptionist with only the
// pairing command at the terminal. The command prepares the home with no receptionist, starts the
// real composition root on 127.0.0.1 and an ephemeral port, and prints the wizard address and a
// pairing code; the browser signs in with the code and creates the first receptionist.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import { isInitialised } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { secretsPath } from '../../src/home/token.js';
import type { RunningService } from '../../src/operations/commander.js';
import { operations } from '../../src/operations/index.js';
import {
  hasDesktop,
  runSetupBrowser,
  SETUP_BROWSER_LOG,
  wizardAddress,
} from '../../src/operations/interactive/setup-browser.js';
import type { WhereServices } from '../../src/where/services.js';
import { freePort } from '../support/free-port.js';
import { testHomeRoot } from '../support/test-home.js';
import { cardea, cardeaWith, startedServices } from './helpers.js';

function freshHome(): HomePath {
  return join(testHomeRoot(), 'instance') as HomePath;
}

const CODE = /\b([A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4})\b/;

/** What a page of the operator UI sends: same host and origin as the listener. */
function pageHeaders(operatorUrl: string, token?: string): Record<string, string> {
  const url = new URL(operatorUrl);
  return {
    host: url.host,
    origin: url.origin,
    'content-type': 'application/json',
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
  };
}

describe('cardea setup browser', () => {
  it('uses the home it is given and leaves the default one alone', async () => {
    const given = join(testHomeRoot(), 'given') as HomePath;
    const usual = join(testHomeRoot(), 'usual') as HomePath;
    const run = await cardeaWith({ isTerminal: true }, { CARDEA_HOME: usual }, 'setup', 'browser', '--home', given);
    expect(run.exitCode, run.err).toBe(0);
    expect(isInitialised(given)).toBe(true);
    expect(existsSync(usual)).toBe(false);
  });

  it('takes a fresh install to its first receptionist through the browser', async () => {
    const home = freshHome();
    const run = await cardeaWith({ isTerminal: true }, { CARDEA_HOME: home }, 'setup', 'browser');
    expect(run.exitCode, run.err).toBe(0);

    const [service] = startedServices();
    expect(service).toBeDefined();
    const operatorUrl = String(service?.operatorUrl);
    expect(run.out).toContain(`Cardea is running at ${operatorUrl}`);
    expect(run.out).toContain('No receptionist yet');
    expect(run.out).toContain(`Open ${operatorUrl}/ui/start\n`);
    expect(run.out).toMatch(/cardea ui pair/);
    const code = CODE.exec(run.out)?.[1];
    expect(code).toBeDefined();

    // The home is initialised with an operator token and no receptionist.
    expect(isInitialised(home)).toBe(true);
    expect(readFileSync(secretsPath(home), 'utf8')).toMatch(/^CARDEA_OPERATOR_TOKEN=/m);
    expect((await cardea({ CARDEA_HOME: home }, 'receptionist', 'list', '--json')).out).not.toMatch(/"slug"/);

    // The browser signs in with the code.
    const session = await fetch(`${operatorUrl}/api/v1/ui/session`, {
      method: 'POST',
      headers: pageHeaders(operatorUrl),
      body: JSON.stringify({ code, device: 'Test browser' }),
    });
    expect(session.status).toBe(200);
    const { token, receptionists } = (await session.json()) as { token: string; receptionists: string[] };
    expect(receptionists).toEqual([]);

    // The wizard applies the answers: the first receptionist is created, and the session reaches it.
    const added = await fetch(`${operatorUrl}/api/v1/operations/receptionist.add`, {
      method: 'POST',
      headers: pageHeaders(operatorUrl, token),
      body: JSON.stringify({
        slug: 'studio',
        brand: 'Example Studio',
        blurb: 'Design consulting.',
        'recording.audio_default': false,
      }),
    });
    expect(added.status, await added.clone().text()).toBe(200);

    const listed = await fetch(`${operatorUrl}/api/v1/operations/receptionist.list`, {
      method: 'POST',
      headers: pageHeaders(operatorUrl, token),
      body: '{}',
    });
    expect(listed.status).toBe(200);
    expect(JSON.stringify(await listed.json())).toContain('"slug":"studio"');
  });

  it('refuses before it creates anything when standard output is not a terminal', async () => {
    const home = freshHome();
    const run = await cardeaWith({ isTerminal: false }, { CARDEA_HOME: home }, 'setup', 'browser');
    expect(run.exitCode).toBe(1);
    expect(run.err).toMatch(/not a terminal/);
    expect(run.out).not.toMatch(CODE);
    expect(existsSync(home)).toBe(false);
    expect(startedServices()).toEqual([]);
  });

  it('runs on a home that already has receptionists, and the code reaches them', async () => {
    const home = freshHome();
    const init = await cardea(
      { CARDEA_HOME: home },
      'init',
      '--yes',
      '--receptionist',
      'studio',
      '--brand',
      'Example Studio',
      '--blurb',
      'Design consulting.',
      '--no-record-audio',
    );
    expect(init.exitCode, init.err).toBe(0);
    const run = await cardeaWith({ isTerminal: true }, { CARDEA_HOME: home }, 'setup', 'browser');
    expect(run.exitCode, run.err).toBe(0);
    expect(run.out).toMatch(/studio\s+Example Studio/);
    expect(run.out).not.toContain('No receptionist yet');

    const operatorUrl = String(startedServices()[0]?.operatorUrl);
    const session = await fetch(`${operatorUrl}/api/v1/ui/session`, {
      method: 'POST',
      headers: pageHeaders(operatorUrl),
      body: JSON.stringify({ code: CODE.exec(run.out)?.[1] }),
    });
    expect(session.status).toBe(200);
    expect(((await session.json()) as { receptionists: string[] }).receptionists).toEqual(['studio']);
  });
});

/** Another program on `port`: answers every request, as a web server that is not Cardea would. */
async function foreignServer(port: number): Promise<Server> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('not cardea');
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port }, resolve));
  return server;
}

// PANT-3410: on a normal install the service already runs in the background.
describe('cardea setup browser with the port already taken', () => {
  it("pairs with this home's running service, starts nothing and exits 0", async () => {
    const home = freshHome();
    const env = { CARDEA_HOME: home, CARDEA_PORT: String(await freePort()) };
    const first = await cardeaWith({ isTerminal: true }, env, 'setup', 'browser');
    expect(first.exitCode, first.err).toBe(0);
    expect(startedServices()).toHaveLength(1);
    const operatorUrl = String(startedServices()[0]?.operatorUrl);

    const again = await cardeaWith({ isTerminal: true }, env, 'setup', 'browser');
    expect(again.exitCode, again.err).toBe(0);
    expect(again.err).toBe('');
    expect(startedServices()).toHaveLength(1);
    expect(again.out).toContain(`Cardea is already running at ${operatorUrl}.`);
    expect(again.out).toContain(`Open ${operatorUrl}/ui/start\n`);
    expect(again.out).not.toContain('EADDRINUSE');
    expect(again.out).not.toMatch(/^\{/m);
    const code = CODE.exec(again.out)?.[1];
    expect(code).toBeDefined();
    expect(code).not.toBe(CODE.exec(first.out)?.[1]);

    const session = await fetch(`${operatorUrl}/api/v1/ui/session`, {
      method: 'POST',
      headers: pageHeaders(operatorUrl),
      body: JSON.stringify({ code, device: 'Test browser' }),
    });
    expect(session.status).toBe(200);
  });

  it('still fails with the reason when another program holds the port', async () => {
    const home = freshHome();
    const port = await freePort();
    const server = await foreignServer(port);
    try {
      const run = await cardeaWith(
        { isTerminal: true },
        { CARDEA_HOME: home, CARDEA_PORT: String(port) },
        'setup',
        'browser',
      );
      expect(run.exitCode).toBe(1);
      expect(run.err).toMatch(new RegExp(`port ${port} on 127\\.0\\.0\\.1 is already in use \\(EADDRINUSE\\)`));
      expect(run.out).not.toMatch(CODE);
      expect(startedServices()).toEqual([]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("does not take another home's service on the port for its own", async () => {
    const port = String(await freePort());
    const other = join(testHomeRoot(), 'other') as HomePath;
    const first = await cardeaWith({ isTerminal: true }, { CARDEA_HOME: other, CARDEA_PORT: port }, 'setup', 'browser');
    expect(first.exitCode, first.err).toBe(0);

    const run = await cardeaWith(
      { isTerminal: true },
      { CARDEA_HOME: freshHome(), CARDEA_PORT: port },
      'setup',
      'browser',
    );
    expect(run.exitCode).toBe(1);
    expect(run.err).toMatch(/EADDRINUSE/);
    expect(run.out).not.toMatch(CODE);
    expect(startedServices()).toHaveLength(1);
  });

  it('sends the log of a service it starts to a file in the home', async () => {
    const home = freshHome();
    const asked: (string | undefined)[] = [];
    const out: string[] = [];
    await runSetupBrowser(
      {},
      {
        env: { CARDEA_HOME: home },
        isTerminal: true,
        services: { listReceptionists: async () => [] },
        ownService: async () => undefined,
        prepare: async () => ({ ok: true }) as never,
        startService: async (_home, opts) => {
          asked.push(opts?.logFile);
          return { operatorUrl: 'http://127.0.0.1:8752', receptionists: [] } as never;
        },
        write: (text) => out.push(text),
      },
    ).catch(() => undefined);
    expect(asked).toEqual([join(home, SETUP_BROWSER_LOG)]);
  });
});

describe('cardea setup model --help', () => {
  it('names the command as it is typed', async () => {
    const program = createProgram({
      registry: operations,
      services: cliServices({}),
      env: {},
      stdout: () => undefined,
      stderr: () => undefined,
      setExitCode: () => undefined,
    });
    const setup = program.commands.find((c) => c.name() === 'init');
    const model = setup?.commands.find((c) => c.name() === 'model');
    const browser = setup?.commands.find((c) => c.name() === 'browser');
    expect(model?.helpInformation()).toMatch(/^Usage: cardea setup model \[options\]/);
    expect(browser?.helpInformation()).toMatch(/^Usage: cardea setup browser /);
    expect(setup?.helpInformation()).toMatch(/^Usage: cardea init\|setup /);
  });
});

describe('wizardAddress', () => {
  it('points at the setup wizard on the operator listener', () => {
    expect(wizardAddress('http://127.0.0.1:8752')).toEqual({
      url: 'http://127.0.0.1:8752/ui/start',
      everyAddress: false,
    });
  });

  it('opens a listener on every address at 127.0.0.1 and says so', () => {
    expect(wizardAddress('http://0.0.0.0:8752')).toEqual({
      url: 'http://127.0.0.1:8752/ui/start',
      everyAddress: true,
    });
    expect(wizardAddress('http://[::]:8752')).toEqual({
      url: 'http://127.0.0.1:8752/ui/start',
      everyAddress: true,
    });
  });
});

describe('cardea setup browser --open (PANT-3603)', () => {
  const at = async (env: NodeJS.ProcessEnv, open: boolean) => {
    const out: string[] = [];
    const opened: string[] = [];
    const home = freshHome();
    mkdirSync(home, { recursive: true });
    await runSetupBrowser(
      { home, open },
      {
        env,
        isTerminal: true,
        services: { listReceptionists: async () => [] },
        ownService: async () => 'http://127.0.0.1:8752',
        openPage: (url) => opened.push(url),
        write: (text) => out.push(text),
      },
    );
    return { out: out.join(''), opened };
  };

  it('opens the start page and shows no code; asked without --open it opens nothing', async () => {
    const opened = await at({ DISPLAY: ':9' }, true);
    expect(opened.opened).toEqual(['http://127.0.0.1:8752/ui/start']);
    expect(opened.out).toContain('http://127.0.0.1:8752/ui/start');
    expect(opened.out).not.toMatch(CODE);
    expect((await at({ DISPLAY: ':9' }, false)).opened).toEqual([]);
  });

  it('prints the address and the code where there is no desktop', async () => {
    const run = await at({ DISPLAY: ':9', SSH_CONNECTION: '192.0.2.1 1 192.0.2.2 22' }, true);
    expect(run.opened).toEqual([]);
    expect(run.out).toMatch(CODE);
    expect(hasDesktop({}, 'linux')).toBe(false);
    expect(hasDesktop({ WAYLAND_DISPLAY: 'wayland-1' }, 'linux')).toBe(true);
    expect(hasDesktop({}, 'darwin')).toBe(true);
    expect(hasDesktop({ CARDEA_TEST: '1' }, 'darwin')).toBe(false);
    expect(hasDesktop({ CARDEA_UI_SIGN_IN: 'code' }, 'darwin')).toBe(false);
  });
});

describe('cardea setup browser --open runs Cardea in the background (PANT-3604)', () => {
  const URL_HERE = 'http://127.0.0.1:8752';
  const run = async (opts: { present?: boolean; comesUp?: boolean; refuses?: boolean; env?: NodeJS.ProcessEnv }) => {
    const home = freshHome();
    const did: string[] = [];
    let up = false;
    const view = { kind: 'systemd', installed: true, enabled: true, active: true, starts_at_boot: false } as const;
    const where = {
      serviceState: async () => (opts.present ? view : null),
      installService: async () => {
        did.push('install');
        if (opts.refuses) throw new Error('no user manager');
        up = opts.comesUp !== false;
        return { service: view, lines: [] };
      },
      removeService: async () => {
        did.push('remove');
        return { removed: true, lines: [] };
      },
    } as unknown as WhereServices;
    await runSetupBrowser(
      { home, open: true },
      {
        env: opts.env ?? { DISPLAY: ':9' },
        // A Mac always has a desktop (hasDesktop); these cases are a Linux machine with or without one.
        platform: 'linux',
        isTerminal: true,
        services: { listReceptionists: async () => [], where },
        ownService: async () => (up ? URL_HERE : undefined),
        startService: async () => {
          did.push('window');
          return { operatorUrl: URL_HERE, receptionists: [] } as unknown as RunningService;
        },
        openPage: () => did.push('open'),
        backgroundMs: 0,
        write: () => undefined,
      },
    );
    return did;
  };

  it('installs the service on a machine without one, then opens the page', async () => {
    expect(await run({})).toEqual(['install', 'open']);
  });

  it('never touches a service that is already there', async () => {
    expect(await run({ present: true })).toEqual(['window', 'open']);
  });

  it('takes away what did not come up and runs in the window', async () => {
    expect(await run({ comesUp: false })).toEqual(['install', 'remove', 'window', 'open']);
    expect(await run({ refuses: true })).toEqual(['install', 'remove', 'window', 'open']);
  });

  it('leaves a machine without a desktop as it was', async () => {
    expect(await run({ env: {} })).toEqual(['window']);
  });
});

describe('cardea setup browser --open without a terminal, from Install Cardea.app (PANT-3695)', () => {
  const run = async (opts: { running: boolean; open?: boolean; env?: NodeJS.ProcessEnv }) => {
    const home = freshHome();
    const out: string[] = [];
    const did: string[] = [];
    const result = await runSetupBrowser(
      { home, open: opts.open ?? true },
      {
        env: opts.env ?? { DISPLAY: ':9' },
        isTerminal: false,
        services: { listReceptionists: async () => [] },
        ownService: async () => (opts.running ? 'http://127.0.0.1:8752' : undefined),
        prepare: async () => {
          did.push('prepare');
          return { ok: true } as never;
        },
        startService: async () => {
          did.push('window');
          return { operatorUrl: 'http://127.0.0.1:8752', receptionists: [] } as unknown as RunningService;
        },
        openPage: (url) => did.push(`open ${url}`),
        write: (text) => out.push(text),
      },
    ).then(
      () => 'ok',
      (error: Error) => error.message,
    );
    return { result, did, out: out.join('') };
  };

  it('opens the page of the Cardea that runs in the background, with no code', async () => {
    const r = await run({ running: true });
    expect(r.result).toBe('ok');
    expect(r.did).toEqual(['open http://127.0.0.1:8752/ui/start']);
    expect(r.out).not.toMatch(CODE);
  });

  it('prepares and starts nothing when no Cardea runs', async () => {
    const r = await run({ running: false });
    expect(r.result).toMatch(/not running in the background/);
    expect(r.did).toEqual([]);
  });

  it('still refuses without --open, or where there is no desktop and a code would be printed', async () => {
    expect((await run({ running: true, open: false })).result).toMatch(/Refusing to print a pairing code/);
    const remote = await run({ running: true, env: { DISPLAY: ':9', SSH_CONNECTION: '192.0.2.1 1 192.0.2.2 22' } });
    expect(remote.result).toMatch(/Refusing to print a pairing code/);
    expect(remote.out).not.toMatch(CODE);
  });
});
