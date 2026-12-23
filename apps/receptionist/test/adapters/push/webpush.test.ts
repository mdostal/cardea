import { createECDH } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createWebPushAdapter,
  encryptForSubscription,
  generateVapidKeys,
  validVapidKeys,
} from '../../../src/adapters/push/webpush.js';
import { createFakePushService } from '../../support/fake-push.js';

describe('s12-push: the webpush adapter', () => {
  it('encrypts as RFC 8291 appendix A says', () => {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'));
    const body = encryptForSubscription(
      {
        p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      Buffer.from('When I grow up, I want to be a watermelon'),
      { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), ecdh },
    );
    expect(body.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('encrypts the body for the browser and signs the request with the VAPID key', async () => {
    const service = createFakePushService();
    const vapid = generateVapidKeys();
    expect(validVapidKeys(vapid)).toBe(true);
    const push = createWebPushAdapter({ vapid, subject: 'mailto:operator@example.test', fetch: service.fetch });
    const target = service.subscribe();

    const result = await push.send(target, { kind: 'approval', id: 'a1', extra: 'caller text' } as never);

    expect(result).toBe('sent');
    expect(service.sent).toHaveLength(1);
    const [sent] = service.sent;
    expect(sent?.body.includes(Buffer.from('approval'))).toBe(false);
    expect(service.decrypt(sent as never)).toEqual({ kind: 'approval', id: 'a1' });
    expect(service.signedBy(sent as never, vapid.publicKey)).toBe(true);
    expect(service.signedBy(sent as never, generateVapidKeys().publicKey)).toBe(false);
  });

  it('reports a subscription the push service no longer has as gone', async () => {
    const service = createFakePushService();
    const push = createWebPushAdapter({
      vapid: generateVapidKeys(),
      subject: 'mailto:operator@example.test',
      fetch: service.fetch,
    });
    const target = service.subscribe();
    service.expire(target.endpoint);
    expect(await push.send(target, { kind: 'message', id: 'm1' })).toBe('gone');
  });

  it('never rejects: a push that cannot be sent is failed', async () => {
    const push = createWebPushAdapter({
      vapid: generateVapidKeys(),
      subject: 'mailto:operator@example.test',
      fetch: (async () => {
        throw new Error('offline');
      }) as typeof fetch,
    });
    const target = createFakePushService().subscribe();
    expect(await push.send(target, { kind: 'booking', id: 'b1' })).toBe('failed');
    expect(await push.send({ ...target, keys: { p256dh: 'bad', auth: 'bad' } }, { kind: 'booking', id: 'b1' })).toBe(
      'failed',
    );
  });
});
