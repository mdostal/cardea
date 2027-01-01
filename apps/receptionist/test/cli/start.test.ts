// `cardea start` and `cardea status` on the real program, the real operations and the real
// composition root (R0.3, R0.5, R0.6). Every service binds 127.0.0.1 on an ephemeral port and is
// closed after its test; every home is fresh, under TMPDIR.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NO_CHANNEL_LINE } from '../../src/cli/output.js';
import type { HomePath } from '../../src/home/resolve.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import { operations } from '../../src/operations/index.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import { cardea, startedServices } from './helpers.js';

/** A home that does not exist yet, inside the per-test scratch directory. */
function cleanHome(): HomePath {
  return join(testHomeRoot(), 'instance') as HomePath;
}

async function initialised(): Promise<HomePath> {
  const home = cleanHome();
  const env = { CARDEA_HOME: home };
  // `init` is the setup wizard: a scripted run gives the recording choice outright.
  const studio = ['--receptionist', 'studio', '--brand', 'Example Studio', '--blurb', 'Design consulting.'];
  expect((await cardea(env, 'init', '--yes', ...studio, '--no-record-audio')).exitCode).toBe(0);
  const added = await cardea(
    env,
    'receptionist',
    'add',
    'personal',
    '--yes',
    '--brand',
    'Example Home',
    '--blurb',
    '',
    '--no-record-audio',
  );
  expect(added.exitCode).toBe(0);
  return home;
}

describe('cardea start', () => {
  it('start says no channel is connected yet', async () => {
    const home = await initialised();
    const run = await cardea({ CARDEA_HOME: home }, 'start');
    expect(run).toMatchObject({ exitCode: 0, err: '' });

    const [service] = startedServices();
    const lines = run.out.trimEnd().split('\n');
    expect(lines).toEqual([
      `Cardea is running at ${service?.operatorUrl}`,
      'studio    Example Studio  ready',
      'personal  Example Home    ready',
      'Not connected to any channel yet: no receptionist answers a phone number',
    ]);
    expect(lines.at(-1)).toBe(NO_CHANNEL_LINE);
    expect(service?.operatorUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    // The public listener is off, and start says nothing about one.
    expect(service?.publicUrl).toBeUndefined();
    expect(run.out).not.toMatch(/public/i);
  });

  it('start never prints the operator token', async () => {
    const home = await initialised();
    const run = await cardea({ CARDEA_HOME: home }, 'start');
    const token = readFileSync(join(home, SECRETS_FILE), 'utf8').match(/^CARDEA_OPERATOR_TOKEN=(.+)$/m)?.[1];
    expect(token).toBeDefined();
    expect(run.out + run.err).not.toContain(token);
  });

  it('start refuses a home that was never initialised and names cardea init', async () => {
    const run = await cardea({ CARDEA_HOME: cleanHome() }, 'start');
    expect(run.exitCode).toBe(1);
    expect(run.out).toBe('');
    expect(run.err).toMatch(/^error: .*is not a Cardea instance home yet\. Run `cardea init`/);
    expect(startedServices()).toEqual([]);
  });

  it('start refuses a port that is in use, and one port for both listeners', async () => {
    const home = await initialised();
    expect((await cardea({ CARDEA_HOME: home }, 'start')).exitCode).toBe(0);
    const port = new URL(startedServices()[0]?.operatorUrl ?? '').port;

    const second = await cardea({ CARDEA_HOME: home, CARDEA_PORT: port }, 'start');
    expect(second.exitCode).toBe(1);
    expect(second.out).toBe('');
    expect(second.err).toContain(`error: Cardea did not start: port ${port} on 127.0.0.1 is already in use`);
    expect(second.err).toContain('CARDEA_PORT');

    const both = await cardea({ CARDEA_HOME: home, CARDEA_PORT: '9100', CARDEA_PUBLIC_PORT: '9100' }, 'start');
    expect(both.exitCode).toBe(1);
    expect(both.err).toMatch(/both set to port 9100/);
    expect(startedServices()).toHaveLength(1);
  });

  it('start is not an operation and is excluded with the reason', () => {
    expect(operations.get('start')).toBeUndefined();
    expect(COMMAND_EXCLUSIONS).toContainEqual({ command: 'start', reason: expect.stringMatching(/^owns the process/) });
  });
});

describe('cardea status', () => {
  it('status.get is a read operation with the shape of the status route', async () => {
    expect(operations.get('status.get')?.scopes).toEqual(['read']);
    const home = await initialised();
    const run = await cardea({ CARDEA_HOME: home }, 'status', '--json');
    expect(run).toMatchObject({ exitCode: 0, err: '' });
    const fromCli = JSON.parse(run.out);
    expect(fromCli).toEqual({
      receptionists: [
        { slug: 'studio', brand: 'Example Studio', state: 'ready' },
        { slug: 'personal', brand: 'Example Home', state: 'ready' },
      ],
    });

    // The running service answers the same thing on GET /api/v1/status.
    await cardea({ CARDEA_HOME: home }, 'start');
    const token = readFileSync(join(home, SECRETS_FILE), 'utf8').match(/^CARDEA_OPERATOR_TOKEN=(.+)$/m)?.[1];
    const response = await fetch(`${startedServices()[0]?.operatorUrl}/api/v1/status`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(fromCli);
  });

  it('status refuses a home that was never initialised', async () => {
    const run = await cardea({ CARDEA_HOME: cleanHome() }, 'status');
    expect(run.exitCode).toBe(1);
    expect(run.err).toMatch(/Run `cardea init`/);
  });
});
