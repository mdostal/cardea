import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { isInitialised } from '../../src/core/init.js';
import type { HomePath } from '../../src/home/resolve.js';
import { freePort } from '../support/free-port.js';
import { testHomeRoot } from '../support/test-home.js';

it('built setup browser --home prepares only the requested install', async () => {
  const root = testHomeRoot();
  const given = join(root, 'given') as HomePath;
  const data = join(root, 'data');
  const entry = fileURLToPath(new URL('../../dist/cli/main.js', import.meta.url));
  // Simulate a terminal only in this child. Keep the pairing code out of test logs.
  const tty = 'data:text/javascript,process.stdin.isTTY=true;process.stdout.isTTY=true';
  const child = spawn(process.execPath, ['--import', tty, entry, 'setup', 'browser', '--home', given], {
    env: { HOME: root, XDG_DATA_HOME: data, CARDEA_PORT: String(await freePort()) },
    // Only catches a hang: as a real install it waits for the disk, which a busy one makes slow.
    timeout: 110_000,
    killSignal: 'SIGKILL',
  });
  let output = '';
  let errors = '';
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  child.stdout.on('data', (chunk) => {
    output += chunk;
    if (output.includes('/ui/start')) child.kill('SIGTERM');
  });
  const [code] = await once(child, 'close');
  expect(code, errors).toBe(0);
  expect(output.includes('/ui/start')).toBe(true);
  // The service's log goes to a file in the home, never above the address (PANT-3410).
  expect(output.slice(0, output.indexOf('/ui/start'))).not.toMatch(/^\{/m);
  expect(existsSync(join(given, 'setup-browser.log'))).toBe(true);
  expect(isInitialised(given)).toBe(true);
  expect(existsSync(join(data, 'cardea'))).toBe(false);
});
