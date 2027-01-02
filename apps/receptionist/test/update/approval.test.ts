// Turning on automatic updates waits for a person at the terminal (PANT-3318, D41, D27): over the
// operator API or MCP, `update.mode auto` and a new update source only create a pending approval, and
// `--yes` does not stand in for the person. Once approved, the mode is stored and the hourly timer is
// installed. Automatic updates then never restart while a call is live. Every update operation is on
// the CLI, the API and MCP.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiPlugin } from '../../src/control/api/plugin.js';
import { createTerminalApprovals } from '../../src/control/approvals/terminal.js';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { operations } from '../../src/operations/index.js';
import { updateModeOperation } from '../../src/operations/ops/update.js';
import { PROJECT } from '../../src/project.js';
import { LINK_REMOVED } from '../../src/tunnel/port.js';
import { createUpdateServices, nodeBuildScript, type UpdateDeps } from '../../src/update/services.js';
import { shellTarget } from '../../src/update/target.js';
import { RELEASE_KEYS_DIR, signedMessage } from '../../src/update/verify.js';
import { localShell } from '../../src/where/host.js';
import { DEFAULT_SERVICE_NAMES } from '../../src/where/service.js';
import { bearer, captureLogger, TOKEN } from '../http/support.js';
import { whereHome } from '../settings/where-harness.js';
import { onCleanup } from '../store/fixtures.js';
import { fakeHost } from '../support/fake-host.js';
import { asLeftByTheChangingLink } from '../support/old-link.js';
import { HOURLY_TIMER } from '../support/service-words.js';
import { plainAnswers, request } from '../wizard/setup-support.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const UPDATE = [
  'update.check',
  'update.apply',
  'update.mode',
  'update.window',
  'update.source',
  'update.send',
  'update.quiet',
  'update.pending',
  'update.migrate',
  'update.auto',
];

/** The first home's unit file, and the files of its update check and timer. */
const FILES = {
  unit: DEFAULT_SERVICE_NAMES.files.systemd,
  check: DEFAULT_SERVICE_NAMES.timerFiles.service,
  timer: DEFAULT_SERVICE_NAMES.timerFiles.timer,
} as const;

/** A home with the update services over a fake service manager, and its API and MCP server. */
async function surfaces(deps: Partial<UpdateDeps> = {}) {
  const local = fakeHost();
  // The service the timer sits beside: the fake manager enables a unit only when one is installed.
  local.files.set(FILES.unit, '[Service]\n');
  const update = createUpdateServices({
    version: '1.0.0',
    local,
    root: tmp('cardea-app-'),
    inContainer: false,
    node: '/opt/node24/bin/node',
    cli: '/opt/cardea/app/apps/receptionist/dist/cli/main.js',
    liveCalls: async () => 0,
    ...deps,
  });
  const h = whereHome();
  await h.services.initInstance(h.home, request(plainAnswers('studio')));
  const services = { ...h.services, update };
  const ctx = { home: h.home, services };
  const approvals = createTerminalApprovals({ ...ctx, ops: operations });
  const app = createOperatorServer({
    version: 'test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
    control: createApiPlugin(operations, { ...ctx, approvals }),
  });
  await app.ready();
  onCleanup(() => app.close());
  const mcp = createMcpServer(operations, { ...ctx, approvals }, { scope: 'full' });
  onCleanup(() => mcp.close());
  const api = async (name: string, payload: Record<string, unknown>) => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: bearer(TOKEN),
      payload,
    });
    return { status: res.statusCode, body: res.json(), text: res.body };
  };
  const call = async (surface: 'api' | 'mcp', name: string, input: Record<string, unknown>) =>
    surface === 'api'
      ? (await api(name, input)).body
      : JSON.parse((await mcp.callTool(name, input)).content[0]?.text ?? '{}');
  return { h, local, update, approvals, api, call };
}

