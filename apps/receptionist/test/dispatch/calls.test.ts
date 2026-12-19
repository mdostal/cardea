import { createHmac, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { listOutcomeRows } from '../../src/dispatch/store.js';
import { dispatchList } from '../../src/dispatch/types.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers } from '../support/fake-plivo.js';
import { CARRIER_TOKEN, fakeInstall, SLUG } from '../support/fake-providers.js';
import { sampleList, storeConnections, withStore } from './support.js';

const list = sampleList({
  channel: 'call',
  wording: 'Hello {name} & <Dial>.',
  people: ['1', '2', '9', 'machine'].map((ref, i) => ({ ref, address: '+1415555012' + i, name: 'Quinn' })),
});

it('rejects bulk syntax, duplicate numbers, repeated attempts and links', () => {
  for (const patch of [
    { people: [{ ref: 'p', address: '+14155550111<14155550112' }] },
    { people: list.people.map((p) => ({ ...p, address: '+14155550123' })) },
    { list_ref: undefined },
    { follow_up: { after_days: 1, wording: 'again' } },
    { wording: 'https://example.com' },
  ])
    expect(dispatchList.safeParse({ ...list, ...patch }).success).toBe(false);
});

it('only approved lists dial on the wizard line, screen signed answers and respect opt-outs', async () => {
  const fake = carrier();
  const h = fakeInstall();
  try {
    expect((await h.run(['init', '--answers', plivoAnswers(h)])).err).toBe('');
    await withStore(h.home, (s) => storeConnections(s, []));
    expect((await h.run(['start'])).err).toBe('');
    const transport = loopbackTransport(h.started[0]?.publicUrl ?? '');
    const file = join(h.scratch, 'calls.json');
    writeFileSync(file, JSON.stringify(list));
    const cmd = ['dispatch', 'submit', SLUG, '--file', file];
    const submit = async () =>
      expect(
        (
          await h.run(cmd, {
            confirm: true,
            isTerminal: true,
            ask: async (q: string) => (q.includes('"approve"') ? 'approve' : 'yes'),
          })
        ).err,
      ).toBe('');
    expect((await h.run([...cmd, '--yes'], { isTerminal: false })).exitCode).not.toBe(0);
    expect(fake.dials).toHaveLength(0);
    await submit();
    await submit();
    expect(fake.dials).toHaveLength(4);
    for (const [i, dial] of fake.dials.entries()) {
      const choice = list.people[i]?.ref ?? '';
      expect(dial).toMatchObject({
        from: PLIVO_NUMBER,
        to: '1415555012' + i,
        machine_detection: 'true',
        machine_detection_url: dial.answer_url,
      });
      const leg = randomUUID();
      const post = (suffix: string, extra: Record<string, string> = {}, valid = true) => {
        const params = new URLSearchParams({
          From: PLIVO_NUMBER,
          To: String(dial.to),
          RequestUUID: String(dial.request_uuid),
          CallUUID: leg,
          ...extra,
        });
        params.sort();
        const path = new URL(String(dial.answer_url)).pathname.replace(/outbound$/, suffix);
        const signature = createHmac('sha256', CARRIER_TOKEN)
          .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
          .digest('base64');
        return transport.post({
          path,
          pathSuffix: suffix,
          query: '',
          body: params.toString(),
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-plivo-signature-v3': valid ? signature : 'bad',
            'x-plivo-signature-v3-nonce': 'nonce',
          },
        });
      };
      expect((await post('outbound', {}, false)).status).toBe(403);
      expect((await post('outbound', { RequestUUID: randomUUID() })).body).not.toContain('Quinn');
      expect((await post('outbound')).body).toContain('automated assistant. Hello Quinn &amp; &lt;Dial&gt;');
      const finish = () =>
        choice === 'machine' ? post('outbound', { Machine: 'true' }) : post('screen', { Digits: choice });
      await finish();
      await finish();
    }
    writeFileSync(file, JSON.stringify({ ...list, list_ref: 'again', people: [list.people[2]] }));
    await submit();
    expect(fake.dials).toHaveLength(4);
    const kinds = await withStore(h.home, async (s) => (await listOutcomeRows(s, { limit: 50 })).map((o) => o.kind));
    expect(kinds.slice(8)).toEqual([
      'connected',
      'connected',
      'booked',
      'connected',
      'opted_out',
      'voicemail',
      'skipped',
    ]);
    transport.close();
  } finally {
    await h.close();
    vi.unstubAllGlobals();
  }
}, 60000);
