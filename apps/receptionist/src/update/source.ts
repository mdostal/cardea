// Where releases come from (PANT-3318): one setting, `update.source`.
//
//   github:<owner>/<repo>   the repository's releases (one per tag vX.Y.Z), the default. The archive
//                           and its signature are release assets named cardea-<version>.tar.gz and
//                           cardea-<version>.tar.gz.sig. A private repository is read with a read-only
//                           token typed at the terminal (`cardea update source`), never printed.
//   folder:<absolute path>  a folder holding the same two files per release: a local mirror, a USB
//                           stick, or the fake source of the tests.
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { Secret } from '@cardea/conversation';
import { compareVersions, isVersion, versionOfTag } from './version.js';

export const DEFAULT_UPDATE_SOURCE = 'github:mdostal/cardea';

const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const ARCHIVE = /^cardea-(.+)\.tar\.gz$/;

export class UpdateSourceError extends Error {
  override name = 'UpdateSourceError';
}

export type SourceSpec = { kind: 'github'; repo: string } | { kind: 'folder'; path: string };

/** Parses and checks an `update.source` value; throws an UpdateSourceError naming the rule. */
export function parseSource(value: string): SourceSpec {
  const trimmed = value.trim();
  if (trimmed.startsWith('github:')) {
    const repo = trimmed.slice('github:'.length);
    if (!GITHUB_REPO.test(repo)) throw new UpdateSourceError('update.source github:<owner>/<repo> names no repository');
    return { kind: 'github', repo };
  }
  if (trimmed.startsWith('folder:')) {
    const path = trimmed.slice('folder:'.length);
    if (!isAbsolute(path) || path.includes('\0')) {
      throw new UpdateSourceError('update.source folder:<path> needs an absolute folder path');
    }
    return { kind: 'folder', path };
  }
  throw new UpdateSourceError('update.source must be github:<owner>/<repo> or folder:<absolute path>');
}

/** The file names of one release. */
export function releaseFiles(version: string): { archive: string; signature: string } {
  return { archive: `cardea-${version}.tar.gz`, signature: `cardea-${version}.tar.gz.sig` };
}

/** The newest release a source offers; the archive is downloaded only when asked for. */
export interface ReleaseDetails {
  summary: string;
  kind: 'easy' | 'breaking';
  warnings: string[];
  confirmation?: string;
}

export interface Release {
  details?: ReleaseDetails;
  enabled?: () => boolean;
  version: string;
  /** The source archive and its signature (undefined when the release has none). */
  download(): Promise<{ archive: Uint8Array; signature: Uint8Array | undefined }>;
}

export interface ReleaseSource {
  /** What the source is, for messages: never a credential. */
  readonly label: string;
  /** The newest release, or undefined when it has none. */
  latest(): Promise<Release | undefined>;
}

/** A folder of `cardea-<version>.tar.gz` files with their `.sig` files. */
export function folderSource(path: string): ReleaseSource {
  return {
    label: `folder:${path}`,
    async latest() {
      let names: string[];
      try {
        names = readdirSync(path);
      } catch {
        throw new UpdateSourceError(`the release folder ${path} cannot be read`);
      }
      const versions = names
        .map((name) => ARCHIVE.exec(name)?.[1])
        .filter((v): v is string => v !== undefined && isVersion(v))
        .sort(compareVersions);
      const version = versions.at(-1);
      if (version === undefined) return undefined;
      const files = releaseFiles(version);
      return {
        version,
        async download() {
          const archive = readFileSync(join(path, files.archive));
          let signature: Uint8Array | undefined;
          try {
            signature = readFileSync(join(path, files.signature));
          } catch {
            signature = undefined;
          }
          return { archive, signature };
        },
      };
    },
  };
}

interface GithubAsset {
  name: string;
  url: string;
}

const LIMIT = 50 * 1024 * 1024;

/** The latest release of a GitHub repository, read with an optional read-only token. */
export function githubSource(
  repo: string,
  opts: { token?: Secret; fetchImpl?: typeof fetch; api?: string } = {},
): ReleaseSource {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const api = opts.api ?? 'https://api.github.com';
  const headers = (accept: string): Record<string, string> => ({
    accept,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'cardea-update',
    ...(opts.token === undefined ? {} : { authorization: `Bearer ${opts.token.reveal()}` }),
  });
  const get = async (url: string, accept: string): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchImpl(url, { headers: headers(accept), signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new UpdateSourceError(`github:${repo} could not be reached`);
    }
    if (response.status === 404) {
      throw new UpdateSourceError(
        `github:${repo} has no published release${opts.token === undefined ? ', or it is private: run cardea update source to type a read-only token' : ''}`,
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new UpdateSourceError(
        `github:${repo} refused the request (HTTP ${response.status}); check the read-only token`,
      );
    }
    if (!response.ok) throw new UpdateSourceError(`github:${repo} answered HTTP ${response.status}`);
    return response;
  };
  const bytes = async (asset: GithubAsset): Promise<Uint8Array> => {
    const body = new Uint8Array(await (await get(asset.url, 'application/octet-stream')).arrayBuffer());
    if (body.length > LIMIT) throw new UpdateSourceError(`${asset.name} is larger than ${LIMIT} bytes`);
    return body;
  };
  return {
    label: `github:${repo}`,
    async latest() {
      const release = (await (
        await get(`${api}/repos/${repo}/releases/latest`, 'application/vnd.github+json')
      ).json()) as {
        tag_name?: unknown;
        assets?: unknown;
      };
      const version = typeof release.tag_name === 'string' ? versionOfTag(release.tag_name) : undefined;
      if (version === undefined) return undefined;
      const assets = (Array.isArray(release.assets) ? release.assets : []).filter(
        (a): a is GithubAsset =>
          typeof (a as GithubAsset)?.name === 'string' && typeof (a as GithubAsset)?.url === 'string',
      );
      const files = releaseFiles(version);
      const archive = assets.find((a) => a.name === files.archive);
      const signature = assets.find((a) => a.name === files.signature);
      return {
        version,
        async download() {
          if (archive === undefined) throw new UpdateSourceError(`release ${version} has no ${files.archive}`);
          return {
            archive: await bytes(archive),
            signature: signature === undefined ? undefined : await bytes(signature),
          };
        },
      };
    },
  };
}
