import { expect, it } from 'vitest';
import { mailRig } from './rig.js';

it('S6.22 scans once after stale history and never replays a deleted draft', async ({ onTestFinished }) => {
  const r = await mailRig();
  onTestFinished(() => r.close());
  r.fake.expired = true;
  r.fake.exists = false;
  await r.advance();
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.fake.queries.filter((u) => u.pathname.endsWith('/messages')).map((u) => u.searchParams.get('q'))).toEqual([
    'newer_than:7d',
    'newer_than:7d',
  ]);
  expect(r.fake.queries.filter((u) => u.pathname.endsWith('/history'))).toHaveLength(2);
  expect(r.ofType('session.started')).toHaveLength(1);
  expect(r.model.requests).toHaveLength(1);
  expect(r.fake.writes).toEqual(['drafts']);
});

it('retries a failed write without repeating the model turn or logging provider text', async ({ onTestFinished }) => {
  const r = await mailRig((f) => {
    f.failWrite = true;
  });
  onTestFinished(() => r.close());
  expect(r.errors.map(String)).toEqual(['Error: Gmail synchronization failed']);
  r.fake.failWrite = false;
  await r.advance();
  expect(r.model.requests).toHaveLength(1);
  expect(r.fake.drafts).toHaveLength(1);
  expect(await r.replies()).toHaveLength(1);
});
