// PANT-2887 restore drill, scripted. Run after build, with restic installed (or CARDEA_RESTIC_BIN
// pointing at it); without restic it prints SKIP and exits 0.
//
// An install takes two calls, backs up to an encrypted restic repository through `cardea storage
// backup`, and is listed by `cardea storage backups`. The home is then wiped (a clean machine),
// restic restores the latest snapshot of the install, `cardea receptionist restore` brings the
// receptionist, its memory and its recordings back, and a smoke call reaches the restored
// receptionist and recalls the earlier conversation. The repository is a local directory here; the
// same steps against Backblaze B2 or a Storage Box are in docs/restore-drill.md.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { firstNumberLimits, Secret } from '@cardea/conversation';
import { ADAPTERS } from '../apps/receptionist/dist/adapters/index.js';
import { findResticBinary, storageRestic } from '../apps/receptionist/dist/adapters/storage/restic.js';
import { cliOpenTalk, cliWiring, storedSettings } from '../apps/receptionist/dist/cli/services.js';
import { installStorageSecrets } from '../apps/receptionist/dist/core/install-storage.js';
import { createAdapterMechanism } from '../apps/receptionist/dist/core/main.js';
import { contactIdFor } from '../apps/receptionist/dist/knowledge/contact-id.js';
import { openSystemStore } from '../apps/receptionist/dist/store/system-store.js';

const restic = findResticBinary(process.env);
if (restic === undefined) {
  console.log('SKIP restore drill: restic is not installed (install it or set CARDEA_RESTIC_BIN)');
  process.exit(0);
}

/** A loopback port that was free a moment ago, so cardea doctor's listener check passes. */
function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

const scratch = mkdtempSync(join(tmpdir(), 'cardea-restore-drill-'));
const home = join(scratch, 'home');
const repository = join(scratch, 'repo');
const restored = join(scratch, 'restored');
const password = `drill-${process.pid}-not-a-real-password`;
const env = {
  ...process.env,
  CARDEA_HOME: home,
  CARDEA_PORT: String(await freePort()),
  CARDEA_TEST: '1',
  CARDEA_RESTIC_BIN: restic,
};
const slug = 'example-studio';
const phone = '+12025550111';
const recording = 'drill/recording.wav';
const cli = (...args) =>
  execFileSync(process.execPath, ['apps/receptionist/dist/cli/main.js', ...args], {
    env,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 120000,
  });
const model = {
  id: 'llm.openai-compatible',
  async generate({ schema }) {
    const value = [
      { say: 'Thank you.', action: null, facts: {} },
      { summary: 'A delivery request.' },
      { changes: [{ op: 'add', kind: 'project', name: 'oak table', value: 'Friday delivery', by: 'the caller' }] },
    ].find((candidate) => schema.safeParse(candidate).success);
    assert.ok(value);
    return { value, usage: { inputTokens: 1, outputTokens: 1 }, finishReason: 'stop', model: 'fake' };
  },
};
const adapters = ADAPTERS.map((a) => (a.id === model.id ? { ...a, create: async () => model } : a));
const contactFor = (salt) => ({ contactId: contactIdFor(salt, 'phone', phone), assurance: 'carrier_attested' });

async function call(line, ref) {
  const talk = await cliOpenTalk(env, { adapters })(home, { slug, limits: firstNumberLimits, write: () => {} });
  try {
    const contact = contactFor(talk.salt);
    const live = await talk.host.begin({ channelSessionRef: ref, contact });
    const turn = {
      sessionId: live.sessionId,
      contact,
      modality: 'text',
      parts: [{ type: 'text', origin: 'party', text: line }],
    };
    for await (const _ of live.handler(turn, live.signal)) {
      /* drain the turn */
    }
    await live.finish({ how: 'hangup' });
  } finally {
    await talk.close();
  }
}

async function checkMemory(conversations) {
  const sys = await openSystemStore(home);
  await sys.close();
  const runtime = createAdapterMechanism({ env, adapters, stored: storedSettings }).open(home);
  try {
    const memory = await runtime.resolver.get(slug, 'memory');
    assert.ok(memory.ok);
    const hits = await memory.instance.recall(contactFor(sys.contactSalt), 'magnolia');
    assert.match(JSON.stringify(hits), /magnolia courtyard/);
  } finally {
    await runtime.close();
  }
  const card = JSON.parse(cli('contacts', 'card', 'show', slug, '--phone', phone, '--json'));
  assert.equal(card.conversations.length, conversations);
  assert.match(JSON.stringify(card.lines), /Friday delivery/);
  return sys.instanceId;
}

/** Every directory under `dir` holding a receptionist backup manifest. */
function backupDirs(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === 'manifest.json')
    .map((entry) => entry.parentPath);
}

try {
  cli('setup', '--answers', 'answers.example.yaml');
  await call('Send the oak table to the magnolia courtyard on Friday.', 'first');
  await call('Is my order ready?', 'second');
  const cards = await cliWiring(env, { adapters }).services.callerCards(home, slug);
  try {
    await cards.resume();
  } finally {
    await cards.close();
  }
  const owner = await checkMemory(2);
  const recordingFile = join(home, 'receptionists', slug, 'recordings', recording);
  mkdirSync(dirname(recordingFile), { recursive: true });
  writeFileSync(recordingFile, 'RIFF drill recording');

  // Connect storage.restic as `cardea storage connect` leaves it: the password in the install's
  // secrets, the repository and the adapter in the install settings.
  await installStorageSecrets(home, env, storageRestic).set('PASSWORD', new Secret(password));
  cli('settings', 'install', 'set', 'storage_restic_repository', repository);
  cli('settings', 'install', 'set', 'storage_adapter', 'storage.restic');
  const backup = JSON.parse(cli('storage', 'backup', '--json'));
  assert.deepEqual(backup.receptionists, [slug]);
  assert.match(backup.snapshot, /^[0-9a-f]{8}$/);
  const listed = JSON.parse(cli('storage', 'backups', '--json'));
  assert.equal(listed.adapter, 'storage.restic');
  assert.equal(listed.backups[0]?.id, backup.snapshot);
  console.log('PASS backup sent to the restic repository and listed');

  // A clean machine: nothing of the install is left but the repository and its password.
  rmSync(home, { recursive: true });
  mkdirSync(home);
  execFileSync(
    restic,
    ['restore', 'latest', '--no-cache', '--host', 'cardea', '--tag', `cardea-install-${owner}`, '--target', restored],
    { env: { PATH: process.env.PATH ?? '', RESTIC_REPOSITORY: repository, RESTIC_PASSWORD: password }, stdio: 'pipe' },
  );
  const dirs = backupDirs(restored);
  assert.equal(dirs.length, 1);
  assert.doesNotMatch(JSON.stringify(readdirSync(restored, { recursive: true })), /secrets\.env/);
  cli('receptionist', 'restore', '--from', dirs[0]);
  assert.equal(await checkMemory(2), owner);
  assert.equal(readFileSync(recordingFile, 'utf8'), 'RIFF drill recording');
  console.log('PASS restore on a clean home: receptionist, memory and recordings');

  // Secrets never travel in a backup: the receptionist stays blocked until cardea doctor passes.
  cli('doctor');
  await call('Is the oak table still coming Friday?', 'smoke');
  await checkMemory(3);
  console.log('PASS cardea doctor unblocks the restored receptionist; smoke call recalls the earlier conversation');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
