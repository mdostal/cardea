// `cardea update send` (PANT-3687): a signed release of a folder here reaches the release folder of a
// server whose update source is a folder, over a fake SSH that runs each command on this machine with
// HOME set to a temporary "server" (no real host is reached). Proves that the server's next update
// installs what was sent by the normal path, that an unsigned or damaged release is refused with the
// server's folder left as it was, that a newer release there is never replaced, and that a server that
// cannot be reached is named in plain words.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyUpdate } from '../../src/update/engine.js';
import { SendError, sendRelease } from '../../src/update/send.js';
import { folderSource, releaseFiles } from '../../src/update/source.js';
import { shellTarget } from '../../src/update/target.js';
import { signedMessage } from '../../src/update/verify.js';
import { type HostShell, localShell, SSH_CONNECT_FAILED } from '../../src/where/host.js';
import { REMOTE_BASE } from '../../src/where/move.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const trusted = generateKeyPairSync('ed25519');
const stranger = generateKeyPairSync('ed25519');

/** Writes release `version` into `folder`, signed by `key` (or unsigned), optionally damaged after signing. */
function publish(folder: string, version: string, opts: { key?: KeyObject | null; tamper?: boolean } = {}): void {
  const stage = tmp('cardea-release-');
  writeFileSync(join(stage, 'VERSION'), `${version}\n`);
  writeFileSync(join(stage, 'migrate.sh'), 'echo "schema 2" > "$1/instance.db"\n');
  const files = releaseFiles(version);
  const archivePath = join(folder, files.archive);
  execFileSync('tar', ['-czf', archivePath, '-C', stage, '.']);
  const archive = readFileSync(archivePath);
  if (opts.key !== null) {
    const signature = sign(null, signedMessage(version, archive), opts.key ?? trusted.privateKey);
    writeFileSync(join(folder, files.signature), signature.toString('base64'));
  }
  if (opts.tamper === true) writeFileSync(archivePath, Buffer.concat([archive, Buffer.from('extra')]));
}

interface Server {
  home: string;
  base: string;
  folder: string;
  shell: HostShell;
  /** What its `cardea update check --json` answers. */
  view(view: { running: string; source: string; mode?: string }): void;
  /** Makes its `cardea update check` fail with this text on stderr. */
  fail(text: string): void;
  /** The names in its release folder, hidden ones included; [] when there is none. */
  listing(): string[];
}

/**
 * A server set up by cardea where move: an install of 1.0.0 under `$HOME/.local/share/cardea` that
 * trusts `keys`, and a release folder. Its shell runs commands here with HOME set to the server.
 */
function server(opts: { keys?: KeyObject[]; running?: string; mode?: string } = {}): Server {
  const home = tmp('cardea-server-');
  const base = join(home, REMOTE_BASE);
  const folder = join(home, 'releases');
  mkdirSync(join(base, 'bin'), { recursive: true });
  mkdirSync(join(base, 'app', 'release-keys'), { recursive: true });
  mkdirSync(join(base, 'home'));
  writeFileSync(join(base, 'app', 'VERSION'), `${opts.running ?? '1.0.0'}\n`);
  writeFileSync(join(base, 'home', 'instance.db'), 'schema 1\n');
  (opts.keys ?? [trusted.publicKey]).forEach((key, i) => {
    writeFileSync(join(base, 'app', 'release-keys', `key${i}.pem`), key.export({ type: 'spki', format: 'pem' }));
  });
  writeFileSync(
    join(base, 'bin', 'cardea'),
    [
      '#!/bin/sh',
      'if [ -f "$HOME/check.err" ]; then cat "$HOME/check.err" >&2; exit 1; fi',
      'cat "$HOME/check.json"',
    ].join('\n'),
  );
  chmodSync(join(base, 'bin', 'cardea'), 0o755);
  const view: Server['view'] = (v) =>
    writeFileSync(join(home, 'check.json'), JSON.stringify({ where: 'this machine', latest: null, newer: false, mode: 'off', ...v }));
  view({ running: opts.running ?? '1.0.0', source: `folder:${folder}`, mode: opts.mode ?? 'auto' });
  const local = localShell({ ...process.env, HOME: home });
  return {
    home,
    base,
    folder,
    shell: { where: 'server.example.org', run: (argv, o) => local.run(argv, o) },
    view,
    fail: (text) => writeFileSync(join(home, 'check.err'), `error: ${text}\n`),
    listing: () => (existsSync(folder) ? readdirSync(folder).sort() : []),
  };
}

