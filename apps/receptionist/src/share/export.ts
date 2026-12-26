// Exporting an approved share (s23-export, docs/plan.md section 5.1 of cardea-s23-improve-for-others): the lesson
// file a person approved, written byte for byte as `lesson-<share id>.yaml`, and a prefilled link to the public
// repository's `lesson` issue form. A person opens the link in their own browser, signed in to their own GitHub
// account, and submits it themselves. This module makes no network call and holds no credential; the import-graph
// test (test/boundary/share-export-imports.test.ts) keeps it that way.
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { HomePath } from '../home/resolve.js';
import { LESSON_FORMAT, type Lesson, lessonFileText, parseLessonFileText } from './lesson.js';

/** Over the API, MCP and the browser a lesson file may be written only here; at the CLI it is the default. */
export const SHARE_EXPORTS_DIR = 'exports';

/**
 * The longest prefilled link made. Not verified yet against GitHub (docs/live-checks.yaml,
 * share-export-real-github); a longer link falls back to links of fewer lessons.
 */
export const ISSUE_LINK_MAX = 8000;

/** The issue form of the public repository and its body field (s23-repo-intake writes the form). */
export const ISSUE_TEMPLATE = 'lesson.yml';
export const ISSUE_LABEL = 'lesson';
export const ISSUE_FIELD = 'lesson';

/** A GitHub repository as `owner/name`: no scheme, no host, no path, no spaces. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

export const REPOSITORY_HELP =
  'A repository address is owner/name, as on GitHub (for example example-org/cardea): no https://, no host, no path.';

/** Whether `value` is an `owner/name` address. */
export function isRepository(value: string): boolean {
  const parts = value.split('/');
  if (parts.length !== 2) return false;
  const [owner, name] = parts as [string, string];
  return OWNER.test(owner) && NAME.test(name) && name !== '.' && name !== '..';
}

export const lessonFileName = (id: string) => `lesson-${id}.yaml`;

/** The title of the issue a link opens. */
export const issueTitle = (id: string, part?: { at: number; of: number }) =>
  `Lesson ${id}${part === undefined ? '' : ` (part ${part.at} of ${part.of})`}`;

/** The prefilled link to the `lesson` issue form of `repository` holding `body` as its field. */
export function issueLink(repository: string, title: string, body: string): string {
  return `https://github.com/${repository}/issues/new?template=${ISSUE_TEMPLATE}&labels=${ISSUE_LABEL}&title=${encodeURIComponent(
    title,
  )}&${ISSUE_FIELD}=${encodeURIComponent(body)}`;
}

/**
 * The links that file the approved `body`: one link with the exact bytes when it fits in `max` characters, else links
 * of at most 2 lessons, then 1, each its own lesson file with the same share id and only the approved lessons.
 */
export function issueLinks(repository: string, body: string, max = ISSUE_LINK_MAX): string[] {
  const parsed = parseLessonFileText(body);
  if (!parsed.ok) throw new Error('The approved share cannot be read back.');
  const { share_id: id, lessons } = parsed.file;
  const whole = issueLink(repository, issueTitle(id), body);
  if (whole.length <= max || lessons.length === 1) return [whole];
  let links: string[] = [];
  for (const size of [2, 1]) {
    const groups: Lesson[][] = [];
    for (let i = 0; i < lessons.length; i += size) groups.push(lessons.slice(i, i + size));
    links = groups.map((group, i) =>
      issueLink(
        repository,
        issueTitle(id, { at: i + 1, of: groups.length }),
        lessonFileText({ format: LESSON_FORMAT, share_id: id, lessons: group }),
      ),
    );
    if (links.every((link) => link.length <= max)) break;
  }
  // One lesson is capped well under the limit; should it still be over, the person sees the long link.
  return links;
}

export class ShareExportRefusal extends Error {}

/**
 * The folder the file goes into: `to` at the CLI, otherwise the install's exports folder, made 0700 when missing.
 * Over the API, MCP and the browser a folder other than exports is refused before anything is written.
 */
export function exportFolder(home: HomePath, to: string | undefined, surface: string): string {
  const exportsDir = join(home, SHARE_EXPORTS_DIR);
  if (to !== undefined && surface !== 'cli' && resolve(to) !== resolve(exportsDir))
    throw new ShareExportRefusal(
      'Over the API, MCP and the browser a lesson file goes only into the exports folder of the instance home; nothing was written.',
    );
  const folder = to === undefined ? exportsDir : resolve(to);
  if (to === undefined && !existsSync(exportsDir)) mkdirSync(exportsDir, { mode: 0o700 });
  try {
    if (!lstatSync(folder).isDirectory()) throw new Error('not a folder');
    return realpathSync(folder);
  } catch {
    throw new ShareExportRefusal('The folder to write to does not exist or is not a folder; nothing was written.');
  }
}

/** Writes `body` as `lesson-<id>.yaml` in `folder`, never over a file that exists. Returns its path. */
export function writeLessonFile(folder: string, id: string, body: string): string {
  const path = join(folder, lessonFileName(id));
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o644);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new ShareExportRefusal(`${lessonFileName(id)} already exists there; nothing was overwritten.`);
    throw new ShareExportRefusal('The lesson file could not be created; check the folder. Nothing was written.');
  }
  try {
    writeSync(fd, body, null, 'utf8');
  } finally {
    closeSync(fd);
  }
  return path;
}