describe('turning on automatic updates', () => {
  it.each(['api', 'mcp'] as const)('over %s creates only a pending approval', async (surface) => {
    const { h, local, update, approvals, call } = await surfaces();
    const body = await call(surface, 'update.mode', { mode: 'auto' });
    const { id } = body.data.pending_approval;
    expect(await approvals.list()).toMatchObject([{ id, operation: 'update.mode' }]);
    // Nothing changed: the mode is still off and no timer was written.
    expect((await update.settings(h.home)).mode).toBe('off');
    expect([...local.files.keys()]).toEqual([FILES.unit]);

    // A person approves at the terminal: auto is stored and the hourly timer is installed and enabled.
    const result = await approvals.approve(id, 'operator');
    expect(result.ok).toBe(true);
    expect((await update.settings(h.home)).mode).toBe('auto');
    expect(local.files.get(FILES.timer)).toBe(HOURLY_TIMER);
    expect(local.files.get(FILES.check)).toContain('update auto');
    expect(local.enabled.has('cardea-update.timer')).toBe(true);
  });

  it('notify needs no approval, only its confirmation, and off removes the timer', async () => {
    const { h, local, update, api } = await surfaces();
    const unconfirmed = await api('update.mode', { mode: 'notify' });
    expect(unconfirmed.status).toBe(409);
    expect(local.files.has(FILES.timer)).toBe(false);
    const notify = await api('update.mode', {
      mode: 'notify',
      confirm: updateModeOperation.confirm?.describe({ mode: 'notify' }),
    });
    expect(notify.status).toBe(200);
    expect((await update.settings(h.home)).mode).toBe('notify');
    expect(local.files.has(FILES.timer)).toBe(true);
    const off = await api('update.mode', {
      mode: 'off',
      confirm: updateModeOperation.confirm?.describe({ mode: 'off' }),
    });
    expect(off.status).toBe(200);
    expect((await update.settings(h.home)).mode).toBe('off');
    expect(local.files.has(FILES.timer)).toBe(false);
  });

  it('--yes does not stand in for the person at the terminal', async () => {
    const { h, update } = await surfaces();
    const services = h.services as typeof h.services & { update?: typeof update };
    services.update = update;
    const scripted = await h.cli(['update', 'mode', 'auto', '--yes']);
    expect(scripted.code).not.toBe(0);
    expect(scripted.err).toContain('--yes does not apply');
    expect((await update.settings(h.home)).mode).toBe('off');
  });

  it('the services refuse auto unless a person confirmed it at the terminal', async () => {
    const { h, update } = await surfaces();
    await expect(update.setMode(h.home, 'auto', { actor: 'operator', via: 'api' })).rejects.toThrow(
      /approves it at the terminal/,
    );
    await expect(update.setMode(h.home, 'auto', { actor: 'operator', via: 'cli' })).rejects.toThrow(
      /approves it at the terminal/,
    );
    expect((await update.settings(h.home)).mode).toBe('off');
  });
});

describe('the update source', () => {
  it('over the API waits for approval, and the token never shows', async () => {
    const seen: string[] = [];
    // A private repository's releases, behind the read-only token; never the network.
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      seen.push(String((init?.headers as Record<string, string>)?.authorization ?? ''));
      return new Response(JSON.stringify({ tag_name: 'v1.2.0', assets: [] }), { status: 200 });
    }) as typeof fetch;
    const { h, update, approvals, api } = await surfaces({ fetchImpl });
    const asked = await api('update.source', { source: 'github:example/cardea' });
    expect(asked.status).toBe(202);
    expect((await update.settings(h.home)).source).toBe('github:mdostal/cardea');
    // A token cannot be passed as input: it is typed at the terminal only.
    const smuggled = await api('update.source', { source: 'github:example/cardea', TOKEN: 'ghp_sample' });
    expect(smuggled.status).toBe(400);

    const token = 'ghp_readonly_sample_token';
    const result = await approvals.approve(asked.body.data.pending_approval.id, 'operator', {
      secrets: new Map([['TOKEN', Secret.of(token)]]),
    });
    expect(result.ok).toBe(true);
    const settings = await update.settings(h.home);
    expect(settings).toMatchObject({ source: 'github:example/cardea', tokenStored: true });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(JSON.stringify(settings)).not.toContain(token);
    const checked = await api('update.check', {});
    expect(checked.status).toBe(200);
    expect(checked.body.data).toMatchObject({ running: '1.0.0', latest: '1.2.0', newer: true });
    expect(checked.text).not.toContain(token);
    expect(seen).toEqual([`Bearer ${token}`]);
  });
});

const person = { actor: 'operator' as const, via: 'cli' as const, confirmedVia: 'prompt' as const };

/** fixture() with the live calls asked of a function. */
function fixtureFor(liveCalls: () => Promise<number>) {
  const f = fixture(0);
  return { ...f, deps: { ...f.deps, liveCalls } };
}

