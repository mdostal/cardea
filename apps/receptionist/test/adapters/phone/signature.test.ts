// S1.93: every carrier webhook is authenticated before anything else happens. A request with no
// signature, or one made with another token, gets 403 with no body and creates nothing.
import twilio from 'twilio';
import { describe, expect, it } from 'vitest';
import { parseFormBody, verifyTwilioRequest } from '../../../src/adapters/channel/phone-twilio/signature.js';
import {
  findAll,
  OTHER_AUTH_TOKEN,
  TEST_AUTH_TOKEN,
  TEST_PUBLIC_URL,
  TEST_ROUTE_ID,
} from '../../support/fake-carrier.js';
import { FAKE_CALLER } from '../../support/fake-relay.js';
import { createStubHost } from '../../support/stub-host.js';
import { phoneRig } from './helpers.js';

const URL_VOICE = `${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}/voice`;

describe('phone channel signatures (S1.93)', () => {
  it('voice webhook fails closed', async () => {
    const host = createStubHost({ replies: ['Hello.'] });
    const { channel, carrier, warnings } = phoneRig({ host });

    const missing = await carrier.call({ send: { signature: null } });
    const other = await carrier.call({ send: { token: OTHER_AUTH_TOKEN } });
    const empty = await carrier.call({ send: { signature: '' } });
    for (const refused of [missing, other, empty]) {
      expect(refused.answer).toEqual({ status: 403, body: '', twiml: undefined });
    }
    // Nothing was created for them: no call in the table, no conversation, nothing logged about them.
    expect(channel.activeCalls()).toBe(0);
    expect(host.sessions).toHaveLength(0);
    expect(warnings).toEqual([]);

    const valid = await carrier.call();
    expect(valid.answer.status).toBe(200);
    const relay = valid.relayNode;
    expect(relay?.attrs.url).toBe(`wss://cardea.example.com/ws/${TEST_ROUTE_ID}/relay`);
    expect(relay?.attrs.welcomeGreeting).toMatch(/automated assistant for Example Studio/);
    expect(valid.relayParameters).toEqual({ mode: 'screen' });
    expect(valid.answer.twiml && findAll(valid.answer.twiml, 'Connect')[0]?.attrs.action).toBe(
      `${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}/action`,
    );
    expect(channel.activeCalls()).toBe(1);
    // The caller's number is in no answer.
    expect(valid.answer.body).not.toContain(FAKE_CALLER.slice(1));
  });

  it('every other webhook fails closed too', async () => {
    const { carrier, channel } = phoneRig({ host: createStubHost({ replies: ['Hello.'] }) });
    const call = await carrier.call();
    for (const suffix of ['action', 'whisper', 'dial-result', 'companion']) {
      const params = { CallSid: call.callSid, Digits: '1', DialCallStatus: 'completed', HandoffData: '{}' };
      expect(await carrier.post(suffix, params, { signature: null })).toMatchObject({ status: 403, body: '' });
      expect(await carrier.post(suffix, params, { token: OTHER_AUTH_TOKEN })).toMatchObject({ status: 403, body: '' });
    }
    // A signature made for one route's URL does not open another.
    const params = { CallSid: call.callSid };
    const forVoice = carrier.sign(URL_VOICE, params);
    expect(await carrier.post('action', params, { signature: forVoice })).toMatchObject({ status: 403 });
    expect(channel.activeCalls()).toBe(1);
  });

  it('refuses when the token or the public address is not set', async () => {
    const noToken = phoneRig({ host: createStubHost({ replies: [] }), authToken: async () => undefined });
    expect((await noToken.carrier.call()).answer.status).toBe(403);
    const noAddress = phoneRig({ host: createStubHost({ replies: [] }), publicBaseUrl: undefined });
    expect((await noAddress.carrier.call()).answer.status).toBe(403);
    const plainHttp = phoneRig({ host: createStubHost({ replies: [] }), publicBaseUrl: 'http://cardea.example.com' });
    expect((await plainHttp.carrier.call()).answer.status).toBe(403);
  });

  it('verifyTwilioRequest checks the URL, every parameter and the token', () => {
    const params = { CallSid: 'call-fixture-0001', From: FAKE_CALLER };
    const signatureHeader = twilio.getExpectedTwilioSignature(TEST_AUTH_TOKEN, URL_VOICE, params);
    const ok = { url: URL_VOICE, params, signatureHeader, authToken: TEST_AUTH_TOKEN };
    expect(verifyTwilioRequest(ok)).toBe(true);

    expect(verifyTwilioRequest({ ...ok, params: { ...params, From: '+15555550102' } })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, params: { ...params, Extra: '1' } })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, url: `${URL_VOICE}?x=1` })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, url: URL_VOICE.replace('/voice', '/action') })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, authToken: OTHER_AUTH_TOKEN })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, authToken: undefined })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, authToken: '' })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, signatureHeader: undefined })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, signatureHeader: '' })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, signatureHeader: [signatureHeader, signatureHeader] })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, signatureHeader: `${signatureHeader.slice(0, -2)}AA` })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, settingsHeader: 'algorithm=HMAC_MD5' })).toBe(false);
    expect(verifyTwilioRequest({ ...ok, params: undefined })).toBe(false);
    // The handshake form: no parameters at all.
    const wss = `wss://cardea.example.com/ws/${TEST_ROUTE_ID}/relay`;
    const handshake = twilio.getExpectedTwilioSignature(TEST_AUTH_TOKEN, wss, {});
    expect(verifyTwilioRequest({ url: wss, params: {}, signatureHeader: handshake, authToken: TEST_AUTH_TOKEN })).toBe(
      true,
    );
  });

  it('verifies a raw body through bodySHA256', () => {
    const body = '{"event":"fixture"}';
    const hash = twilio.getExpectedBodyHash(body);
    const url = `${TEST_PUBLIC_URL}/hooks/${TEST_ROUTE_ID}/voice?bodySHA256=${hash}`;
    const signatureHeader = twilio.getExpectedTwilioSignature(TEST_AUTH_TOKEN, url, {});
    const ok = { url, rawBody: body, signatureHeader, authToken: TEST_AUTH_TOKEN };
    expect(verifyTwilioRequest(ok)).toBe(true);
    expect(verifyTwilioRequest({ ...ok, rawBody: '{"event":"other"}' })).toBe(false);
  });

  it('parses a form body keeping repeated names', () => {
    const params = parseFormBody('a=1&b=x%20y&a=2&__proto__=z');
    expect(params.a).toEqual(['1', '2']);
    expect(params.b).toBe('x y');
    expect(Object.getPrototypeOf(params)).toBeNull();
  });
});
