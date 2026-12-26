import { Writable } from 'node:stream';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/log/logger.js';
import { redact, redactSecrets } from '../../src/log/redact.js';

const FAKE_SECRET = 'fake-secret-0000-not-real';
const FAKE_BEARER = 'Bearer fake-token-0000';
const FAKE_BODY = 'guest said: call me at the usual number';

// The parsed shape of a log line in these tests.
type LogLine = {
  msg: string;
  [key: string]: unknown;
  req: { headers: Record<string, string> };
  err: Record<string, string>;
};

/** A logger writing into memory, flushed synchronously. */
function capture(): { logger: ReturnType<typeof createLogger>; output: () => string } {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { logger: createLogger({ level: 'trace', destination }), output: () => lines.join('') };
}

describe('redact', () => {
  it('replaces a Secret at any depth', () => {
    const record = { a: Secret.of(FAKE_SECRET), b: { c: [{ d: Secret.of(FAKE_SECRET) }] } };
    expect(redact(record)).toEqual({ a: '[redacted]', b: { c: [{ d: '[redacted]' }] } });
    expect(redact(Secret.of(FAKE_SECRET))).toBe('[redacted]');
  });

  it.each([
    'authorization',
    'Authorization',
    'AUTHORIZATION',
    'cookie',
    'Cookie',
    'body',
    'Body',
    'rawBody',
    'rawbody',
    'payload',
    'PAYLOAD',
    'x-twilio-signature',
    'X-Hub-Signature',
    'x-a-b-signature',
  ])('replaces the value of the key %s', (key) => {
    expect(redact({ headers: { [key]: FAKE_BEARER }, keep: 1 })).toEqual({
      headers: { [key]: '[redacted]' },
      keep: 1,
    });
  });

  it.each(['authorization_url', 'bodyCount', 'x-signature', 'signature', 'x-request-id'])('keeps the key %s', (key) => {
    expect(redact({ [key]: 'value' })).toEqual({ [key]: 'value' });
  });

  it('replaces a body-shaped key even when its value is an object', () => {
    expect(redact({ body: { text: FAKE_BODY, nested: { deep: 1 } } })).toEqual({ body: '[redacted]' });
  });

  it('handles circular values without throwing', () => {
    const record: Record<string, unknown> = { name: 'loop', token: Secret.of(FAKE_SECRET) };
    record.self = record;
    const list: unknown[] = [1];
    list.push(list);
    record.list = list;
    const out = redact(record) as Record<string, unknown>;
    expect(out.name).toBe('loop');
    expect(out.token).toBe('[redacted]');
    expect(out.self).toBe('[circular]');
    expect(out.list).toEqual([1, '[circular]']);
  });

  it('keeps a shared reference that is not circular', () => {
    const shared = { authorization: FAKE_BEARER, keep: 1 };
    expect(redact({ a: shared, b: shared })).toEqual({
      a: { authorization: '[redacted]', keep: 1 },
      b: { authorization: '[redacted]', keep: 1 },
    });
  });

  it('does not mutate its input', () => {
    const secret = Secret.of(FAKE_SECRET);
    const input = { headers: { authorization: FAKE_BEARER }, body: FAKE_BODY, list: [secret], keep: 'yes' };
    const before = structuredClone({ ...input, list: ['secret'] });
    redact(input);
    expect({ ...input, list: ['secret'] }).toEqual(before);
    expect(input.list[0]).toBe(secret);
    expect(input.headers.authorization).toBe(FAKE_BEARER);
    expect(input.body).toBe(FAKE_BODY);
  });

  it('passes primitives through and keeps errors readable', () => {
    expect(redact('text')).toBe('text');
    expect(redact(3)).toBe(3);
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeUndefined();
    const error = Object.assign(new Error('boom'), { body: FAKE_BODY });
    const out = redact(error) as Record<string, unknown>;
    expect(out.message).toBe('boom');
    expect(out.name).toBe('Error');
    expect(out.body).toBe('[redacted]');
  });
});

describe('redactSecrets', () => {
  it('keeps the text a pending approval applies, and only that (PANT-3524)', () => {
    const input = { body: FAKE_BODY, payload: 'kept', authorization: FAKE_BEARER, key: Secret.of(FAKE_SECRET) };
    expect(redactSecrets(input)).toEqual({
      body: FAKE_BODY,
      payload: 'kept',
      authorization: '[redacted]',
      key: '[redacted]',
    });
  });
});

describe('createLogger', () => {
  it('fake secret and body never reach the log', () => {
    const { logger, output } = capture();
    logger.info(
      {
        apiKey: Secret.of(FAKE_SECRET),
        req: { headers: { Authorization: FAKE_BEARER, cookie: 'session=fake', 'X-Twilio-Signature': 'fakesig' } },
        body: FAKE_BODY,
        nested: { rawBody: FAKE_BODY, payload: { text: FAKE_BODY } },
      },
      'inbound %s',
      Secret.of(FAKE_SECRET),
    );
    const text = output();
    for (const leaked of [FAKE_SECRET, FAKE_BEARER, 'fake-token-0000', 'session=fake', 'fakesig', FAKE_BODY]) {
      expect(text).not.toContain(leaked);
    }
    const line = JSON.parse(text.trim()) as LogLine;
    expect(line.msg).toBe('inbound [redacted]');
    expect(line.apiKey).toBe('[redacted]');
    expect(line.req.headers.Authorization).toBe('[redacted]');
    expect(line.req.headers.cookie).toBe('[redacted]');
    expect(line.req.headers['X-Twilio-Signature']).toBe('[redacted]');
    expect(line.body).toBe('[redacted]');
    expect(line.nested).toEqual({ rawBody: '[redacted]', payload: '[redacted]' });
  });

  it('redacts child bindings and error properties', () => {
    const { logger, output } = capture();
    const error = Object.assign(new Error('upstream failed'), { body: FAKE_BODY });
    logger.child({ authorization: FAKE_BEARER, token: Secret.of(FAKE_SECRET) }).error({ err: error }, 'failed');
    const text = output();
    for (const leaked of [FAKE_SECRET, FAKE_BEARER, FAKE_BODY]) expect(text).not.toContain(leaked);
    const line = JSON.parse(text.trim()) as LogLine;
    expect(line.authorization).toBe('[redacted]');
    expect(line.token).toBe('[redacted]');
    expect(line.err.message).toBe('upstream failed');
    expect(line.err.body).toBe('[redacted]');
  });

  it('logs a circular record without throwing', () => {
    const { logger, output } = capture();
    const record: Record<string, unknown> = { body: FAKE_BODY };
    record.self = record;
    expect(() => logger.info(record, 'loop')).not.toThrow();
    expect(output()).not.toContain(FAKE_BODY);
    expect(JSON.parse(output().trim()).msg).toBe('loop');
  });
});