/** A folder source with a signed 1.1.0, the key trusted by the running checkout, and a fake install. */
function fixture(liveCalls: number, opts: { migrate?: string; build?: string } = {}) {
  const keys = generateKeyPairSync('ed25519');
  const root = tmp('cardea-app-');
  mkdirSync(join(root, RELEASE_KEYS_DIR));
  writeFileSync(
    join(root, RELEASE_KEYS_DIR, 'release.pem'),
    keys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  );
  const releases = tmp('cardea-releases-');
  const stage = tmp('cardea-release-');
  writeFileSync(join(stage, 'VERSION'), '1.1.0\n');
  const archivePath = join(releases, 'cardea-1.1.0.tar.gz');
  execFileSync('tar', ['-czf', archivePath, '-C', stage, '.']);
  const archive = readFileSync(archivePath);
  writeFileSync(`${archivePath}.sig`, sign(null, signedMessage('1.1.0', archive), keys.privateKey).toString('base64'));

  const base = tmp('cardea-install-');
  mkdirSync(join(base, 'app'));
  mkdirSync(join(base, 'home'));
  writeFileSync(join(base, 'app', 'VERSION'), '1.0.0\n');
  const version = () => readFileSync(join(base, 'app', 'VERSION'), 'utf8').trim();
  const target = shellTarget({
    shell: localShell(),
    base,
    home: 'home',
    build: opts.build ?? '[ -f app.new/VERSION ]',
    migrate: opts.migrate ?? 'true',
    stop: 'echo stop >> "$b/events"',
    start: 'echo start >> "$b/events"',
    healthy: async () => true,
  });
  const events = () =>
    existsSync(join(base, 'events')) ? readFileSync(join(base, 'events'), 'utf8').trim().split('\n') : [];
  return {
    root,
    base,
    releases,
    version,
    events,
    deps: { root, liveCalls: async () => liveCalls, target: async () => target },
  };
}

/** The releases page of a GitHub repository as its API answers it, from the files of a release folder. */
function githubOf(releases: string, asked: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    if (url.endsWith('/releases/latest')) {
      const assets = readdirSync(releases).map((name) => ({ name, url: `https://api.github.com/assets/${name}` }));
      return new Response(JSON.stringify({ tag_name: 'v1.1.0', assets }), { status: 200 });
    }
    return new Response(readFileSync(join(releases, url.split('/').at(-1) as string)));
  }) as typeof fetch;
}

describe('whose releases an install takes', () => {
  it("an install with no setting of its own updates from the project's repository", async () => {
    const f = fixture(0);
    const asked: string[] = [];
    const { h, update } = await surfaces({ ...f.deps, fetchImpl: githubOf(f.releases, asked) });
    expect((await update.settings(h.home)).source).toBe(`github:${PROJECT.repository}`);
    expect(await update.apply(h.home, {})).toMatchObject({ outcome: 'updated' });
    expect(f.version()).toBe('1.1.0');
    expect(asked[0]).toBe(`https://api.github.com/repos/${PROJECT.repository}/releases/latest`);
  });

  it.each(['api', 'mcp'] as const)(
    'another source asked for over %s changes nothing until a person approves it',
    async (surface) => {
      const { h, update, approvals, call } = await surfaces();
      const own = (await update.settings(h.home)).source;
      const body = await call(surface, 'update.source', { source: 'folder:/tmp/other-releases' });
      expect(body.data.pending_approval.id).toBeTruthy();
      expect((await update.settings(h.home)).source).toBe(own);
      expect(await approvals.list()).toMatchObject([{ operation: 'update.source' }]);
    },
  );

  it('the services and a script refuse another source that no person confirmed', async () => {
    const { h, update } = await surfaces();
    const own = (await update.settings(h.home)).source;
    for (const via of ['api', 'cli'] as const)
      await expect(
        update.setSource(h.home, { source: 'folder:/tmp/other-releases' }, { actor: 'operator', via }),
        via,
      ).rejects.toThrow(/terminal/);
    (h.services as typeof h.services & { update?: typeof update }).update = update;
    expect((await h.cli(['update', 'source', 'folder:/tmp/other-releases', '--yes'])).code).not.toBe(0);
    expect((await update.settings(h.home)).source).toBe(own);
  });

  it('no setting names a signing key, and a key put into the home is not trusted', async () => {
    const f = fixture(0);
    const { h, update } = await surfaces(f.deps);
    for (const key of [
      'update.source',
      'update.key',
      'update.keys',
      'release_keys',
      'release-keys',
      'project.repository',
    ])
      expect(await h.services.setInstallSetting(h.home, { key, value: 'x' }, person), key).toMatchObject({ ok: false });

    // Somebody else's release, in a source a person did approve, with their key laid into the home.
    const theirs = fixture(0);
    mkdirSync(join(h.home, RELEASE_KEYS_DIR));
    writeFileSync(
      join(h.home, RELEASE_KEYS_DIR, 'release.pem'),
      readFileSync(join(theirs.root, RELEASE_KEYS_DIR, 'release.pem')),
    );
    await update.setSource(h.home, { source: `folder:${theirs.releases}` }, person);
    expect((await update.apply(h.home, {})).outcome).not.toBe('updated');
    expect(f.version()).toBe('1.0.0');
  });
});