/** A folder here holding release `version`, as scripts/release-sign.mjs writes it. */
function here(version = '1.1.0', opts: { key?: KeyObject | null; tamper?: boolean } = {}): string {
  const folder = tmp('cardea-dist-release-');
  publish(folder, version, opts);
  return folder;
}

const keys = [trusted.publicKey];

describe('sending a release to a server', () => {
  it('puts a signed release in the server folder, and the next update there installs it', async () => {
    const s = server();
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result).toMatchObject({ outcome: 'sent', host: 'server.example.org', folder: s.folder, version: '1.1.0' });
    expect(result.lines.join('\n')).toContain('checks out on server.example.org');
    expect(result.lines.join('\n')).toContain('installs it at its next hourly check');
    expect(s.listing()).toEqual(['cardea-1.1.0.tar.gz', 'cardea-1.1.0.tar.gz.sig']);

    // What the server's timer runs: its own folder source, its own keys, its own install.
    let events: string[] = [];
    const target = shellTarget({
      shell: localShell(),
      base: s.base,
      home: 'home',
      build: '[ -f app.new/VERSION ]',
      migrate: 'sh app/migrate.sh "$h"',
      stop: 'echo stop >> "$b/events"',
      start: 'echo "start $(cat app/VERSION)" >> "$b/events"',
      healthy: async () => true,
      answers: async () => true,
    });
    const applied = await applyUpdate({
      current: '1.0.0',
      source: folderSource(s.folder),
      keys,
      target,
      quiet: async () => ({ quiet: true }),
      live: async () => ({ quiet: true }),
    });
    expect(applied.outcome).toBe('updated');
    expect(readFileSync(join(s.base, 'app', 'VERSION'), 'utf8').trim()).toBe('1.1.0');
    events = readFileSync(join(s.base, 'events'), 'utf8').trim().split('\n');
    expect(events).toEqual(['stop', 'start 1.1.0']);
  });

  it('says how to install it when the server does not update itself', async () => {
    const s = server({ mode: 'notify' });
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result.outcome).toBe('sent');
    expect(result.lines.at(-1)).toContain('cardea update apply --host server.example.org');
  });

  it('makes the release folder when the server has none yet', async () => {
    const s = server();
    s.fail(`the release folder ${s.folder} cannot be read`);
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result.outcome).toBe('sent');
    expect(s.listing()).toEqual(['cardea-1.1.0.tar.gz', 'cardea-1.1.0.tar.gz.sig']);
  });

  it('sends nothing twice', async () => {
    const s = server();
    const from = here();
    expect((await sendRelease({ shell: s.shell, from, keys })).outcome).toBe('sent');
    expect((await sendRelease({ shell: s.shell, from, keys })).outcome).toBe('already_there');
    expect(s.listing()).toEqual(['cardea-1.1.0.tar.gz', 'cardea-1.1.0.tar.gz.sig']);
  });
});

