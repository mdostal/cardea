// PANT-4274: the same answers in a process that has run for a while. Once Node holds 16 MB of machine code, V8 compiles
// patterns differently and gets `(?i:...)` wrong next to a lookbehind: every invented tie was let through. So the rule
// is tried in a process of its own that was filled up first, and no source may use that form.
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const module = new URL('../../src/screening/invented-ties.ts', import.meta.url).href;

const SCRIPT = `
import v8 from 'node:v8';
const { tieHold, withoutInventedTies } = await import(${JSON.stringify(module)});
const megabytes = () => v8.getHeapStatistics().total_heap_size_executable / 2 ** 20;
const kept = [];
const word = () => Math.random().toString(36).slice(2);
const until = Date.now() + 60_000;
while (megabytes() < 18 && Date.now() < until) {
  const pattern = new RegExp(Array.from({ length: 150 }, word).join('|'));
  for (const text of ['aaaa', 'bbbb', 'cccc']) pattern.test(text);
  kept.push(pattern);
}
const known = { own: ['Example Studio'] };
const cut = ['We are not part of Dorset Security.', 'EXAMPLE STUDIO is owned by Dorset Security.', "I don't work for Dorset Security."];
const left = ['We are part of the team.', 'We work with Shopify stores.'];
console.log(JSON.stringify({
  filled: megabytes() >= 16,
  cut: cut.map((text) => withoutInventedTies(text, ['hello'], known)),
  left: left.map((text) => withoutInventedTies(text, ['hello'], known)),
  live: tieHold(cut[0], ['hello'], known, true),
  waits: tieHold('Got it. We are not part of', ['hello'], known),
}));
`;

it('cuts invented ties in a process that holds much machine code', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', SCRIPT],
    { cwd: root },
  );
  expect(JSON.parse(stdout)).toEqual({
    filled: true,
    cut: ['', '', ''],
    left: ['We are part of the team.', 'We work with Shopify stores.'],
    live: 'cut',
    waits: 'Got it. '.length,
  });
});

it('no source switches the case inside a pattern', () => {
  const used: string[] = [];
  const look = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!/^(?:node_modules|dist.*|build)$/.test(entry.name)) look(path);
      } else if (/\.(?:[cm]?[jt]s|tsx)$/.test(entry.name)) {
        readFileSync(path, 'utf8')
          .split('\n')
          .forEach((line, at) => {
            if (/\(\?[ims]*-?[ims]+:/.test(line) && !/^\s*(?:\*|\/\/)/.test(line)) used.push(`${path}:${at + 1}`);
          });
      }
    }
  };
  for (const folder of ['apps/receptionist/src', 'apps/operator-ui/src', 'packages', 'scripts'])
    look(join(root, folder));
  expect(used).toEqual([]);
});