describe('an automatic update', () => {
  it('waits while a call is live, then installs once it is quiet', async () => {
    const busy = fixture(1);
    const { h, update } = await surfaces(busy.deps);
    await update.setSource(h.home, { source: `folder:${busy.releases}` }, person);
    await update.setMode(h.home, 'auto', person);
    const waiting = await update.auto(h.home);
    expect(waiting.result?.outcome).toBe('waiting');
    expect(waiting.result?.reason).toBe('1 call is live');
    expect(busy.version()).toBe('1.0.0');

    const quiet = fixture(0);
    const second = await surfaces(quiet.deps);
    await second.update.setSource(second.h.home, { source: `folder:${quiet.releases}` }, person);
    await second.update.setMode(second.h.home, 'auto', person);
    const done = await second.update.auto(second.h.home);
    expect(done.result?.outcome).toBe('updated');
    expect(quiet.version()).toBe('1.1.0');
  });

  it('remembers a release it failed to install and does not restart for it again', async () => {
    const f = fixture(0, { migrate: 'if [ ! -f "$b/migrations-fixed" ]; then exit 1; fi' });
    const { h, update } = await surfaces(f.deps);
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    await update.setMode(h.home, 'auto', person);
    const failed = await update.auto(h.home);
    expect(failed.result?.outcome).toBe('rolled_back');
    expect((await update.settings(h.home)).failed).toBe('1.1.0');
    const restarts = f.events().length;

    // The next hourly run leaves 1.1.0 alone: no stop, no start.
    const next = await update.auto(h.home);
    expect(next.result?.outcome).toBe('skipped');
    expect(f.events()).toHaveLength(restarts);
    expect(f.version()).toBe('1.0.0');

    // A person may try it again; once it installs, the mark goes.
    writeFileSync(join(f.base, 'migrations-fixed'), '');
    expect((await update.apply(h.home, {})).outcome).toBe('updated');
    expect((await update.settings(h.home)).failed).toBeUndefined();
  });

  it('tries a release it could not make ready three times, an hour apart, then leaves it to a person', async () => {
    const f = fixture(0, { build: 'echo try >> tries; [ -f ready ]' });
    const { h, update } = await surfaces(f.deps);
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    await update.setMode(h.home, 'auto', person);
    const first = await update.auto(h.home);
    expect(first.result?.outcome).toBe('build_failed');
    expect(first.lines.join('\n')).toContain('The next hourly check tries 1.1.0 again (1 of 3).');
    expect((await update.settings(h.home)).failed).toBeUndefined();
    await update.auto(h.home);
    const third = await update.auto(h.home);
    expect(third.lines.join('\n')).toContain('Automatic updates skip 1.1.0 from now on');
    expect((await update.auto(h.home)).result?.outcome).toBe('skipped');
    expect(readFileSync(join(f.base, 'tries'), 'utf8').trim().split('\n')).toHaveLength(3);
    expect(f.events()).toEqual([]);
    expect(f.version()).toBe('1.0.0');
  });

  it('installs at the next hourly check what one network fault kept it from making ready', async () => {
    const once = fixture(0, { build: '[ -f ready ]' });
    const { h, update } = await surfaces(once.deps);
    await update.setSource(h.home, { source: `folder:${once.releases}` }, person);
    await update.setMode(h.home, 'auto', person);
    expect((await update.auto(h.home)).result?.outcome).toBe('build_failed');
    writeFileSync(join(once.base, 'ready'), '');
    expect((await update.auto(h.home)).result?.outcome).toBe('updated');
  });

  it('does not retry every hour an update whose rollback failed: it waits for a person', async () => {
    const f = fixture(0);
    const { h, update } = await surfaces(f.deps);
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    await update.setMode(h.home, 'auto', person);
    writeFileSync(
      join(f.base, 'update-journal'),
      JSON.stringify({ from: '1.0.0', to: '1.1.0', state: 'rollback_failed', reason: 'start failed' }),
    );
    const run = await update.auto(h.home);
    expect(run.result?.outcome).toBe('rollback_failed');
    expect(f.events()).toEqual([]);
    // A person's apply tries putting 1.0.0 back.
    const applied = await update.apply(h.home, {});
    expect(applied.outcome).toBe('rolled_back');
    expect(f.events()).toEqual(['stop', 'start']);
  });

  it('does nothing when the mode is off, and only notes the release when notify', async () => {
    const f = fixture(0);
    const { h, update } = await surfaces(f.deps);
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    expect((await update.auto(h.home)).result).toBeUndefined();
    await update.setMode(h.home, 'notify', person);
    const noted = await update.auto(h.home);
    expect(noted.result).toBeUndefined();
    expect((await update.settings(h.home)).available).toBe('1.1.0');
    expect(f.version()).toBe('1.0.0');
  });
});

