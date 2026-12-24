// UI.28: `cardea ui pair` prints a one-time code at a terminal only, and nothing but the code's
// SHA-256 digest is ever written down: not in a log line, an audit row or any file of the home.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normaliseCode, PAIRING_FILE } from '../../../src/control/ui/pairing.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { listUiSessions } from '../../../src/home/token.js';
import { openSystemStore } from '../../../src/store/system-store.js';
import { cardeaWith } from '../../cli/helpers.js';
import { captureLogger } from '../../http/support.js';
import { exchange, initialised, pair, uiServer } from './support.js';

/** Every file under `dir`, as raw bytes read as latin1, so a secret in a binary file is found too. */
function everyFile(dir: string): { path: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return everyFile(path);
    return [{ path, text: readFileSync(path).toString('latin1') }];
  });
}

async function auditText(home: HomePath): Promise<string> {
  const store = await openSystemStore(home);
  try {
    return JSON.stringify(await store.listSystemAudit());
  } finally {
    await store.close();
  }
}

describe('UI.28 cardea ui pair', () => {
  it('pairing needs a terminal', async () => {
    const home = await initialised();
    const piped = await cardeaWith({ isTerminal: false }, { CARDEA_HOME: home }, 'ui', 'pair');
    expect(piped.exitCode).toBe(1);
    expect(piped.out).toBe('');
    expect(piped.err).toMatch(/not a terminal/);
    expect(existsSync(join(home, PAIRING_FILE))).toBe(false);

    const unknown = await cardeaWith(
      { isTerminal: true },
      { CARDEA_HOME: home },
      'ui',
      'pair',
      '--receptionist',
      'nobody',
    );
    expect(unknown.exitCode).toBe(1);
    expect(unknown.out).toBe('');
    expect(existsSync(join(home, PAIRING_FILE))).toBe(false);

    const { out } = await pair(home, '--receptionist', 'studio', '--name', 'Front desk tablet');
    expect(out).toContain('http://127.0.0.1:8752/ui/');
    expect(out).toMatch(/for studio\./);
  });

  it('code is stored only as a hash', async () => {
    const home = await initialised();
    const { log, text: logText } = captureLogger();
    const server = uiServer(home, { log });

    const { code, out } = await pair(home);
    expect(out.split(code).length - 1).toBe(1);
    const sentinels = [code, normaliseCode(code), normaliseCode(code).toLowerCase()];
    const digest = createHash('sha256').update(normaliseCode(code), 'utf8').digest('hex');

    // While pending: the home holds the digest and never the code.
    const pending = readFileSync(join(home, PAIRING_FILE), 'utf8');
    expect(pending).toContain(digest);
    expect((statSync(join(home, PAIRING_FILE)).mode & 0o777).toString(8)).toBe('600');

    // A wrong attempt, then the real exchange, then a replay: every path that might log the body.
    expect((await exchange(server, { code: 'ABCD-EFGH' })).statusCode).toBe(401);
    const signed = await exchange(server, { code });
    expect(signed.statusCode).toBe(200);
    const { token } = signed.json() as { token: string };
    expect((await exchange(server, { code })).statusCode).toBe(401);

    const audit = await auditText(home);
    expect(audit).toContain('ui_session_created');
    const files = everyFile(home);
    for (const sentinel of [...sentinels, token]) {
      expect(logText(), 'log').not.toContain(sentinel);
      expect(audit, 'audit').not.toContain(sentinel);
      for (const file of files) expect(file.text, file.path).not.toContain(sentinel);
    }
    // Used once: the pending record is gone.
    expect(existsSync(join(home, PAIRING_FILE))).toBe(false);
  });

  it('install authority is explicit: only --whole-install grants it, never with --receptionist (S13.19)', async () => {
    const home = await initialised();
    const server = uiServer(home);
    const mixed = await cardeaWith(
      { isTerminal: true },
      { CARDEA_HOME: home },
      'ui',
      'pair',
      '--whole-install',
      '--receptionist',
      'studio',
    );
    expect(mixed.exitCode).toBe(1);
    expect(mixed.err).toMatch(/cannot be combined with --receptionist/);
    expect(existsSync(join(home, PAIRING_FILE))).toBe(false);

    const plain = await pair(home);
    expect(plain.out).not.toMatch(/install-wide/);
    const plainBody = (await exchange(server, { code: plain.code, device: 'Plain' })).json() as Record<string, unknown>;
    expect(plainBody.install).toBeUndefined();

    const whole = await pair(home, '--whole-install');
    expect(whole.out).toMatch(/install-wide views, such as the desk backlog/);
    const wholeBody = (await exchange(server, { code: whole.code, device: 'Whole' })).json() as Record<string, unknown>;
    expect(wholeBody.install).toBe(true);

    expect(listUiSessions(home as HomePath).map((s) => [s.device, s.install])).toEqual([
      ['Plain', false],
      ['Whole', true],
    ]);
  });
});
