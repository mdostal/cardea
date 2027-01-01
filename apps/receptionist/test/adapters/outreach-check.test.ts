import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterEach, expect, it, vi } from 'vitest';
import { outreachCheck } from '../../src/adapters/outreach-check.js';
import { buildUntrustedEnvelope } from '../../src/control/untrusted.js';
import { outreachGuard } from '../../src/core/outreach.js';
import { repliesListOperation } from '../../src/operations/ops/replies.js';
import { outreachSkips } from '../../src/replies/outreach.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import { collectAnswers } from '../../src/wizard/setup.js';
import { slug } from '../store/fixtures.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { files, setupHome } from '../wizard/setup-support.js';
import { IDENTITY, scriptedPrompter } from '../wizard/support.js';
import { mailRig } from './channel/gmail/rig.js';

const person = 'guest@example.com';
const key = Secret.of('fixture-outreach-key');
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('S6.50 no model or draft for a campaign, with reason and isolated thread reference', async ({ onTestFinished }) => {
  const http = vi.fn(async () => Response.json({ items: [{ email: person }] }));
  vi.stubGlobal('fetch', http);
  const tool = outreachCheck([['instantly', key]]);
  const r = await mailRig(undefined, {}, tool);
  onTestFinished(() => r.close());
  expect(r.fake.writes).toEqual([]);
  expect(r.model.requests).toHaveLength(0);
  expect(await r.replies()).toEqual([]);
  const skipped = await outreachSkips(r.store);
  const envelope = buildUntrustedEnvelope(repliesListOperation.output, { skipped, replies: [] });
  expect(envelope.data).toMatchObject({ skipped: [{ reason: 'campaign' }] });
  expect(envelope.untrusted['skipped[0].thread']?.text).toBe('thread1');
  expect(JSON.stringify(envelope.data)).not.toContain('thread1');
  expect(await tool.check(person)).toBe('campaign');
  expect(http).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledWith(
    'https://api.instantly.ai/api/v2/leads/list',
    expect.objectContaining({ body: JSON.stringify({ contacts: [person], in_campaign: true, limit: 1 }) }),
  );
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 181000);
  await tool.check(person);
  expect(http).toHaveBeenCalledTimes(2);
});

it('S6.51 a provider ignoring abort still stops the turn within the deadline', async ({ onTestFinished }) => {
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  const r = await mailRig(undefined, {}, outreachCheck([['heyreach', key]], 10));
  onTestFinished(() => r.close());
  expect(r.model.requests).toHaveLength(0);
  expect(r.fake.writes).toEqual([]);
  expect(await outreachSkips(r.store)).toMatchObject([{ reason: 'unknown' }]);
});

it('S6.52 wizard keeps both keys only in secrets.env and resolves both providers', async () => {
  const h = setupHome();
  const a = 'fixture-instantly-value',
    b = 'fixture-heyreach-value';
  const prompter = scriptedPrompter({
    ...IDENTITY,
    // The picker sits under "More integrations" and opens only when its box is ticked.
    'integrations.more': true,
    'integrations.outreach_check': true,
    'adapters.outreach_check': 'outreach_check.both',
    'outreach_check.both.INSTANTLY_KEY': a,
    'outreach_check.both.HEYREACH_KEY': b,
  });
  const init = await h.run(['init'], (answers) =>
    collectAnswers({ registry: h.mechanism.registry, prompter, answers }),
  );
  expect(init.err).toBe('');
  expect(init.code).toBe(0);
  for (const value of [a, b]) {
    expect(JSON.stringify([init, prompter.shown])).not.toContain(value);
    expect(files(h.home).filter((f) => readFileSync(join(h.home, f)).includes(value))).toEqual([SECRETS_FILE]);
  }
  const http = vi.fn(async (url: string) =>
    Response.json(url.includes('heyreach') ? { totalCount: 1, items: [{}] } : { items: [] }),
  );
  vi.stubGlobal('fetch', http);
  const runtime = h.mechanism.open(h.home);
  const file = await openReceptionistFile(h.home, slug('studio'));
  try {
    const guard = outreachGuard(runtime, 'studio', file.store, 'channel.gmail');
    expect(await guard(person, 'thread1')).toBe(true);
    expect(await outreachSkips(file.store)).toMatchObject([{ reason: 'campaign' }]);
    expect(http).toHaveBeenCalledTimes(2);
    expect(await guard(person, 'thread2')).toBe(true);
    expect(http).toHaveBeenCalledTimes(2);
  } finally {
    await file.close();
    await runtime.close();
  }
});

it('allows a clear result and rechecks before writing', async ({ onTestFinished }) => {
  const check = vi.fn().mockResolvedValueOnce('clear').mockResolvedValue('campaign');
  const r = await mailRig(undefined, {}, { check });
  onTestFinished(() => r.close());
  expect(r.model.requests.length).toBeGreaterThan(0);
  expect(r.fake.writes).toEqual([]);
  expect(await outreachSkips(r.store)).toMatchObject([{ reason: 'campaign' }]);
});

it('rejects malformed results and uses only the profile for a LinkedIn check', async () => {
  const http = vi.fn(async () => Response.json({ error: 'outside text' }));
  vi.stubGlobal('fetch', http);
  const tool = outreachCheck([['heyreach', key]]);
  const profile = 'https://www.linkedin.com/in/example-person';
  expect(await tool.check(profile)).toBe('unknown');
  expect(http).toHaveBeenCalledWith(
    'https://api.heyreach.io/api/public/campaign/GetCampaignsForLead',
    expect.objectContaining({ body: JSON.stringify({ profileUrl: profile, offset: 0, limit: 1 }) }),
  );
  http.mockImplementation(async () => Response.json({ items: [], totalCount: 0 }));
  expect(await tool.check(profile)).toBe('clear');
});
