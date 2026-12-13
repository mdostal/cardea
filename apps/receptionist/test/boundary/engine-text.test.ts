// C4.1 (c4-channel-message-contract): text channels add two feature names to the engine and nothing else.
// Platforms, the audience setting and thread sessions live in the application (src/channels/text); the
// engine stays generic (D23).
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const engineSrc = join(repoRoot, 'packages', 'conversation', 'src');

/** Words that name a text platform, the audience setting or a thread session. */
const FORBIDDEN: readonly { what: string; pattern: RegExp }[] = [
  { what: 'platform', pattern: /\b(slack|telegram|discord|whatsapp|imessage|mattermost|messenger|sms)\b/i },
  { what: 'audience', pattern: /\b(audience|operator_only|textaudience)\b/i },
  { what: 'thread session', pattern: /\b(thread[ _-]?sessions?|threadref|thread_?id|threadid)\b/i },
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(ts|tsx|mts|cts|js|json)$/.test(entry.name) ? [path] : [];
  });
}

function findings(src: string): string[] {
  return files(src).flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        FORBIDDEN.filter(({ pattern }) => pattern.test(line)).map(
          ({ what }) => `${relative(src, file)}:${index + 1} names a ${what}`,
        ),
      ),
  );
}

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

describe('engine and text channels', () => {
  it('engine gains two feature names only', () => {
    expect(findings(engineSrc)).toEqual([]);
  });

  it.each([
    ["export const platform = 'slack';\n", 'platform'],
    ["export type Who = 'operator_only' | 'guests';\n", 'audience'],
    ['export interface ThreadSession { id: string }\n', 'thread session'],
  ])('the scan finds a planted %s', (contents, what) => {
    const dir = mkdtempSync(join(tmpdir(), 'cardea-engine-text-'));
    scratch.push(dir);
    mkdirSync(join(dir, 'core'));
    writeFileSync(join(dir, 'core', 'planted.ts'), contents);
    expect(findings(dir)).toEqual([`core/planted.ts:1 names a ${what}`]);
  });
});
