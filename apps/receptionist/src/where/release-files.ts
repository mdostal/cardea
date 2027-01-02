// The two installers of a release, as a running Cardea gets them (D263). They are not part of the program:
// each release publishes `install` and `install-server` as files of their own, and the program names the two
// it ships with by SHA-256 in `release-files.sha256`, a file of the signed release archive. So the list is
// signed with the release, and an installer is used only when it is the named file, byte for byte. This is
// how every other downloaded program is treated here (tunnel/binary.ts).
//
// Where a file is looked for, in this order:
//   1. a folder on this machine: the one beside a release archive named with CARDEA_SERVER_RELEASE, then the
//      folder of a local update feed (`update.source folder:<path>`);
//   2. the release files of the running version: <repository>/releases/download/v<version>/<name>, where the
//      repository is the one of `update.source github:<owner>/<repo>`, by default the project's own (project.ts).
// A file in a folder that is not the named one is never used. Such a folder may simply be ahead (an update feed
// that already holds the next release), so the look goes on to the next place; when no place has the named
// file, the refusal names the folder file that differed.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { releasesUrl } from '../project.js';

export const RELEASE_FILE_NAMES = ['install', 'install-server'] as const;
export type ReleaseFileName = (typeof RELEASE_FILE_NAMES)[number];

/** The list inside the program folder and the release archive: `<sha256>  <name>` per line, as `sha256sum -c` reads it. */
export const RELEASE_FILES_LIST = 'release-files.sha256';
/** Where the release files of a version are published. */
export const RELEASES_URL = releasesUrl();
/** Larger than either installer by far; a longer answer is not one of them. */
const LIMIT = 1024 * 1024;
const TIMEOUT_MS = 60_000;

export class ReleaseFileError extends Error {
  override name = 'ReleaseFileError';
}

/** The SHA-256 each release file must have, read from the text of the list. Throws when a name is missing. */
export function releaseFileSums(text: string): Record<ReleaseFileName, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (line === '') continue;
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    if (!match) throw new ReleaseFileError(`${RELEASE_FILES_LIST} has a line that is not "<sha256>  <name>".`);
    sums.set(match[2] as string, match[1] as string);
  }
  const named = {} as Record<ReleaseFileName, string>;
  for (const name of RELEASE_FILE_NAMES) {
    const sum = sums.get(name);
    if (sum === undefined) throw new ReleaseFileError(`${RELEASE_FILES_LIST} names no checksum for ${name}.`);
    named[name] = sum;
  }
  return named;
}

export interface ReleaseFileDeps {
  /** The program folder, which holds the list. */
  root: string;
  /** The running version, for the address of its release files. */
  version: string;
  /** Folders of this machine to look in first. */
  folders?: readonly string[];
  fetchImpl?: typeof fetch;
  /** The base address of the release files; default the project's own. */
  releasesUrl?: string;
}

/** The newest published release as a new server finds it: its version, and whether its signed archive is there. */
export interface PublishedRelease {
  version: string;
  archive: boolean;
}

/**
 * Which release a new server would download: where the "latest" page of the releases sends a browser, which
 * is how the server installer finds it, and whether that release has its archive and signature. Undefined
 * when no release is published. Throws a ReleaseFileError when the page cannot be reached.
 */
export async function publishedRelease(
  deps: Pick<ReleaseFileDeps, 'fetchImpl' | 'releasesUrl'> = {},
): Promise<PublishedRelease | undefined> {
  const download = deps.releasesUrl ?? RELEASES_URL;
  const latest = `${download.replace(/\/download$/, '')}/latest`;
  const head = (url: string) =>
    (deps.fetchImpl ?? fetch)(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  try {
    const page = await head(latest);
    const version = /\/tag\/v([0-9A-Za-z.+-]+)$/.exec(page.url)?.[1];
    if (version === undefined) {
      if (page.ok || page.status === 404) return undefined;
      throw new ReleaseFileError(`${latest} answered ${page.status}, so the newest release could not be seen.`);
    }
    const name = `${download}/v${version}/cardea-${version}.tar.gz`;
    const [archive, signature] = await Promise.all([head(name), head(`${name}.sig`)]);
    return { version, archive: archive.ok && signature.ok };
  } catch (error) {
    if (error instanceof ReleaseFileError) throw error;
    throw new ReleaseFileError(`${latest} could not be reached, so the newest release could not be seen.`);
  }
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The bytes of a release file of this version, checked against the list. Throws a ReleaseFileError otherwise. */
export async function releaseFile(name: ReleaseFileName, deps: ReleaseFileDeps): Promise<Uint8Array> {
  let list: string;
  try {
    list = await readFile(join(deps.root, RELEASE_FILES_LIST), 'utf8');
  } catch {
    throw new ReleaseFileError(
      `This Cardea has no ${RELEASE_FILES_LIST}, the list that names its installers, so ${name} cannot be checked and is not used.`,
    );
  }
  const want = releaseFileSums(list)[name];
  const refuse = (where: string) =>
    new ReleaseFileError(
      `${where} is not the ${name} of Cardea ${deps.version}: its SHA-256 differs from the one this release names. It was not used.`,
    );

  let differed: string | undefined;
  for (const folder of deps.folders ?? []) {
    let bytes: Uint8Array;
    try {
      bytes = await readFile(join(folder, name));
    } catch {
      continue;
    }
    if (sha256(bytes) === want) return bytes;
    differed ??= join(folder, name);
  }
  /** What is said when no place had the named file and a folder held another one under its name. */
  const orDiffered = (error: ReleaseFileError) => (differed === undefined ? error : refuse(differed));

  const url = `${deps.releasesUrl ?? RELEASES_URL}/v${deps.version}/${name}`;
  let response: Response;
  const unreachable = new ReleaseFileError(
    `Could not download ${url}. Put the ${name} file of release ${deps.version} into the folder of your release archive or update feed, or try again.`,
  );
  let bytes: Uint8Array;
  try {
    response = await (deps.fetchImpl ?? fetch)(url, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      throw orDiffered(
        new ReleaseFileError(
          `${url} answered ${response.status}: release ${deps.version} has no ${name} file there. Put that file into the folder of your release archive or update feed.`,
        ),
      );
    }
    // Read to the limit and no further: a longer answer is not an installer, whatever it says its length is.
    bytes = await bodyUpTo(response, LIMIT);
  } catch (error) {
    if (error instanceof ReleaseFileError) throw error;
    if (error instanceof TooLong) throw refuse(url);
    // The connection failed, before or during the answer.
    throw orDiffered(unreachable);
  }
  if (sha256(bytes) !== want) throw refuse(url);
  return bytes;
}

class TooLong extends Error {}

/** The body of an answer, or TooLong once it passes `limit` bytes; the rest is not read. */
async function bodyUpTo(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new TooLong();
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}
