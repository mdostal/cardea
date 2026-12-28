// J3.103: what comes in on the public route counts only with the service's signature, made just now,
// about a bot this receptionist has in a meeting, and only once.
import { describe, expect, it, vi } from 'vitest';
import { FRESH_MS } from '../../../src/adapters/channel/meet-hosted/signature.js';
import { said } from '../../support/fake-hosted-bot.js';
import { hostedRig } from './rig.js';

const GUEST = { id: 7, name: 'Sam Example' };
const OTHER_SECRET = `whsec_${Buffer.from('another-secret-of-somebody').toString('base64')}`;

describe('who may tell the receptionist what was said (J3.103)', () => {
  it('only the service, only our bot, only once', async () => {
    const rig = hostedRig();
    const { heard, botId } = await rig.inside();
    const line = said(botId, GUEST, 'Good morning everyone', 3);
    const parse = vi.spyOn(JSON, 'parse');

    const late = rig.now() - FRESH_MS / 1000 - 1;
    const early = rig.now() + FRESH_MS / 1000 + 2;
    const refused = [
      { secret: OTHER_SECRET },
      { signature: null },
      { signature: 'v1,' },
      { signature: 'v1,AAAA v2,BBBB' },
      { at: late },
      { at: early },
      { id: '' },
    ];
    for (const how of refused) expect(await rig.send(line, how), JSON.stringify(how)).toBe(401);
    // Refused before anything in it is read.
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
    expect(await rig.send(said('00000000-0000-4000-8000-999999999999', GUEST, 'Not from here', 4))).toBe(404);
    expect(await rig.send('not json')).toBe(404);
    expect(await rig.send({ event: 'transcript.data' })).toBe(404);
    await rig.pass(1_000);
    expect(heard).toEqual([]);

    expect(await rig.send(line, { id: 'msg-the-one' })).toBe(204);
    expect(await rig.send(line, { id: 'msg-the-one' })).toBe(204);
    await rig.pass(1_000);
    expect(heard).toEqual([{ text: 'Good morning everyone', speaker: 'Sam Example' }]);
  });

  it('a second signature counts while the secret is being changed', async () => {
    const rig = hostedRig();
    const { heard, botId } = await rig.inside();
    const line = said(botId, GUEST, 'Still here', 5);
    const { createHmac } = await import('node:crypto');
    const at = rig.now();
    const { HOSTED_SIGNING } = await import('../../support/fake-hosted-bot.js');
    const key = Buffer.from(HOSTED_SIGNING.slice(6), 'base64');
    const good = createHmac('sha256', key)
      .update(`msg-two.${at}.${JSON.stringify(line)}`)
      .digest('base64');
    expect(await rig.send(line, { id: 'msg-two', at, signature: `v1,${'A'.repeat(43)}= v1,${good}` })).toBe(204);
    await rig.pass(1_000);
    expect(heard).toHaveLength(1);
  });

  it('two meetings of a receptionist share the route, and each hears its own', async () => {
    const rig = hostedRig();
    const first = await rig.inside();
    const other = hostedRig({ bots: rig.deps.bots, fetchImpl: rig.service.fetch });
    const result = await other.join('meeting-hosted-0002');
    if (result.state !== 'joined' || result.media.kind !== 'text') throw new Error('not joined');
    const heard: string[] = [];
    result.media.onUtterance(({ text }) => void heard.push(text));
    const second = rig.service.bots[1]?.id as string;
    // Whichever of the two answers the route.
    expect(await rig.send(said(second, GUEST, 'For the second one', 1))).toBe(204);
    expect(await other.send(said(first.botId, GUEST, 'For the first one', 1))).toBe(204);
    await rig.pass(1_000);
    other.clock.elapse(1_000);
    expect(first.heard.map(({ text }) => text)).toEqual(['For the first one']);
    expect(heard).toEqual(['For the second one']);

    // After it left, what is still on its way is taken and dropped, so that it is not sent again.
    await first.media.close();
    expect(await rig.send(said(first.botId, GUEST, 'Too late', 9))).toBe(204);
    await rig.pass(1_000);
    expect(first.heard).toHaveLength(1);
  });
});
