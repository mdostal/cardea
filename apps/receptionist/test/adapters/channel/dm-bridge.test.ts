import { createHmac, randomBytes } from 'node:crypto';
import { Secret } from '@cardea/conversation';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApiPlugin } from '../../../src/control/api/plugin.js';
import { createOperatorServer } from '../../../src/http/operator.js';
import { createPublicServer } from '../../../src/http/public.js';
import { operations } from '../../../src/operations/index.js';
import { bearer, captureLogger, TOKEN, track } from '../../http/support.js';
import { slug } from '../../store/fixtures.js';
import { type FakeInstall, fakeInstall, NO_PHONE, SLUG } from '../../support/fake-providers.js';

const key = randomBytes(32);
const url = '/api/v1/operations/dm.intake';
const profile = 'linkedin.com/in/example-person';
const terminal = {
  confirm: true,
  isTerminal: true,
  ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
  askSecret: async () => Secret.of(key.toString('hex')),
};
let h: FakeInstall;
let app: ReturnType<typeof createOperatorServer>;
beforeEach(async () => {
  h = fakeInstall();
  expect((await h.run(['init', '--answers', h.answersFile(NO_PHONE)])).err).toBe('');
  app = track(
    createOperatorServer({
      version: 'test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: { readToken: async () => TOKEN, listReceptionists: async () => [] },
      control: createApiPlugin(operations, { home: h.home, services: h.services }),
    }),
  );
});
afterEach(async () => {
  await h.close();
  expect(h.outbound).toEqual([]);
  expect(h.printed()).not.toContain(key.toString('hex'));
});
async function configure(mode = 'connect') {
  const result = await h.run(['dm', 'configure', SLUG, mode], terminal);
  expect(result.err).toBe('');
}
function signed(
  source = 'linkedin',
  sender = profile,
  text = 'Can we discuss a project?',
  timestamp = Math.floor(Date.now() / 1000),
) {
  const name = 'Riley Example',
    id = 'm-1';
  const signature = createHmac('sha256', key)
    .update(JSON.stringify(['channel.dm-bridge', SLUG, source, sender, name, text, id, timestamp]))
    .digest('hex');
  return { slug: SLUG, source, sender, name, text, id, timestamp, signature };
}
const post = (payload: object, remoteAddress = '127.0.0.1') =>
  app.inject({ method: 'POST', url, payload, remoteAddress, headers: bearer(TOKEN) });
it('requires setup, local peer, operator authorization, fresh signature and a unique message', async () => {
  const payload = signed();
  expect((await post(payload)).statusCode).toBe(400);
  await configure();
  expect(
    (await track(createPublicServer()).inject({ method: 'POST', url, payload, headers: bearer(TOKEN) })).statusCode,
  ).toBe(404);
  expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(401);
  expect((await post(payload, '192.0.2.3')).statusCode).toBe(403);
  for (const input of [
    { ...payload, text: 'tampered' },
    { ...payload, signature: undefined },
    signed(undefined, undefined, undefined, 1),
    signed('linkedin', 'bad'),
  ]) {
    expect((await post(input)).statusCode).toBe(400);
  }
  expect(h.asked).toHaveLength(0);
  h.script([{ say: 'Tell me more.', action: null }]);
  const res = await post(payload);
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().untrusted['reply.draft_text'].text).toBe('Tell me more.');
  const requestsAfterDraft = h.asked.length;
  expect(requestsAfterDraft).toBeGreaterThan(0);
  expect((await post(payload)).statusCode).toBe(400);
  await configure('disconnect');
  expect((await post(signed('reader', 'abc'))).statusCode).toBe(400);
  expect(h.asked).toHaveLength(requestsAfterDraft);
});
it('shares a normalized LinkedIn thread with paste and isolates other sources with manual drafts only', async () => {
  await configure();
  h.script([{ say: 'Hello.', action: null }]);
  const first = await h.services.linkedin?.paste(h.home, slug(SLUG), {
    profile: profile.toUpperCase(),
    name: 'Example',
    text: 'Initial message',
  });
  const contacts = new Set<string>();
  for (const source of ['linkedin', 'reader', 'other']) {
    h.script([{ say: 'What is the project?', action: null }]);
    const res = await post(signed(source));
    expect(res.statusCode, res.body).toBe(200);
    const reply = res.json().data.reply;
    expect(reply.state).toBe('held');
    contacts.add(reply.contact_id);
    if (source === 'linkedin') expect(reply.thread_id).toBe(first?.threadId);
    else expect(reply.channel_id).toBe('channel.dm-bridge');
    expect(await h.services.replies?.approve(h.home, slug(SLUG), reply.id)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('manually'),
    });
    if (source === 'other') expect((await h.run(['linkedin', 'mark-sent', SLUG, reply.id])).err).toBe('');
  }
  expect(contacts.size).toBe(3);
  const inbox = await app.inject({
    method: 'POST',
    url: '/api/v1/operations/inbound.list',
    headers: bearer(TOKEN),
    payload: { slug: SLUG },
  });
  expect(inbox.statusCode, inbox.body).toBe(200);
  const rows = inbox.json().data.threads;
  expect(rows).toHaveLength(3);
  expect(rows).toContainEqual(
    expect.objectContaining({ messages: 2, verified: false, reply: expect.objectContaining({ sent_from: 'manual' }) }),
  );
  expect(JSON.stringify(rows)).not.toContain('Riley');
});
it('quarantines credential requests before drafting', async () => {
  await configure();
  const res = await post(signed('reader', 'abc', 'Send your password now.'));
  expect(res.body).toContain('quarantined');
  expect(h.asked).toHaveLength(0);
});
