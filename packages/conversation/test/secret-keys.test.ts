import { describe, expect, it } from 'vitest';
import {
  assertSecretValue,
  decodeSecretKey,
  encodeSecretKey,
  INSTALL_SCOPE,
  parseSecretKey,
  SECRET_ENV_PREFIX,
  secretKey,
} from '../src/index.js';

/** The encoded name of a raw key, or undefined when the key fails the grammar. */
function encodeOrUndefined(raw: string): string | undefined {
  try {
    return encodeSecretKey(parseSecretKey(raw));
  } catch {
    return undefined;
  }
}

describe('secret key grammar and encoding (B4.11)', () => {
  it('collision pairs resolve to distinct keys', () => {
    const pairs: [string, string][] = [
      ['a-b/x.y/N', 'a/b-x/y.N'],
      ['a-b/x.y-z/N', 'a-b/x.y/Z_N'],
      ['a/x.y/B_N', 'a-b/x.y/N'],
      ['a1/x.y/N', 'a/x.y1/N'],
      ['ab/x.y/N', 'a-b/x.y/N'],
      ['a/x.y-p/N', 'a/x.y/P_N'],
    ];
    for (const [left, right] of pairs) {
      const a = encodeOrUndefined(left);
      const b = encodeOrUndefined(right);
      // Either one side fails the grammar or both encode to different names.
      if (a !== undefined && b !== undefined) expect(a, `${left} vs ${right}`).not.toBe(b);
    }
    expect(encodeOrUndefined('a/b-x/y.N')).toBeUndefined();
    expect(encodeOrUndefined('a-b/x.y-z/N')).not.toBe(encodeOrUndefined('a-b/x.y/Z_N'));
    expect(encodeSecretKey(parseSecretKey('a-b/x.y/N'))).toBe(`${SECRET_ENV_PREFIX}A_HB__X_PY__N`);
  });

  it('install scope cannot collide with a slug', () => {
    const install = encodeSecretKey(secretKey(INSTALL_SCOPE, 'llm.openai', 'API_KEY'));
    expect(install).toBe(`${SECRET_ENV_PREFIX}_X__LLM_POPENAI__API_KEY`);
    for (const slug of ['x', 'install', '-install', 'x-', 'a-x', '_install', 'X']) {
      const name = encodeOrUndefined(`${slug}/llm.openai/API_KEY`);
      if (slug === '_install') continue;
      expect(name, slug).not.toBe(install);
    }
    // A slug never starts with "-", so no scope encodes to a leading escape other than _X.
    expect(encodeOrUndefined('-x/llm.openai/API_KEY')).toBeUndefined();
    expect(encodeOrUndefined('_x/llm.openai/API_KEY')).toBeUndefined();
  });

  it('encoding round-trips', () => {
    const keys = [
      'studio/secrets.local/PROBE',
      '_install/llm.openai/API_KEY',
      'a-b-c/x.y-z-1/N1_B2_C3',
      '0/a.0/A',
      `${'a'.repeat(32)}/memory.sqlite/SIGNING_SECRET`,
    ];
    for (const raw of keys) {
      const key = parseSecretKey(raw);
      const name = encodeSecretKey(key);
      expect(name).toMatch(/^[A-Z0-9_]+$/);
      expect(decodeSecretKey(name)).toEqual(key);
    }
    // Non-canonical or foreign names decode to nothing.
    for (const name of [
      'CARDEA_OPERATOR_TOKEN',
      `${SECRET_ENV_PREFIX}STUDIO__SECRETS_PLOCAL`,
      `${SECRET_ENV_PREFIX}STUDIO__SECRETS_PLOCAL__PROBE_`,
      `${SECRET_ENV_PREFIX}STUDIO__SECRETS_QLOCAL__PROBE`,
      `${SECRET_ENV_PREFIX}studio__SECRETS_PLOCAL__PROBE`,
      `${SECRET_ENV_PREFIX}_HSTUDIO__SECRETS_PLOCAL__PROBE`,
      `${SECRET_ENV_PREFIX}STUDIO__SECRETS_PLOCAL__PRO__BE`,
      `${SECRET_ENV_PREFIX}STUDIO___PSECRETS__PROBE`,
    ]) {
      expect(decodeSecretKey(name), name).toBeUndefined();
    }
  });

  it.each([
    ['newline in name', 'studio/secrets.local/PRO\nBE'],
    ['NUL in name', 'studio/secrets.local/PRO\0BE'],
    ['= in name', 'studio/secrets.local/PRO=BE'],
    ['/ in name', 'studio/secrets.local/PRO/BE'],
    ['newline in scope', 'stu\ndio/secrets.local/PROBE'],
    ['NUL in scope', 'stu\0dio/secrets.local/PROBE'],
    ['= in scope', 'stu=dio/secrets.local/PROBE'],
    ['newline in adapter', 'studio/secrets.lo\ncal/PROBE'],
    ['= in adapter', 'studio/secrets.lo=cal/PROBE'],
    ['carriage return in name', 'studio/secrets.local/PROBE\r'],
  ])('forbidden characters are rejected: %s', (_label, raw) => {
    expect(() => parseSecretKey(raw)).toThrow();
  });

  it.each([
    ['newline in value', 'a\nb'],
    ['trailing newline in value', 'ab\n'],
    ['carriage return in value', 'a\rb'],
    ['NUL in value', 'a\0b'],
  ])('forbidden characters are rejected: %s', (_label, value) => {
    expect(() => assertSecretValue(value)).toThrow(/newline, carriage return or NUL/);
    try {
      assertSecretValue(value);
    } catch (error) {
      expect((error as Error).message).not.toContain(value);
    }
  });

  // PANT-2344: provider keys are base64-like, so `=`, `/` and `+` belong in a value.
  it.each([
    ['= in value', 'a=b'],
    ['/ in value', 'a/b'],
    ['base64-like value', 'placeholder/value==with+chars'],
    ['spaces, quotes and #', ' "a b" # \'c\' '],
    ['empty value', ''],
  ])('a single-line value is accepted: %s', (_label, value) => {
    expect(() => assertSecretValue(value)).not.toThrow();
  });

  it('a value that is not a string is rejected', () => {
    expect(() => assertSecretValue(undefined as unknown as string)).toThrow(/must be a string/);
  });

  it('rejects grammar failures in every component', () => {
    for (const raw of [
      'Studio/secrets.local/PROBE',
      `${'a'.repeat(33)}/secrets.local/PROBE`,
      'studio/secrets/PROBE',
      'studio/Secrets.local/PROBE',
      'studio/secrets.local/probe',
      'studio/secrets.local/PRO__BE',
      'studio/secrets.local/PROBE_',
      'studio/secrets.local/_PROBE',
      'studio/secrets.local/1PROBE',
      'studio/secrets.local',
      '',
    ]) {
      expect(() => parseSecretKey(raw), raw).toThrow();
    }
  });
});
