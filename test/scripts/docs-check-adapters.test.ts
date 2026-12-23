// The docs-check cases of f4-adapters-doc (B4.24, B4.14, B4.35): the limits of the adapter mechanism
// stay in docs/adapters.md and the README, word for word. The script runs here so that
// `scripts/verify` fails when a statement is edited out.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/docs-check.mjs', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));
const adapters = readFileSync(join(root, 'docs', 'adapters.md'), 'utf8');
const readme = readFileSync(join(root, 'README.md'), 'utf8');

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function docsCheck(dir: string): { status: number | null; stderr: string } {
  const run = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
  return { status: run.status, stderr: run.stderr };
}

/** A copy of the two documents, changed by `edit`, in a fresh directory. */
function copyWith(edit: { adapters?: (text: string) => string; readme?: (text: string) => string }): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-docs-check-'));
  scratch.push(dir);
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'adapters.md'), (edit.adapters ?? ((text) => text))(adapters));
  writeFileSync(join(dir, 'README.md'), (edit.readme ?? ((text) => text))(readme));
  return dir;
}

/** Removes every occurrence of `phrase`, whatever its case. */
function without(phrase: string): (text: string) => string {
  const pattern = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi');
  return (text) => text.replace(pattern, '');
}

const STATEMENTS = [
  'core mounts adapter routes; the public module never sees adapters',
  'no dynamic loading',
  'lint, not a sandbox',
  'not secure erase',
  'trusted in-process code',
  'no adapters outside this repository',
  'unencrypted at rest',
  'only the channel adapter sets `assurance`, never the model',
];

const CAPABILITY_IDS = [
  'secrets',
  'memory',
  'llm',
  'stt',
  'tts',
  'channel',
  'numbers',
  'voice_runtime',
  'calendar',
  'email',
];

const README_LIMITS = ['other local users only', 'nothing is encrypted at rest', '/proc', 'docker inspect'];

const F5_SECTIONS = [
  'Settings',
  'The memory contract',
  'The swap rule',
  'Install-level `public_base_url`',
  'The guarded reader',
];

describe('docs-check: docs/adapters.md and the README Adapters section', () => {
  it('passes on the repository', () => {
    expect(docsCheck(root)).toEqual({ status: 0, stderr: '' });
  });

  it('adapters.md carries the required statements', () => {
    for (const statement of STATEMENTS) {
      const run = docsCheck(copyWith({ adapters: without(statement) }));
      expect(run.status, statement).toBe(1);
      expect(run.stderr).toContain(
        `adapters.md carries the required statements: docs/adapters.md: missing "${statement}"`,
      );
    }
  });

  it('adapters.md names the ten capability ids', () => {
    for (const id of CAPABILITY_IDS) {
      const run = docsCheck(copyWith({ adapters: without(`\`${id}\``) }));
      expect(run.status, id).toBe(1);
      expect(run.stderr).toContain(`adapters.md names the ten capability ids: docs/adapters.md: missing "\`${id}\`"`);
    }
  });

  it('every capability named in a descriptor is one of the ten', () => {
    const named = [...adapters.matchAll(/capability: ["']([^"']+)["']/g)].map((match) => match[1]);
    expect(named.length).toBeGreaterThan(0);
    for (const id of named) expect(CAPABILITY_IDS).toContain(id);
  });

  it('fails when calls or meetings is used as a capability id', () => {
    for (const plant of ['capability: "calls"', 'The adapter `meetings.example` joins a meeting.']) {
      const run = docsCheck(copyWith({ adapters: (text) => `${text}\n${plant}\n` }));
      expect(run.status, plant).toBe(1);
      expect(run.stderr).toContain('adapters.md never uses calls or meetings as a capability id');
    }
  });

  it('the README Adapters section links the document and keeps the operator limits', () => {
    for (const phrase of ['docs/adapters.md', ...README_LIMITS]) {
      const run = docsCheck(copyWith({ readme: without(phrase) }));
      expect(run.status, phrase).toBe(1);
      expect(run.stderr).toContain(
        `README has the Adapters section with the operator limits: README.md: missing "${phrase}"`,
      );
    }
  });

  it('fails when the paper phone-channel adapter loses its heading or a gap (f4-paper-calls-adapter)', () => {
    for (const phrase of ['Paper adapter: phone channel (Twilio-shaped)', 'websocket upgrade', 'raw-body access']) {
      const run = docsCheck(copyWith({ adapters: without(phrase) }));
      expect(run.status, phrase).toBe(1);
      expect(run.stderr).toContain('adapters.md has the paper phone-channel adapter and its gap list');
    }
  });

  it('adapters.md is complete', () => {
    for (const heading of F5_SECTIONS) {
      const run = docsCheck(copyWith({ adapters: without(`## ${heading}`) }));
      expect(run.status, heading).toBe(1);
      expect(run.stderr).toContain(
        `adapters.md is complete: ${heading}: docs/adapters.md: missing heading "${heading}"`,
      );
    }
  });
});
