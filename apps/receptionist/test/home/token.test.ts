import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperatorToken, OPERATOR_TOKEN_KEY, readOperatorToken, secretsPath } from '../../src/home/token.js';
import { createLogger } from '../../src/log/logger.js';
import { SECRETS_FILE } from '../support/secrets-file.js';
import { testHomeRoot } from '../support/test-home.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, openSync: vi.fn(actual.openSync), renameSync: vi.fn(actual.renameSync) };
});
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, randomBytes: vi.fn(actual.randomBytes) };
});

const freshHome = () => fs.mkdtempSync(join(process.env.TMPDIR as string, 'token-')) as HomePath;
const tokenIn = (home: HomePath) => readOperatorToken(home).reveal();

describe('operator token', () => {
  let home: HomePath;
  beforeEach(() => {
    home = testHomeRoot() as HomePath;
    vi.mocked(fs.openSync).mockClear();
    vi.mocked(fs.renameSync).mockClear();
    vi.mocked(crypto.randomBytes).mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('token is written exclusively then renamed', () => {
    createOperatorToken(home);

    expect(crypto.randomBytes).toHaveBeenCalledWith(32);
    const opens = vi.mocked(fs.openSync).mock.calls;
    expect(opens).toHaveLength(1);
    const [temp, flags, mode] = opens[0] as [string, number, number];
    expect(dirname(temp)).toBe(home);
    expect(temp).not.toBe(secretsPath(home));
    expect(flags & fs.constants.O_EXCL).toBe(fs.constants.O_EXCL);
    expect(flags & fs.constants.O_CREAT).toBe(fs.constants.O_CREAT);
    expect(mode).toBe(0o600);
    expect(fs.renameSync).toHaveBeenCalledWith(temp, secretsPath(home));
    expect(fs.existsSync(temp)).toBe(false);
    expect(fs.statSync(secretsPath(home)).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(home)).toEqual([SECRETS_FILE]);
  });

  it('stores 32 random bytes that differ across two calls', () => {
    const other = freshHome();
    createOperatorToken(home);
    createOperatorToken(other);
    const first = tokenIn(home);
    const second = tokenIn(other);
    expect(Buffer.from(first, 'base64url')).toHaveLength(32);
    expect(Buffer.from(second, 'base64url')).toHaveLength(32);
    expect(first).not.toBe(second);
    expect(fs.readFileSync(secretsPath(home), 'utf8')).toBe(`${OPERATOR_TOKEN_KEY}=${first}\n`);
  });

  it('never writes the token to stdout, stderr or a log', () => {
    const captured: string[] = [];
    const capture = (chunk: unknown) => {
      captured.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(capture);
    vi.spyOn(process.stderr, 'write').mockImplementation(capture);
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => capture(args.join(' ')));
    }
    const logLines: string[] = [];
    const log = createLogger({
      destination: new Writable({
        write(chunk, _encoding, done) {
          logLines.push(String(chunk));
          done();
        },
      }),
    });

    createOperatorToken(home);
    const token = readOperatorToken(home);
    log.info({ token }, 'operator token created');
    let refusal = '';
    try {
      createOperatorToken(home);
    } catch (error) {
      refusal = String(error);
    }
    vi.restoreAllMocks();

    const value = token.reveal();
    expect(logLines).toHaveLength(1);
    expect(String(token)).toBe('[redacted]');
    for (const text of [...captured, ...logLines, refusal]) expect(text).not.toContain(value);
  });

  it('refuses a second token without overwriting the first', () => {
    createOperatorToken(home);
    const before = fs.readFileSync(secretsPath(home), 'utf8');
    vi.mocked(fs.openSync).mockClear();

    expect(() => createOperatorToken(home)).toThrow(/already exists.*secrets\.env/);
    expect(fs.openSync).not.toHaveBeenCalled();
    expect(fs.readFileSync(secretsPath(home), 'utf8')).toBe(before);
    expect(fs.readdirSync(home)).toEqual([SECRETS_FILE]);
  });

  it('keeps other entries already in secrets.env', () => {
    fs.writeFileSync(secretsPath(home), 'OTHER_SECRET=placeholder', { mode: 0o600 });
    createOperatorToken(home);
    const text = fs.readFileSync(secretsPath(home), 'utf8');
    expect(text).toBe(`OTHER_SECRET=placeholder\n${OPERATOR_TOKEN_KEY}=${tokenIn(home)}\n`);
  });

  it('reading a missing token names the file and the fix', () => {
    expect(() => readOperatorToken(home)).toThrow(new RegExp(`${secretsPath(home)}.*cardea init`));
  });

  it('removes the temp file when the rename fails', () => {
    vi.mocked(fs.renameSync).mockImplementationOnce(() => {
      throw new Error('rename failed');
    });
    expect(() => createOperatorToken(home)).toThrow('rename failed');
    expect(fs.readdirSync(home)).toEqual([]);
  });
});
