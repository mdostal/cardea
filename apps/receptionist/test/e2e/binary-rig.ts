import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureCleanup } from '../../../../test/support/fixture-cleanup.js';
import { TEST_AUTH_TOKEN } from '../support/fake-carrier.js';
import { SENTINEL_SID } from '../support/fake-twilio-http.js';
import type { LoopbackServer } from '../support/pack-servers.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const cliEntry = join(repoRoot, 'apps/receptionist/dist/cli/main.js');
const SLUG = 'studio';
const FORWARD_NUMBER = '+442079460123';
const INVITE_ADDRESS = 'desk@example.com';

const cleanups: Array<() => Promise<void> | void> = [];
fixtureCleanup(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function track<T extends LoopbackServer>(server: T): T {
  cleanups.push(() => server.close());
  return server;
}

interface Run {
  code: number;
  out: string;
  err: string;
}

/**
 * An environment that inherits nothing, with an account config folder of its own: without one the binary finds the
 * person's, and would add this test's Cardea to their company menu (PANT-3701).
 */
function bareEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { XDG_CONFIG_HOME: scratchDir('cardea-account-config-'), ...env };
}

/** Runs the built binary to completion; never blocks this process, which serves the fakes it calls. */
function runCli(args: string[], env: NodeJS.ProcessEnv, inherit = true): Promise<Run> {
  return new Promise((done) => {
    execFile(
      process.execPath,
      [cliEntry, ...args],
      {
        cwd: repoRoot,
        env: inherit ? { ...process.env, CARDEA_TEST: '1', ...env } : bareEnv(env),
        encoding: 'utf8',
        timeout: 60_000,
      },
      (error, out, err) => done({ code: error ? Number(error.code ?? 1) : 0, out, err }),
    );
  });
}

/** Starts `cardea start` in its own process; the cleanup stops exactly that process and waits for it. */
function spawnStart(
  env: NodeJS.ProcessEnv,
  inherit = true,
  args = ['start'],
): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, [cliEntry, ...args], {
    cwd: repoRoot,
    env: inherit ? { ...process.env, CARDEA_TEST: '1', ...env } : bareEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const chunks: string[] = [];
  child.stdout?.on('data', (c) => chunks.push(String(c)));
  child.stderr?.on('data', (c) => chunks.push(String(c)));
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((done) => child.once('exit', () => done()));
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    await exited;
    clearTimeout(timer);
  });
  return { child, output: () => chunks.join('') };
}

function answersFile(dir: string, modelUrl: string, calcomKey?: string, extra: Record<string, string> = {}): string {
  const secret = (name: string, value: string) => {
    const file = join(dir, name);
    writeFileSync(file, `${value}\n`, { mode: 0o600 });
    return file;
  };
  const answers: Record<string, string | boolean> = {
    slug: SLUG,
    brand: 'Example Studio',
    blurb: 'Design consulting.',
    'adapters.llm': 'llm.openai-compatible',
    'llm.openai-compatible.baseUrl': `${modelUrl}/v1`,
    'llm.openai-compatible.model': 'llama3.2',
    'screening.fit_criteria': 'Has a project starting within three months',
    'forward.number': FORWARD_NUMBER,
    'forward.label': 'Studio desk',
    'recording.audio_default': true,
    'reach.browser_voice': false,
    'reach.phone': true,
    'numbers.twilio.ACCOUNT_SID_FILE': secret('carrier.sid', SENTINEL_SID),
    'numbers.twilio.AUTH_TOKEN_FILE': secret('carrier.token', TEST_AUTH_TOKEN),
    'numbers.twilio.number_choice': 'search_and_buy',
    'numbers.twilio.country': 'US',
    'numbers.twilio.area_code': '415',
    'channel.phone-twilio.same_account_as_number': true,
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
    ...(calcomKey
      ? {
          'adapters.calendar': 'calendar.calcom',
          'calendar.calcom.API_KEY_FILE': secret('calcom.key', calcomKey),
          'meetings.invite_address': INVITE_ADDRESS,
          'meetings.record_audio': false,
        }
      : {}),
    ...extra,
  };
  const file = join(dir, 'answers.yaml');
  const text = Object.entries(answers)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? JSON.stringify(value) : value}`)
    .join('\n');
  writeFileSync(file, `${text}\n`, { mode: 0o600 });
  return file;
}

export { answersFile, cleanups, FORWARD_NUMBER, runCli, SLUG, scratchDir, spawnStart, track };