describe('a release that is not signed or arrives damaged', () => {
  it('refuses an unsigned release here and sends nothing', async () => {
    const s = server();
    await expect(sendRelease({ shell: s.shell, from: here('1.1.0', { key: null }), keys })).rejects.toThrow(
      'release 1.1.0 is not signed; nothing was sent',
    );
    expect(s.listing()).toEqual([]);
  });

  it('refuses a release damaged after signing, or signed by an unknown key', async () => {
    const s = server();
    await expect(sendRelease({ shell: s.shell, from: here('1.1.0', { tamper: true }), keys })).rejects.toThrow(
      'not signed by a trusted key',
    );
    await expect(
      sendRelease({ shell: s.shell, from: here('1.1.0', { key: stranger.privateKey }), keys }),
    ).rejects.toThrow('not signed by a trusted key');
    expect(s.listing()).toEqual([]);
  });

  it('refuses a release damaged on the way and leaves the folder as it was', async () => {
    const s = server();
    publish(s.folder.replace(/releases$/, ''), '0.9.0'); // unrelated file beside the folder
    mkdirSync(s.folder);
    writeFileSync(join(s.folder, 'README'), 'releases\n');
    // The link flips a byte of whatever it carries.
    const damaging: HostShell = {
      where: s.shell.where,
      run: (argv, o) => {
        if (o?.input instanceof Uint8Array && o.input.length > 200) {
          const copy = Buffer.from(o.input);
          copy[copy.length - 10] = (copy[copy.length - 10] ?? 0) ^ 0xff;
          return s.shell.run(argv, { ...o, input: copy });
        }
        return s.shell.run(argv, o);
      },
    };
    const result = await sendRelease({ shell: damaging, from: here(), keys });
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('arrived damaged');
    expect(result.lines[0]).toContain('is unchanged');
    expect(s.listing()).toEqual(['README']);
  });

  it('refuses a release the server does not trust and leaves the folder as it was', async () => {
    const s = server({ keys: [stranger.publicKey] });
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result.outcome).toBe('refused');
    expect(result.reason).toContain('refused the signature of 1.1.0 (not signed by a key the server trusts)');
    expect(s.listing()).toEqual([]);
  });
});

describe('never replacing a newer release', () => {
  it('refuses when the server folder holds a newer release', async () => {
    const s = server();
    mkdirSync(s.folder);
    publish(s.folder, '1.2.0');
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result).toMatchObject({ outcome: 'refused' });
    expect(result.reason).toContain('already holds release 1.2.0, newer than 1.1.0');
    expect(s.listing()).toEqual(['cardea-1.2.0.tar.gz', 'cardea-1.2.0.tar.gz.sig']);
  });

  it('refuses when the server runs a newer version', async () => {
    const s = server({ running: '1.3.0' });
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result.reason).toBe('server.example.org runs Cardea 1.3.0, newer than 1.1.0');
    expect(s.listing()).toEqual([]);
  });

  it('never overwrites a different file of the same name', async () => {
    const s = server();
    mkdirSync(s.folder);
    publish(s.folder, '1.1.0', { key: stranger.privateKey });
    const before = readFileSync(join(s.folder, 'cardea-1.1.0.tar.gz.sig'), 'utf8');
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result.outcome).toBe('refused');
    expect(readFileSync(join(s.folder, 'cardea-1.1.0.tar.gz.sig'), 'utf8')).toBe(before);
  });

  it('refuses a server that takes its releases from GitHub', async () => {
    const s = server();
    s.view({ running: '1.0.0', source: 'github:example/cardea' });
    const result = await sendRelease({ shell: s.shell, from: here(), keys });
    expect(result.reason).toContain('takes its releases from github:example/cardea');
    expect(result.reason).toContain('cardea update source folder:');
  });
});

describe('a server that cannot be reached', () => {
  it('says so in plain words and leaves the release here as it was', async () => {
    const from = here();
    const before = readdirSync(from).map((name) => readFileSync(join(from, name)).toString('base64'));
    const down: HostShell = {
      where: 'server.example.org',
      run: async () => ({ code: SSH_CONNECT_FAILED, stdout: '', stderr: 'ssh: connect to host: Connection refused' }),
    };
    const failure = await sendRelease({ shell: down, from, keys }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SendError);
    expect((failure as Error).message).toMatch(
      /^Could not reach server\.example\.org over SSH while asking its Cardea for its version\. Check that "ssh server\.example\.org true" works/,
    );
    expect((failure as Error).message).toContain('the release here is unchanged');
    expect(readdirSync(from).map((name) => readFileSync(join(from, name)).toString('base64'))).toEqual(before);
  });

  it('removes the unfinished copy when the connection drops part way', async () => {
    const s = server();
    let calls = 0;
    const flaky: HostShell = {
      where: s.shell.where,
      run: async (argv, o) => {
        calls += 1;
        // Lost on the signature, after the archive went over.
        if (calls === 4) return { code: SSH_CONNECT_FAILED, stdout: '', stderr: 'Connection reset' };
        return s.shell.run(argv, o);
      },
    };
    await expect(sendRelease({ shell: flaky, from: here(), keys })).rejects.toThrow(
      'Could not reach server.example.org over SSH while copying the signature',
    );
    expect(s.listing()).toEqual([]);
  });
});
