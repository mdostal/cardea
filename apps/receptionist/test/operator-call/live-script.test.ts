// PANT-3665: scripts/live-operator-call.mjs against a stand-in `cardea`. It must ring only when told to, judge how
// the call went, and print neither a word said nor a number.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, '../../../../scripts/live-operator-call.mjs');
let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function probe(end: { state: string; lines: [string, string][] }, args: string[], refused: string | null = null) {
  dir = mkdtempSync(join(tmpdir(), 'cardea-live-operator-'));
  const log = join(dir, 'service.log');
  const rang = join(dir, 'rang');
  const bin = join(dir, 'cardea');
  writeFileSync(log, '{"msg":"before"}\n');
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('node:fs');
const [, what] = process.argv.slice(2);
const rang = fs.existsSync(${JSON.stringify(rang)});
const lines = ${JSON.stringify(end.lines)};
if (what === 'start') {
  fs.writeFileSync(${JSON.stringify(rang)}, '');
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ post: 'operator', fields: 'CallUUID From To', fromLine: true, msg: 'Plivo post about a call to the operator' }) + '\\n');
  console.log(JSON.stringify({ call: 'c1', state: 'ringing' }));
} else if (what === 'update') {
  console.log(JSON.stringify({ set_at: 'now' }));
} else {
  console.log(JSON.stringify({
    phone_confirmed: true, refused_now: ${JSON.stringify(refused)}, update_set_at: 'now',
    calls: rang ? [{ call: 'c1', state: ${JSON.stringify(end.state)}, seconds: 90, machine: false, follow_ups: [] }] : [],
    transcript: rang ? lines.map(([who, text]) => ({ who, text })) : [],
  }));
}
`,
  );
  chmodSync(bin, 0o755);
  const run = spawnSync(process.execPath, [SCRIPT, '--cardea', bin, '--log', log, ...args], { encoding: 'utf8' });
  return { ...run, rang: existsSync(rang), log: readFileSync(log, 'utf8') };
}

const TALK: [string, string][] = [
  ['assistant', 'Thank you. The example is done.'],
  ['operator', 'What is stuck?'],
  ['assistant', 'Nothing.'],
  ['operator', 'And the price?'],
  ['assistant', 'That is not in the update I have.'],
];

it('rings nobody unless it is told to', () => {
  const run = probe({ state: 'done', lines: TALK }, []);
  expect(run.status, run.stderr).toBe(0);
  expect(run.rang).toBe(false);
  expect(run.stdout).toContain('nothing rang');
});

it('says why Cardea would refuse, and does not ask', () => {
  const run = probe({ state: 'done', lines: TALK }, ['--place-the-call'], 'Not now.');
  expect(run.status).toBe(1);
  expect(run.stdout).toContain('Not now.');
  expect(run.rang).toBe(false);
});

it('passes a talk both ways and prints a record without the words', () => {
  const run = probe({ state: 'done', lines: TALK }, ['--place-the-call']);
  expect(run.status, run.stdout + run.stderr).toBe(0);
  expect(run.stdout).toContain('PASS answered');
  expect(run.stdout).toContain('CallUUID From To');
  for (const [, text] of TALK) expect(run.stdout).not.toContain(text);
});

it('fails a voicemail that nobody noticed to be one', () => {
  const run = probe({ state: 'done', lines: TALK.slice(0, 1) }, ['--place-the-call', '--case', 'voicemail']);
  expect(run.status).toBe(1);
  expect(run.stdout).toContain('nothing says a machine answered');
});
