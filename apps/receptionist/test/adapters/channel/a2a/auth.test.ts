// C4.64: every request to the endpoint needs the token of a peer. Whatever is wrong with a request that
// has none, the answer is the same, and after ten of them in a minute it is 429, for those alone.
import { afterEach, describe, expect, it } from 'vitest';
import { NOT_FOUND_BODY, RATE_LIMITED_BODY } from '../../../../src/adapters/channel/a2a/endpoint.js';
import { PUBLIC_NOT_FOUND_BODY, PUBLIC_RATE_LIMITED_BODY } from '../../../../src/http/public.js';
import { message, rigs } from './rig.js';

const { make, closeAll } = rigs();
afterEach(closeAll);

describe('C4.64 the peer token', () => {
  it('every request needs a peer token', async () => {
    const r = await make();
    const good = await r.peer('Good agent');
    const gone = await r.peer('Former agent');
    await r.peers.remove(r.home, { slug: r.slug, peer: gone.id }, r.by);
    const ask = (token?: string) => r.rpc('message/send', { message: message('Hello.') }, { token });

    const refused = [await ask(), await ask(`${good.token.slice(0, -2)}xx`), await ask(gone.token), await ask(good.id)];
    // Not a bearer token at all, and a body that is no JSON: the token is looked at first.
    refused.push(await r.post('{', { authorization: `Basic ${good.token}` }));
    for (const answer of refused)
      expect(answer).toEqual({ status: 401, raw: refused[0]?.raw, body: expect.anything() });
    expect(refused[0]?.body).toEqual({ error: 'unauthorized' });

    for (let n = refused.length; n < 10; n += 1) expect((await ask()).status).toBe(401);
    const limited = await ask('wrong');
    expect(limited.status).toBe(429);
    expect(limited.raw).toBe(RATE_LIMITED_BODY);
    expect((await ask(good.token)).status).toBe(200);
    expect((await ask('wrong')).status).toBe(429);
    r.time.elapse(60_000);
    expect((await ask('wrong')).status).toBe(401);

    expect(r.ofType('session.started')).toHaveLength(1);
    expect(r.model.requests).toHaveLength(1);
    // A stranger cannot fill the audit log: one row for a minute of failures.
    expect((await r.requests()).map((row) => [row.subject_id, row.method, row.reason])).toEqual([
      [null, 'none', 'unauthorized'],
      [good.id, 'send', 'completed'],
      [null, 'none', 'unauthorized'],
    ]);
  });

  it('its refusals look like those of the public listener', () => {
    expect(NOT_FOUND_BODY).toBe(PUBLIC_NOT_FOUND_BODY);
    expect(RATE_LIMITED_BODY).toBe(PUBLIC_RATE_LIMITED_BODY);
  });
});
