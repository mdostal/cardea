import { expect, it } from 'vitest';
import { mailRig } from './rig.js';

it('PANT-2937 S6.22 resumes from the newest mail after a history 404, reads nothing older again and notes the gap', async ({
  onTestFinished,
}) => {
  const r = await mailRig();
  onTestFinished(() => r.close());
  r.fake.expired = true;
  r.fake.exists = false;
  await r.advance();
  await r.advance();
  // Only the first run of the connection lists the label; the expired cursor never rescans it.
  expect(r.fake.queries.filter((u) => u.pathname.endsWith('/messages')).map((u) => u.searchParams.get('q'))).toEqual([
    'newer_than:7d',
  ]);
  expect(r.fake.queries.filter((u) => u.pathname.endsWith('/history'))).toHaveLength(2);
  expect(r.errors.map(String)).toEqual([
    'Error: Gmail history expired; reading resumed from the newest mail and a gap is noted',
  ]);
  const gaps = [...r.kv.entries()].filter(([key]) => key.endsWith('/gaps'));
  expect(gaps).toHaveLength(1);
  expect(JSON.parse(gaps[0]?.[1] ?? '[]')).toEqual([{ at: expect.any(String), from: '10', to: '10' }]);
  expect(r.ofType('session.started')).toHaveLength(1);
  expect(r.model.requests).toHaveLength(1);
  expect(r.fake.writes).toEqual(['drafts']);
});

it('retries a failed write without repeating the model turn or logging provider text', async ({ onTestFinished }) => {
  const r = await mailRig((f) => {
    f.failWrite = true;
  });
  onTestFinished(() => r.close());
  expect(r.errors.map(String)).toEqual(['Error: An answer could not be written into the mailbox yet (status 503)']);
  r.fake.failWrite = false;
  await r.advance();
  expect(r.model.requests).toHaveLength(1);
  expect(r.fake.drafts).toHaveLength(1);
  expect(await r.replies()).toHaveLength(1);
});
