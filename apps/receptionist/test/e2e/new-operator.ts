import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { afterEach, expect, it } from 'vitest';
import { TEST_HOME_MARKER } from '../../src/testing/pack.js';
import { SENTINEL_SID } from '../support/fake-twilio-http.js';
import { freePort } from '../support/free-port.js';
import { fakeCarrierServer, stubModelServer } from '../support/pack-servers.js';

const cli = 'apps/receptionist/dist/cli/main.js';
const forward = '+442079460123';
const slug = 'studio';
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.reverse()) await close();
});

async function step<T>(name: string, run: () => Promise<T>) {
  const start = performance.now();
  const result = await run();
  process.stdout.write(`${name} ${((performance.now() - start) / 1000).toFixed(2)}s\n`);
  return result;
}

async function terminal(env: NodeJS.ProcessEnv, command: string, answers: Record<string, string>) {
  const child = spawn('script', ['-qec', `stty cols 180 rows 48 && exec node ${cli} ${command}`, '/dev/null'], {
    env: { ...env, TERM: 'xterm-256color' },
    timeout: 60000,
  });
  let screen = '',
    last = '',
    count = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    screen += chunk;
    const text = stripVTControlCharacters(screen).replaceAll('\r', '');
    const match = /◆ {2}(.+)\n[^◆]*└/.exec(text);
    if (!match) return;
    last = match[1]?.trim() ?? '';
    screen = '';
    const answer = answers[last] ?? '';
    delete answers[last];
    child.stdin.write(++count > 65 ? '\x03' : answer + '\r');
  });
  const [code] = await once(child, 'close');
  expect(Object.keys(answers), last).toEqual([]);
  expect(child.killed, last).toBe(false);
  expect(code, last).toBe(0);
}

it('runs a new phone desk through the built CLI', async () => {
  const home = mkdtempSync(join(tmpdir(), 'operator-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const rest = await fakeCarrierServer();
  cleanup.push(() => rest.close());
  const model = await stubModelServer();
  cleanup.push(() => model.close());
  const pack = join(home, 'pack.json');
  writeFileSync(join(home, TEST_HOME_MARKER), '');
  writeFileSync(pack, JSON.stringify({ v: 1, carrier: rest.url, publicUrl: TEST_PUBLIC_URL }));
  const port = await freePort();
  let publicPort = await freePort();
  while (publicPort === port) publicPort = await freePort();
  const env = {
    ...process.env,
    CARDEA_HOME: home,
    CARDEA_TEST_PACK: pack,
    CARDEA_PORT: String(port),
    CARDEA_PUBLIC_PORT: String(publicPort),
  };
  const run = async (...args: string[]) =>
    (await promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 60000 })).stdout;
  await step('phone wizard', async () => {
    await terminal(env, 'setup', {
      'Name callers hear': 'Studio',
      'What it is for, in one line': 'Design consulting',
      Type: '\x1b[B',
      'Answer a phone number?': 'y',
      Carrier: '\x1b[B',
      'Account SID (Enter: give it later)': SENTINEL_SID,
      'Auth Token (Enter: give it later)': TEST_AUTH_TOKEN,
      'Area code (optional)': '415',
      'Where the model runs': '\x1b[B',
      'Endpoint address': '\x15' + model.url + '/v1',
      'Who should be put through (separate with ";")': 'Has a project starting within three months',
      'Number to forward to (empty: messages only)': forward,
      'Record call audio?': 'n',
      'Type +14155550100 to buy it (it is charged monthly by the carrier)': '+14155550100',
    });
    expect(rest.twilio.calls('incoming.create')).toHaveLength(1);
  });
  await step('doctor', async () => {
    const before = model.warmed;
    expect(await run('doctor', '--probe-model')).toContain('Local model answered');
    expect(model.warmed - before).toBe(1);
  });
});
