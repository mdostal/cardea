import { expect, it, vi } from 'vitest';
import { deriveContactId } from '../../../../src/contracts/contact.js';
import { createRepliesService } from '../../../../src/replies/service.js';
import { TEXT_SALT } from '../../../channels/text/rig.js';
import { incoming } from '../../../support/fake-gmail.js';
import { mailRig } from './rig.js';

it('S6.20 holds one signed reply in the original thread under the email contact', async ({ onTestFinished }) => {
  const r = await mailRig();
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  expect(r.ofType('session.started')).toHaveLength(1);
  expect(r.fake.writes).toEqual(['drafts']);
  const d = r.fake.drafts[0];
  expect(d?.threadId).toBe('thread1');
  expect(d?.raw).toContain(
    'From: operator@example.com\r\nTo: guest@example.com\r\nSubject: Question\r\nIn-Reply-To: <m1@example.com>\r\nReferences: <m1@example.com>',
  );
  const [held] = await r.replies();
  expect(held).toMatchObject({
    threadId: 'thread1',
    state: 'held',
    contactId: deriveContactId(TEXT_SALT, 'email', 'guest@example.com'),
  });
  expect(held?.draftText).toContain('Cardea, AI assistant to Example Operator, Example Studio');
  expect(
    Buffer.from(d?.raw.split('\r\n\r\n')[1] ?? '', 'base64')
      .toString()
      .replaceAll('\r', ''),
  ).toBe(held?.draftText);
  const replies = createRepliesService({
    async deliver() {
      throw new Error('Unexpected delivery');
    },
  });
  expect(await replies.approve(r.home, r.slug, held?.id ?? '')).toEqual({
    ok: false,
    reason: 'Manage this draft in Gmail.',
  });
});
it.for(['SENT', 'DRAFT'])(
  'S6.21 leaves a thread with %s alone even after new mail',
  async (label, { onTestFinished }) => {
    const r = await mailRig((f) => f.messages.unshift(incoming('Mine', 'm0', [label])));
    onTestFinished(() => r.close());
    expect(r.model.requests).toHaveLength(0);
    expect(r.fake.writes).toEqual([]);
  },
);
it('rechecks operator activity after the model turn', async ({ onTestFinished }) => {
  const r = await mailRig((f) => {
    f.beforeRead = () => {
      if (f.reads === 2) f.messages.push(incoming('Mine', 'm2', ['DRAFT']));
    };
  });
  onTestFinished(() => r.close());
  expect(r.model.requests).toHaveLength(1);
  expect(r.fake.writes).toEqual([]);
  expect(await r.replies()).toEqual([]);
});
it('skips excluded senders', async ({ onTestFinished }) => {
  const r = await mailRig(undefined, { exclude: 'GUEST@example.com' });
  onTestFinished(() => r.close());
  expect(r.model.requests).toHaveLength(0);
});
it.for(['sent', 'dropped'])('S6.24 records a draft as %s', async (state, { onTestFinished }) => {
  const r = await mailRig();
  onTestFinished(() => r.close());
  r.fake.exists = false;
  if (state === 'sent') {
    const sent = incoming('Edited', 'm2', ['SENT']);
    sent.payload.headers?.push({ name: 'In-Reply-To', value: '<m1@example.com>' });
    r.fake.messages.push(sent);
  }
  await r.advance();
  expect(r.errors).toEqual([]);
  expect((await r.replies()).map((row) => row.state)).toEqual([state]);
  expect(r.fake.writes).toEqual(['drafts']);
});

it.for(['"Guest, Alex" <guest@example.com>', 'Guest, Alex <guest@example.com>', 'guest@example.com (Alex)'])(
  'a mail from %s is read and answered like any other',
  async (from, { onTestFinished }) => {
    const r = await mailRig((f) => {
      const [first] = f.messages;
      if (first?.payload.headers?.[0]) first.payload.headers[0].value = from;
    });
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);
    expect(r.fake.drafts[0]?.raw).toContain('To: guest@example.com\r\n');
    expect(await r.replies()).toHaveLength(1);
  },
);

it('a mail whose sender cannot be read is not lost in silence', async ({ onTestFinished }) => {
  const told: string[] = [];
  const r = await mailRig(
    (f) => {
      const [first] = f.messages;
      if (first?.payload.headers?.[0]) first.payload.headers[0].value = 'Alex <guest@example.com';
    },
    {},
    undefined,
    { tell: (text) => void told.push(text) },
  );
  onTestFinished(() => r.close());
  await r.advance();
  expect(r.fake.writes).toEqual([]);
  expect(told).toEqual([expect.stringMatching(/whose sender Cardea cannot read/)]);
});

it('a heap of mails whose sender cannot be read is one notice a day', async ({ onTestFinished }) => {
  const told: string[] = [];
  const clock = vi.spyOn(Date, 'now');
  onTestFinished(() => clock.mockRestore());
  const r = await mailRig(undefined, {}, undefined, { tell: (text) => void told.push(text) });
  onTestFinished(() => r.close());
  const comes = async (id: string) => {
    const odd = incoming('Hello', id);
    if (odd.payload.headers?.[0]) odd.payload.headers[0].value = 'Alex <guest@example.com';
    r.fake.messages = [odd];
    await r.advance();
  };
  for (const id of ['odd1', 'odd2', 'odd3']) await comes(id);
  expect(told).toEqual([expect.stringMatching(/whose sender Cardea cannot read.*once a day/)]);
  clock.mockReturnValue(performance.timeOrigin + performance.now() + 25 * 3_600_000);
  await comes('odd4');
  expect(told).toHaveLength(2);
});
