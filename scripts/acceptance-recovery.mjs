// PANT-2791. Run after build. Use the shipped CLI for disk operations and the built talk
// host for the carrier boundary, where a test can supply an attested contact and a fake model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstNumberLimits } from '@cardea/conversation';
import { testScope } from '@cardea/conversation/testing';
import { ADAPTERS, storageFolder } from '../apps/receptionist/dist/adapters/index.js';
import { cliOpenTalk, cliWiring, storedSettings } from '../apps/receptionist/dist/cli/services.js';
import { createAdapterMechanism } from '../apps/receptionist/dist/core/main.js';
import { contactIdFor } from '../apps/receptionist/dist/knowledge/contact-id.js';
import { copyInstallToStorage } from '../apps/receptionist/dist/lifecycle/storage-copy.js';
import { openSystemStore } from '../apps/receptionist/dist/store/system-store.js';

const scratch = mkdtempSync(join(tmpdir(), 'cardea-recovery-'));
const home = join(scratch, 'home');
const folder = join(scratch, 'folder');
const env = { ...process.env, CARDEA_HOME: home, CARDEA_TEST: '1' };
const slug = 'example-studio';
const phone = '+12025550111';
const cli = (...args) =>
  execFileSync(process.execPath, ['apps/receptionist/dist/cli/main.js', ...args], {
    env,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 60000,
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

async function checkMemory() {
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
  assert.equal(card.conversations.length, 2);
  assert.match(JSON.stringify(card.lines), /Friday delivery/);
  return sys.instanceId;
}

const destination = (id) => storageFolder.create(testScope(id, storageFolder.id), { path: folder });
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
  const owner = await checkMemory();
  const local = JSON.parse(cli('receptionist', 'backup', slug, '--to', scratch, '--json')).backupDir;
  cli('settings', 'install', 'set', 'storage_folder', folder);
  cli('settings', 'install', 'set', 'storage_adapter', 'storage.folder');
  const storage = await destination(owner);
  const { stamp } = await copyInstallToStorage(home, storage);
  for (const from of [local, join(folder, 'backups', stamp, slug)]) {
    rmSync(home, { recursive: true });
    mkdirSync(home);
    cli('receptionist', 'restore', '--from', from);
    assert.equal(await checkMemory(), owner);
    console.log(
      'PASS',
      from === local ? 'local backup' : 'storage.folder',
      'wipe, restore, card and earlier conversation recall',
    );
  }
  rmSync(home, { recursive: true });
  cli('setup', '--answers', 'answers.example.yaml');
  const other = await openSystemStore(home);
  await other.close();
  assert.notEqual(other.instanceId, owner);
  assert.throws(() => cli('settings', 'install', 'set', 'storage_folder', folder), /another install/);
  await assert.rejects(destination(other.instanceId), /another install/);
  await assert.rejects(copyInstallToStorage(home, storage), /another install/);
  const empty = JSON.parse(cli('contacts', 'card', 'show', slug, '--phone', phone, '--json'));
  assert.deepEqual(empty.lines, []);
  assert.deepEqual(empty.conversations, []);
  console.log('PASS second install refused before storage access');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
