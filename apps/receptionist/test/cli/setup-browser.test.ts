// `cardea setup browser` (PANT-3320): a brand-new install to its first receptionist with only the
// pairing command at the terminal. The command prepares the home with no receptionist, starts the
// real composition root on 127.0.0.1 and an ephemeral port, and prints the wizard address and a
// pairing code; the browser signs in with the code and creates the first receptionist.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isInitialised } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { secretsPath } from '../../src/home/token.js';
import { wizardAddress } from '../../src/operations/interactive/setup-browser.js';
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
    expect(run.out).toContain(`Open ${operatorUrl}/ui/settings/setup and sign in with this code:`);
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

describe('wizardAddress', () => {
  it('points at the setup wizard on the operator listener', () => {
    expect(wizardAddress('http://127.0.0.1:8752')).toEqual({
      url: 'http://127.0.0.1:8752/ui/settings/setup',
      everyAddress: false,
    });
  });

  it('opens a listener on every address at 127.0.0.1 and says so', () => {
    expect(wizardAddress('http://0.0.0.0:8752')).toEqual({
      url: 'http://127.0.0.1:8752/ui/settings/setup',
      everyAddress: true,
    });
    expect(wizardAddress('http://[::]:8752')).toEqual({
      url: 'http://127.0.0.1:8752/ui/settings/setup',
      everyAddress: true,
    });
  });
});
