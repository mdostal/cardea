// The briefs of a receptionist's test calls (PANT-3288), kept whole in `test-calls.json` in its own
// directory. A brief holds fixed text, counts, scores and line numbers only: nothing private, no word of a
// call and no address of the tester. The newest brief is first; the oldest go when there are too many.

import { readPrivateFile, withHomeLock, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import { containedReceptionistDir, type Slug } from '../store/slug.js';
import type { TestCallBrief } from './test-call.js';

const FILE = 'test-calls.json';
export const TEST_CALLS_KEPT = 50;

interface TestCallFile {
  version: 1;
  briefs: TestCallBrief[];
}

function dirOf(home: HomePath, slug: Slug): HomePath {
  const dir = containedReceptionistDir(home, slug, { mustExist: true });
  if (!dir.ok) throw new Error(dir.reason);
  // The private file helpers take a directory and a flat name; the receptionist's own directory is one.
  return dir.dir as string as HomePath;
}

function read(dir: HomePath): TestCallBrief[] {
  const text = readPrivateFile(dir, FILE);
  if (text === undefined) return [];
  const file = JSON.parse(text) as Partial<TestCallFile>;
  if (file.version !== 1 || !Array.isArray(file.briefs)) {
    throw new Error(`${FILE} of this receptionist is not a file of test calls; move it aside.`);
  }
  return file.briefs;
}

/** The briefs, newest first. */
export function listTestCalls(home: HomePath, slug: Slug): TestCallBrief[] {
  return read(dirOf(home, slug));
}

/** Changes the briefs under the file's lock and keeps what `change` returns; its value comes back. */
export function changeTestCalls<T>(
  home: HomePath,
  slug: Slug,
  change: (briefs: TestCallBrief[]) => { briefs: TestCallBrief[]; value: T },
): T {
  const dir = dirOf(home, slug);
  return withHomeLock(dir, FILE, () => {
    const { briefs, value } = change(read(dir));
    const file: TestCallFile = { version: 1, briefs: briefs.slice(0, TEST_CALLS_KEPT) };
    writePrivateFile(dir, FILE, `${JSON.stringify(file, null, 2)}\n`);
    return value;
  });
}
