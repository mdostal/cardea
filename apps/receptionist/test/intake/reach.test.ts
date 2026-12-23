// S16-09 (PANT-3289): the interview runs inside the conversation host, so what the host can reach is what an
// interviewee's words can get near. It reaches the interview itself, never its table, its drafts or an operation.
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { reachedReferences } from '../support/import-graph.js';

const src = fileURLToPath(new URL('../../src', import.meta.url));

it('the conversation host reaches the interview but not its store, its drafts or an operation', () => {
  const refs = reachedReferences(src, [join(src, 'channels', 'host.ts')]);
  const named = refs.map((ref) => `${relative(src, ref.file)} ${ref.specifier}`);
  expect(named).toContain('channels/host.ts ../intake/host.js');
  expect(named.some((one) => one.startsWith('intake/session.ts '))).toBe(true);
  const forbidden = /(?:^intake\/.* \.\/|\/intake\/)(?:store|draft)\.js$|\/(?:operations|settings)\//;
  expect(named.filter((one) => forbidden.test(one))).toEqual([]);
});
