// The installers of a release are files of their own (D263). A running Cardea uses one only when it is the file
// its own signed release names, wherever it came from: a folder of this machine or the release's download.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  publishedRelease,
  RELEASE_FILES_LIST,
  ReleaseFileError,
  releaseFile,
  releaseFileSums,
} from '../../src/where/release-files.js';

const INSTALL = '#!/usr/bin/env bash\n# install (test)\n';
const SERVER = '#!/usr/bin/env bash\n# install-server (test)\n';
const hex = (text: string) => createHash('sha256').update(text).digest('hex');
const LIST = `${hex(INSTALL)}  install\n${hex(SERVER)}  install-server\n`;
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();

function program(list: string | null = LIST) {
  const root = mkdtempSync(join(tmpdir(), 'cardea-release-files-'));
  if (list !== null) writeFileSync(join(root, RELEASE_FILES_LIST), list);
  return root;
}
function folder(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-release-folder-'));
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}
/** A stand-in for the release's download: records each address and serves `files` by their last path part. */
function downloads(files: Record<string, string>, status = 200) {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    const body = files[url.slice(url.lastIndexOf('/') + 1)];
    return body === undefined ? new Response('no', { status: 404 }) : new Response(body, { status });
  }) as typeof fetch;
  return { asked, fetchImpl };
}
const never = (async () => {
  throw new Error('nothing may be downloaded here');
}) as unknown as typeof fetch;

describe('the list of release files', () => {
  it('reads one checksum per installer and refuses a list that is short or malformed', () => {
    expect(releaseFileSums(LIST)).toEqual({ install: hex(INSTALL), 'install-server': hex(SERVER) });
    expect(() => releaseFileSums(`${hex(INSTALL)}  install\n`)).toThrow('names no checksum for install-server');
    expect(() => releaseFileSums(`${LIST}# a comment\n`)).toThrow('has a line that is not');
    expect(() => releaseFileSums(`abc  install\n${hex(SERVER)}  install-server\n`)).toThrow(ReleaseFileError);
  });
});

describe('a release file', () => {
  it('comes from a folder of this machine when it is the named file, and nothing is downloaded', async () => {
    const feed = folder({ 'install-server': SERVER, install: INSTALL });
    const deps = { root: program(), version: '9.9.9', folders: [folder({}), feed], fetchImpl: never };
    expect(text(await releaseFile('install-server', deps))).toBe(SERVER);
    expect(text(await releaseFile('install', deps))).toBe(INSTALL);
  });

  it('is never taken from a folder when the file there is not the named one; the look goes on to the release page', async () => {
    // A feed may already hold the next release. Its file is passed over, never used.
    const feed = folder({ 'install-server': `${SERVER}echo more\n` });
    const web = downloads({ 'install-server': SERVER });
    const deps = { root: program(), version: '9.9.9', folders: [feed] };
    expect(text(await releaseFile('install-server', { ...deps, fetchImpl: web.fetchImpl }))).toBe(SERVER);
    expect(web.asked).toEqual(['https://github.com/mdostal/cardea/releases/download/v9.9.9/install-server']);

    // No place has the named file: the refusal names the folder file that differed, whatever the page said.
    const differs =
      /release-folder-\w+\/install-server is not the install-server of Cardea 9\.9\.9: its SHA-256 differs.*It was not used\./;
    await expect(releaseFile('install-server', { ...deps, fetchImpl: downloads({}).fetchImpl })).rejects.toThrow(
      differs,
    );
    await expect(releaseFile('install-server', { ...deps, fetchImpl: never })).rejects.toThrow(differs);
    // The page has another file too: that one is named, since it is what was tried last.
    await expect(
      releaseFile('install-server', { ...deps, fetchImpl: downloads({ 'install-server': 'a third\n' }).fetchImpl }),
    ).rejects.toThrow(/releases\/download\/v9\.9\.9\/install-server is not the install-server of Cardea 9\.9\.9/);
  });

  it('is downloaded from the release files of the running version when no folder has it', async () => {
    const web = downloads({ 'install-server': SERVER });
    const got = await releaseFile('install-server', { root: program(), version: '9.9.9', fetchImpl: web.fetchImpl });
    expect(text(got)).toBe(SERVER);
    expect(web.asked).toEqual(['https://github.com/mdostal/cardea/releases/download/v9.9.9/install-server']);
  });

  it('is refused when the download is not the named file, is missing, or cannot be reached', async () => {
    const deps = { root: program(), version: '9.9.9' };
    const wrong = downloads({ 'install-server': 'something else\n' });
    await expect(releaseFile('install-server', { ...deps, fetchImpl: wrong.fetchImpl })).rejects.toThrow(
      /releases\/download\/v9\.9\.9\/install-server is not the install-server of Cardea 9\.9\.9/,
    );
    const none = downloads({});
    await expect(releaseFile('install', { ...deps, fetchImpl: none.fetchImpl })).rejects.toThrow(
      /answered 404: release 9\.9\.9 has no install file there/,
    );
    await expect(releaseFile('install', { ...deps, fetchImpl: never })).rejects.toThrow(/Could not download/);
  });

  it('is refused when the answer breaks off or is longer than an installer can be', async () => {
    const deps = { root: program(), version: '9.9.9' };
    const broken = (async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(SERVER.slice(0, 10)));
            controller.error(new Error('connection reset'));
          },
        }),
      )) as unknown as typeof fetch;
    await expect(releaseFile('install-server', { ...deps, fetchImpl: broken })).rejects.toThrow(ReleaseFileError);
    await expect(releaseFile('install-server', { ...deps, fetchImpl: broken })).rejects.toThrow(/Could not download/);

    let read = 0;
    const endless = (async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            read += 1;
            controller.enqueue(new Uint8Array(256 * 1024));
          },
        }),
      )) as unknown as typeof fetch;
    await expect(releaseFile('install-server', { ...deps, fetchImpl: endless })).rejects.toThrow(/It was not used\./);
    // Stopped soon after the limit of one megabyte, not read to an end that never comes.
    expect(read).toBeLessThan(12);
  });

  it('is never used when the program has no list to check it against', async () => {
    const feed = folder({ 'install-server': SERVER });
    await expect(
      releaseFile('install-server', { root: program(null), version: '9.9.9', folders: [feed], fetchImpl: never }),
    ).rejects.toThrow(/has no release-files\.sha256.*is not used/);
  });
});

