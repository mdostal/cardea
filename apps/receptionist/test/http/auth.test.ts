import * as crypto from 'node:crypto';
import { readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { createTokenReader, OPERATOR_TOKEN_KEY, rotateToken } from '../../src/home/token.js';
import { bearerToken, tokensMatch } from '../../src/http/auth.js';
import { createPublicServer, PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';
import {
  bearer,
  captureLogger,
  captureRawLogger,
  OTHER_TOKEN,
  operatorServer,
  RECEPTIONISTS,
  TOKEN,
  track,
} from './support.js';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createHash: vi.fn(actual.createHash), timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const STATUS = '/api/v1/status';

describe('R0.7 listeners and trust boundary', () => {
  describe('bearer authentication', () => {
    it('401 without the token', async () => {
      const server = operatorServer();

      const refused = await server.inject({ method: 'GET', url: STATUS });
      expect(refused.statusCode).toBe(401);
      expect(refused.json()).toEqual({ error: 'unauthorized' });
      expect(refused.headers['www-authenticate']).toBe('Bearer');

      const wrong = await server.inject({ method: 'GET', url: STATUS, headers: bearer(OTHER_TOKEN) });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.body).toBe(refused.body);

      const health = await server.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);

      const allowed = await server.inject({ method: 'GET', url: STATUS, headers: bearer(TOKEN) });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json()).toEqual({ receptionists: RECEPTIONISTS });
    });

    it('401 when the token cannot be read, without saying why to the caller', async () => {
      const { log, text } = captureLogger();
      const server = operatorServer({
        log,
        readToken: async () => {
          throw new Error(`unreadable ${TOKEN}`);
        },
      });
      const response = await server.inject({ method: 'GET', url: STATUS, headers: bearer(TOKEN) });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: 'unauthorized' });
      expect(text()).toContain('the operator token could not be read');
      expect(text()).not.toContain(TOKEN);

      const empty = operatorServer({ readToken: async () => '' });
      expect((await empty.inject({ method: 'GET', url: STATUS, headers: bearer('') })).statusCode).toBe(401);
      expect(
        (await empty.inject({ method: 'GET', url: STATUS, headers: { authorization: 'Bearer ' } })).statusCode,
      ).toBe(401);
    });

    it('failed auth is logged without the token', async () => {
      const { log, lines, text } = captureLogger();
      const server = operatorServer({ log });
      const guesses = ['fixture-guess-aaaa-1111', 'fixture-guess-bbbb-2222', 'fixture-guess-cccc-3333'];

      for (const guess of guesses) {
        const response = await server.inject({ method: 'GET', url: STATUS, headers: bearer(guess) });
        expect(response.statusCode).toBe(401);
        expect(response.body).not.toContain(guess);
      }
      await server.inject({ method: 'GET', url: STATUS });
      // A successful request must not put the token in the log either.
      await server.inject({ method: 'GET', url: STATUS, headers: bearer(TOKEN) });

      const failures = lines.map((line) => JSON.parse(line)).filter((r) => r.msg === 'operator authentication failed');
      expect(failures).toHaveLength(4);
      expect(failures[0]).toMatchObject({ method: 'GET', route: STATUS, reason: 'wrong token' });
      expect(failures[3]).toMatchObject({ reason: 'no bearer token in the Authorization header' });
      for (const value of [...guesses, TOKEN, 'Bearer']) expect(text()).not.toContain(value);
    });

    it('bearer is not accepted on the public listener', async () => {
      const open = track(createPublicServer());
      for (const url of [STATUS, '/health', '/', '/public/intake']) {
        const response = await open.inject({ method: 'GET', url, headers: bearer(TOKEN) });
        expect(response.statusCode).toBe(404);
        expect(response.body).toBe(PUBLIC_NOT_FOUND_BODY);
        expect(response.headers['www-authenticate']).toBeUndefined();
      }
    });

    it('compare hashes then timingSafeEqual and never throws', () => {
      const sha256 = (text: string) => crypto.createHash('sha256').update(text, 'utf8').digest();
      vi.mocked(crypto.createHash).mockClear();
      vi.mocked(crypto.timingSafeEqual).mockClear();

      expect(tokensMatch(TOKEN, TOKEN)).toBe(true);
      expect(vi.mocked(crypto.createHash).mock.calls).toEqual([['sha256'], ['sha256']]);
      expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(1);
      const [a, b] = vi.mocked(crypto.timingSafeEqual).mock.calls[0] as [Buffer, Buffer];
      expect(a).toHaveLength(32);
      expect(b).toHaveLength(32);
      expect(a.equals(sha256(TOKEN))).toBe(true);

      vi.mocked(crypto.timingSafeEqual).mockClear();
      expect(tokensMatch(TOKEN, OTHER_TOKEN)).toBe(false);
      // Unequal lengths: timingSafeEqual on the raw strings would throw; on the digests it cannot.
      for (const [presented, expected] of [
        ['x', TOKEN],
        [TOKEN, 'x'],
        ['', TOKEN],
        [`${TOKEN}${TOKEN}${TOKEN}`, TOKEN],
        [TOKEN.slice(0, -1), TOKEN],
      ] as const) {
        expect(() => tokensMatch(presented, expected)).not.toThrow();
        expect(tokensMatch(presented, expected)).toBe(false);
      }
      for (const [x, y] of vi.mocked(crypto.timingSafeEqual).mock.calls as [Buffer, Buffer][]) {
        expect([x.length, y.length]).toEqual([32, 32]);
      }
    });

    it('only the Bearer scheme is accepted', async () => {
      const server = operatorServer();
      const basic = Buffer.from(`operator:${TOKEN}`).toString('base64');
      for (const authorization of [
        `Basic ${basic}`,
        `Token ${TOKEN}`,
        `Digest ${TOKEN}`,
        TOKEN,
        `bearer ${TOKEN}`,
        `BEARER ${TOKEN}`,
        `Bearer  ${TOKEN}`,
        `Bearer ${TOKEN} extra`,
        ` Bearer ${TOKEN}`,
        `Bearer${TOKEN}`,
        'Bearer',
        '',
      ]) {
        const response = await server.inject({ method: 'GET', url: STATUS, headers: { authorization } });
        expect(response.statusCode, JSON.stringify(authorization)).toBe(401);
      }
      expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
      expect(bearerToken([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`])).toBeUndefined();
      expect(bearerToken(undefined)).toBeUndefined();
    });

    it.each([
      ['the application logger', captureLogger],
      ['a logger that prints whole requests', captureRawLogger],
    ])('token in a query string or cookie is rejected (%s)', async (_name, capture) => {
      const { log, text } = capture();
      const server = operatorServer({ log });
      const attempts = [
        { url: `${STATUS}?token=${TOKEN}` },
        { url: `${STATUS}?access_token=${TOKEN}` },
        { url: `${STATUS}?authorization=Bearer%20${TOKEN}` },
        { url: STATUS, headers: { cookie: `token=${TOKEN}` } },
        { url: STATUS, headers: { cookie: `authorization=Bearer ${TOKEN}; other=1` } },
      ];
      for (const attempt of attempts) {
        const response = await server.inject({ method: 'GET', ...attempt });
        expect(response.statusCode, attempt.url).toBe(401);
        expect(response.body).not.toContain(TOKEN);
      }
      // A path no route matches is a 404 that repeats nothing, and is logged without its query string.
      const missing = await server.inject({ method: 'GET', url: `/nowhere?token=${TOKEN}` });
      expect(missing.statusCode).toBe(404);
      expect(missing.body).not.toContain(TOKEN);
      // The health route is open, and its query string is not logged either.
      expect((await server.inject({ method: 'GET', url: `/health?token=${TOKEN}` })).statusCode).toBe(200);

      // A header token that is wrong, and one that is right, stay out of the log as well.
      await server.inject({ method: 'GET', url: STATUS, headers: bearer(OTHER_TOKEN) });
      await server.inject({ method: 'GET', url: STATUS, headers: bearer(TOKEN) });

      expect(text()).toContain('operator authentication failed');
      expect(text()).toContain('request completed');
      expect(text()).not.toContain(TOKEN);
      expect(text()).not.toContain(OTHER_TOKEN);
    });

    it('rotate takes effect on a running service without restart', async () => {
      const file = join(testHomeRoot(), SECRETS_FILE);
      const write = (path: string, token: string) =>
        writeFileSync(path, `OTHER_SECRET=placeholder\n${OPERATOR_TOKEN_KEY}=${token}\n`, { mode: 0o600 });
      write(file, TOKEN);

      const server = operatorServer({ readToken: createTokenReader(file) });
      await server.listen({ host: '127.0.0.1', port: 0 });
      const { port } = server.server.address() as AddressInfo;
      const status = async (token: string) =>
        (await fetch(`http://127.0.0.1:${port}${STATUS}`, { headers: bearer(token) })).status;

      expect(await status(TOKEN)).toBe(200);
      expect(await status(OTHER_TOKEN)).toBe(401);

      // Rotation as the token command does it: a new file renamed over the old one.
      write(`${file}.next`, OTHER_TOKEN);
      renameSync(`${file}.next`, file);
      expect(await status(OTHER_TOKEN)).toBe(200);
      expect(await status(TOKEN)).toBe(401);

      // Rewritten in place with the same length: only the modification time tells the two apart.
      const third = OTHER_TOKEN.replace('two-0002', 'six-0006');
      write(file, third);
      utimesSync(file, new Date(), new Date(Date.now() + 5000));
      expect(await status(third)).toBe(200);
      expect(await status(OTHER_TOKEN)).toBe(401);

      // rotateToken, which `cardea token rotate` calls: the same server takes the new token at once.
      rotateToken(testHomeRoot() as HomePath);
      const rotated = /^CARDEA_OPERATOR_TOKEN=(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
      expect(rotated).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(readFileSync(file, 'utf8')).toContain('OTHER_SECRET=placeholder\n');
      expect(await status(rotated)).toBe(200);
      expect(await status(third)).toBe(401);
    });

    it('the token reader fails when the file or the token is missing, and recovers', async () => {
      const file = join(testHomeRoot(), SECRETS_FILE);
      const read = createTokenReader(file);
      await expect(read()).rejects.toThrow(/secrets\.env could not be read/);
      writeFileSync(file, 'OTHER_SECRET=placeholder\n', { mode: 0o600 });
      await expect(read()).rejects.toThrow(/No operator token in .*secrets\.env/);
      writeFileSync(file, `${OPERATOR_TOKEN_KEY}=${TOKEN}\n`, { mode: 0o600 });
      await expect(read()).resolves.toBe(TOKEN);
    });
  });
});