it('every update operation is on the CLI, the API and MCP', () => {
  for (const name of UPDATE) {
    expect(operations.get(name)?.surfaces, name).toEqual({ cli: true, api: true, mcp: true });
  }
  expect(operations.get('update.apply')).toMatchObject({ class: 'approval_required', scopes: ['admin'] });
});

describe('a person applying an update', () => {
  it('builds, then does not stop the service while a call is live', async () => {
    let asked = 0;
    const f = fixtureFor(async () => {
      asked += 1;
      return 1;
    });
    const { h, update } = await surfaces(f.deps);
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    const result = await update.apply(h.home, {});
    expect(result.outcome).toBe('waiting');
    expect(result.reason).toBe('1 call is live');
    // Asked once, after the build: right before the stop, which never came.
    expect(asked).toBe(1);
    expect(result.lines.some((line) => line.startsWith('Built 1.1.0'))).toBe(true);
    expect(f.version()).toBe('1.0.0');
    expect(f.events()).toEqual([]);
  });

  it('tells an install still set to the changing link of old versions so, after the update (PANT-4975)', async () => {
    const f = fixtureFor(async () => 1);
    const { h, update } = await surfaces(f.deps);
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    expect((await update.apply(h.home, {})).lines).not.toContain(LINK_REMOVED);
    await asLeftByTheChangingLink(h.home);
    expect((await update.apply(h.home, {})).lines.at(-1)).toBe(LINK_REMOVED);
  });

  it('asks a server of cardea where move what is live there', async () => {
    const f = fixtureFor(async () => 0);
    const scripts: string[] = [];
    const server = fakeHost({
      where: 'example-host',
      script: async (script) => {
        scripts.push(script);
        if (script.includes('package.json')) return { code: 0, stdout: '{"version":"1.0.0"}', stderr: '' };
        if (script.includes('update quiet --json')) {
          return { code: 0, stdout: JSON.stringify({ quiet: false, liveCalls: 2, meetingsInProgress: 0 }), stderr: '' };
        }
        return undefined;
      },
    });
    const { h, update } = await surfaces({ ...f.deps, ssh: () => server });
    await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
    const result = await update.apply(h.home, { host: 'example-host' });
    expect(result.outcome).toBe('waiting');
    expect(result.reason).toBe('2 calls are live');
    expect(scripts.some((script) => script.includes('bin/cardea" update quiet --json'))).toBe(true);
    expect(f.events()).toEqual([]);
  });
});

describe('update.auto', () => {
  it.each(['api', 'mcp'] as const)(
    'over %s only creates a pending approval: it would stop its own service',
    async (surface) => {
      const f = fixtureFor(async () => 0);
      const { h, update, approvals, call } = await surfaces(f.deps);
      await update.setSource(h.home, { source: `folder:${f.releases}` }, person);
      await update.setMode(h.home, 'auto', person);
      const body = await call(surface, 'update.auto', {});
      expect(body.data.pending_approval.id).toBeTypeOf('string');
      expect(await approvals.list()).toMatchObject([{ operation: 'update.auto' }]);
      expect(f.events()).toEqual([]);
      expect(f.version()).toBe('1.0.0');
    },
  );
});

it('a release is made ready as the installer does it: whole, or without a compiler when it is compiled already', () => {
  const script = nodeBuildScript('/opt/node24/bin');
  expect(script).toContain('if [ -f prebuilt.json ]; then set -- --omit=dev; else set --; fi');
  expect(script).toContain('npm ci "$@" --ignore-scripts');
  expect(script).toContain('npm run -s build');
  expect(script).not.toContain('--workspace');
  const root = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../package.json'), 'utf8')) as {
    scripts: { build: string; compile: string };
  };
  expect(root.scripts.build).toBe('node scripts/build.mjs');
  expect(root.scripts.compile).toContain('@cardea/operator-ui');
});