describe('the newest published release, as a new server finds it (PANT-4975)', () => {
  const BASE = 'https://releases.example/cardea/releases';
  /** A stand-in for the releases page: `latest` is where the "latest" address ends up; `has` are the files there. */
  function page(latest: string | number, has: readonly string[] = []) {
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      asked.push(`${init?.method} ${url}`);
      if (url === `${BASE}/latest`) {
        if (typeof latest === 'number') return { ok: false, status: latest, url } as Response;
        return { ok: true, status: 200, url: `${BASE}${latest}` } as Response;
      }
      const ok = has.includes(url.slice(url.lastIndexOf('/') + 1));
      return { ok, status: ok ? 200 : 404, url } as Response;
    }) as typeof fetch;
    return { asked, deps: { fetchImpl, releasesUrl: `${BASE}/download` } };
  }

  it('reads the version from where the latest page sends a browser, and asks only for headers', async () => {
    const p = page('/tag/v0.1.0', ['cardea-0.1.0.tar.gz', 'cardea-0.1.0.tar.gz.sig']);
    expect(await publishedRelease(p.deps)).toEqual({ version: '0.1.0', archive: true });
    expect(p.asked).toEqual([
      `HEAD ${BASE}/latest`,
      `HEAD ${BASE}/download/v0.1.0/cardea-0.1.0.tar.gz`,
      `HEAD ${BASE}/download/v0.1.0/cardea-0.1.0.tar.gz.sig`,
    ]);
  });
  it('says when the newest release has no signed archive: the archive alone, or the signature alone, is not one', async () => {
    expect(await publishedRelease(page('/tag/v0.1.3', ['install', 'install-server']).deps)).toEqual({
      version: '0.1.3',
      archive: false,
    });
    expect((await publishedRelease(page('/tag/v0.1.3', ['cardea-0.1.3.tar.gz']).deps))?.archive).toBe(false);
    expect((await publishedRelease(page('/tag/v0.1.3', ['cardea-0.1.3.tar.gz.sig']).deps))?.archive).toBe(false);
  });
  it('finds no release where none is published, and says so when the page cannot be read', async () => {
    // With no release the "latest" address ends at the list of releases, or is not found.
    expect(await publishedRelease(page('').deps)).toBeUndefined();
    expect(await publishedRelease(page(404).deps)).toBeUndefined();
    await expect(publishedRelease(page(503).deps)).rejects.toThrow(
      new ReleaseFileError(`${BASE}/latest answered 503, so the newest release could not be seen.`),
    );
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await expect(publishedRelease({ fetchImpl: down, releasesUrl: `${BASE}/download` })).rejects.toThrow(
      `${BASE}/latest could not be reached, so the newest release could not be seen.`,
    );
  });
});
