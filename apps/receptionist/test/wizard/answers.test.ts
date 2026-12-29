// The answers file (R0.5, R0.16, B6.4, B6.13, B6.14): a scripted run's answers, read strictly. A
// protected value is never written inline; it is named as a `<field>_FILE` reference to a private
// file outside any git work tree.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { ADAPTERS } from '../../src/adapters/index.js';
import { CAPABILITY_IDS } from '../../src/capabilities.js';
import { AnswersFileError, loadAnswersFile, parseAnswers, SECRET_FILE_MAX_BYTES } from '../../src/wizard/answers.js';
import { fakeAccess, USER_SID } from '../support/fake-access.js';
import { testRegistry } from './support.js';

/** A stand-in for a protected value; it is not a real key of anything. */
const FAKE_VALUE = 'placeholder-account-value-0001';

const BASE = ['slug: studio', 'brand: Example Studio', 'recording:', '  audio_default: true'];

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'answers-'));
}

function writeAnswers(dir: string, lines: readonly string[]): string {
  const path = join(dir, 'answers.yaml');
  writeFileSync(path, `${lines.join('\n')}\n`);
  return path;
}

/** A private file holding one protected value. */
function secretFile(dir: string, name = 'account.key', mode = 0o600): string {
  const path = join(dir, name);
  writeFileSync(path, `${FAKE_VALUE}\n`);
  chmodSync(path, mode);
  return path;
}

function refusal(load: () => unknown): AnswersFileError {
  try {
    load();
  } catch (error) {
    if (error instanceof AnswersFileError) return error;
    throw error;
  }
  throw new Error('the answers file was accepted');
}

const NUMBERS = ['adapters:', '  numbers: numbers.alpha', 'numbers.alpha:', '  plan: national'];

describe('R0.16 answers file (B6.4)', () => {
  it('a complete answers file loads; a protected value comes only from its _FILE reference', () => {
    const dir = scratch();
    const key = secretFile(dir);
    const loaded = loadAnswersFile(
      writeAnswers(dir, [...BASE, ...NUMBERS, `  ACCOUNT_KEY_FILE: ${key}`]),
      testRegistry(),
    );
    expect(loaded.answers).toEqual({
      slug: 'studio',
      brand: 'Example Studio',
      'recording.audio_default': true,
      'adapters.numbers': 'numbers.alpha',
      'numbers.alpha.plan': 'national',
    });
    expect([...loaded.secrets.keys()]).toEqual(['numbers.alpha.ACCOUNT_KEY']);
    expect(loaded.secrets.get('numbers.alpha.ACCOUNT_KEY')?.reveal()).toBe(FAKE_VALUE);
    expect(JSON.stringify(loaded)).not.toContain(FAKE_VALUE);
  });

  it('given an answers file with a missing required field, when loaded, then it is rejected naming the field', () => {
    const dir = scratch();
    const noBrand = refusal(() =>
      loadAnswersFile(writeAnswers(dir, ['slug: studio', 'recording:', '  audio_default: true']), testRegistry()),
    );
    expect(noBrand.field).toBe('brand');
    expect(noBrand.message).toContain('brand is required (Business or personal name)');

    // An empty answer is no answer.
    const emptyBrand = refusal(() =>
      loadAnswersFile(
        writeAnswers(dir, ['slug: studio', 'brand:', 'recording:', '  audio_default: true']),
        testRegistry(),
      ),
    );
    expect(emptyBrand.field).toBe('brand');

    // An adapter's own required field, once that adapter is chosen.
    const noKey = refusal(() => loadAnswersFile(writeAnswers(dir, [...BASE, ...NUMBERS]), testRegistry()));
    expect(noKey.field).toBe('numbers.alpha.ACCOUNT_KEY');
    expect(noKey.message).toContain('numbers.alpha.ACCOUNT_KEY_FILE');

    // The recording question has no default a file can fall back on.
    const noRecording = refusal(() =>
      loadAnswersFile(writeAnswers(dir, ['slug: studio', 'brand: Example Studio']), testRegistry()),
    );
    expect(noRecording.field).toBe('recording.audio_default');
  });

  it('given an answers file with an inline secret, when loaded, then it is rejected naming the field', () => {
    const dir = scratch();
    const error = refusal(() =>
      loadAnswersFile(writeAnswers(dir, [...BASE, ...NUMBERS, `  ACCOUNT_KEY: ${FAKE_VALUE}`]), testRegistry()),
    );
    expect(error.field).toBe('numbers.alpha.ACCOUNT_KEY');
    expect(error.message).toContain('is a protected value');
    expect(error.message).toContain('numbers.alpha.ACCOUNT_KEY_FILE');
    expect(error.message).not.toContain(FAKE_VALUE);
  });

  it('given an answers file with a token-shaped value, when loaded, then it is rejected naming the field', () => {
    const dir = scratch();
    // Built from parts so the repository's own token scan does not read these lines as tokens.
    const shaped = [`sk-${'ant-'}${'a1B2'.repeat(8)}`, `gh${'p_'}${'Z9y8'.repeat(9)}`, 'f00d'.repeat(8)];
    for (const value of shaped) {
      const error = refusal(() => loadAnswersFile(writeAnswers(dir, [...BASE, `blurb: ${value}`]), testRegistry()));
      expect(error.field).toBe('blurb');
      expect(error.message).toContain('looks like a key or token');
      expect(error.message).not.toContain(value);
    }
    // Ordinary text, a long slug-like name included, is not token-shaped.
    const fine = loadAnswersFile(
      writeAnswers(dir, [
        'slug: studio',
        'brand: Example Studio',
        'blurb: example-design-consulting-studio-2026',
        'recording:',
        '  audio_default: false',
      ]),
      testRegistry(),
    );
    expect(fine.answers.blurb).toBe('example-design-consulting-studio-2026');
  });
});

describe('R0.5 answers file secret references (B6.13)', () => {
  const KEY = 'numbers.alpha.ACCOUNT_KEY';
  const cases: { name: string; reason: string; target(dir: string): string }[] = [
    { name: 'group-readable', reason: 'readable by group or others', target: (dir) => secretFile(dir, 'k', 0o640) },
    { name: 'world-readable', reason: 'readable by group or others', target: (dir) => secretFile(dir, 'k', 0o604) },
    {
      name: 'a symlink',
      reason: 'is a symbolic link',
      target: (dir) => {
        const link = join(dir, 'link.key');
        symlinkSync(secretFile(dir), link);
        return link;
      },
    },
    {
      name: 'inside a git work tree',
      reason: 'inside a git work tree',
      target: (dir) => {
        const repo = join(dir, 'repo');
        mkdirSync(join(repo, '.git'), { recursive: true });
        mkdirSync(join(repo, 'keys'));
        return secretFile(join(repo, 'keys'));
      },
    },
    {
      name: 'larger than the cap',
      reason: `larger than ${SECRET_FILE_MAX_BYTES} bytes`,
      target: (dir) => {
        const path = join(dir, 'big.key');
        writeFileSync(path, 'x'.repeat(SECRET_FILE_MAX_BYTES + 1));
        chmodSync(path, 0o600);
        return path;
      },
    },
    {
      name: 'not a regular file',
      reason: 'is not a regular file',
      target: (dir) => {
        const path = join(dir, 'a-directory');
        mkdirSync(path, { mode: 0o700 });
        return path;
      },
    },
    { name: 'missing', reason: 'does not exist', target: (dir) => join(dir, 'nothing-here.key') },
  ];

  it.each(cases)(
    'file reference target rules: a target that is $name is rejected naming the field and the reason',
    ({ reason, target }) => {
      const dir = scratch();
      const path = target(dir);
      const error = refusal(() =>
        loadAnswersFile(writeAnswers(dir, [...BASE, ...NUMBERS, `  ACCOUNT_KEY_FILE: ${path}`]), testRegistry()),
      );
      expect(error.field).toBe(`${KEY}_FILE`);
      expect(error.message).toContain(`${KEY}_FILE`);
      expect(error.message).toContain(reason);
      expect(error.message).not.toContain(FAKE_VALUE);
    },
  );

  it('the cap is 64 KiB and a relative reference is read beside the answers file', () => {
    expect(SECRET_FILE_MAX_BYTES).toBe(64 * 1024);
    const dir = scratch();
    secretFile(dir, 'beside.key');
    const loaded = loadAnswersFile(
      writeAnswers(dir, [...BASE, ...NUMBERS, '  ACCOUNT_KEY_FILE: beside.key']),
      testRegistry(),
    );
    expect(loaded.secrets.get(KEY)?.reveal()).toBe(FAKE_VALUE);
  });

  it('a _FILE reference is accepted for a protected field only, and never beside an inline value', () => {
    const dir = scratch();
    const key = secretFile(dir);
    const notSecret = refusal(() =>
      loadAnswersFile(writeAnswers(dir, [...BASE, `brand_FILE: ${key}`]), testRegistry()),
    );
    expect(notSecret.message).toContain('brand_FILE');
    expect(notSecret.message).toContain('unknown key');
  });
});

describe('R0.16 answers file is safe-loaded (B6.14)', () => {
  const cases: { name: string; lines: string[]; position: string; reason: string }[] = [
    { name: 'a tag', lines: ['slug: !!str studio'], position: '1:7', reason: 'tag' },
    { name: 'a custom tag', lines: ['slug: !shell studio'], position: '1:7', reason: 'tag' },
    { name: 'an anchor', lines: ['slug: &name studio', 'brand: Example Studio'], position: '1:7', reason: 'anchor' },
    { name: 'an alias', lines: ['brand: Example Studio', 'blurb: *x'], position: '2:8', reason: 'alias' },
    { name: 'an unknown key', lines: ['slug: studio', 'colour: blue'], position: '2:1', reason: 'unknown key colour' },
    {
      name: 'an unknown nested key',
      lines: ['recording:', '  volume: 3'],
      position: '2:3',
      reason: 'unknown key recording.volume',
    },
    { name: 'a duplicate key', lines: ['slug: studio', 'slug: other'], position: '2:1', reason: 'unique' },
    {
      name: 'a key given twice through nesting',
      lines: ['recording.audio_default: true', 'recording:', '  audio_default: false'],
      position: '3:3',
      reason: 'given twice',
    },
    { name: 'a list', lines: ['slug:', '  - studio'], position: '2:3', reason: 'must be' },
    { name: 'a document that is not a mapping', lines: ['- slug'], position: '1:1', reason: 'mapping' },
  ];

  it.each(cases)(
    'yaml is safe-loaded and strict: $name is rejected naming the position',
    ({ lines, position, reason }) => {
      const dir = scratch();
      const path = writeAnswers(dir, lines);
      const error = refusal(() => loadAnswersFile(path, testRegistry()));
      expect(error.message).toContain(`${path}:${position}`);
      expect(error.message).toContain(reason);
    },
  );
});

describe('R0.16 answers.example.yaml', () => {
  it('holds placeholders only and loads cleanly through the loader', () => {
    const path = fileURLToPath(new URL('../../../../answers.example.yaml', import.meta.url));
    const text = readFileSync(path, 'utf8');
    for (const match of text.matchAll(/[\w.+-]+@([\w.-]+)/g)) expect(match[1]).toMatch(/(^|\.)example\.(com|org|net)$/);
    const registry = createRegistry({ capabilities: CAPABILITY_IDS, adapters: ADAPTERS });
    const loaded = loadAnswersFile(path, registry);
    expect(loaded.answers).toMatchObject({ slug: 'example-studio', brand: 'Example Studio' });
    expect(loaded.secrets.size).toBe(0);
  });
});

describe('a _FILE reference on Windows (PANT-3727)', () => {
  const load = (dir: string, path: string, access: ReturnType<typeof fakeAccess>) =>
    parseAnswers([...BASE, ...NUMBERS, `  ACCOUNT_KEY_FILE: ${path}`].join('\n'), {
      source: join(dir, 'answers.yaml'),
      baseDir: dir,
      registry: testRegistry(),
      access,
    });

  it('is read when its access list is private, whatever its mode', () => {
    const dir = scratch();
    const key = secretFile(dir, 'account.key', 0o666);
    expect(load(dir, key, fakeAccess()).secrets.get('numbers.alpha.ACCOUNT_KEY')?.reveal()).toBe(FAKE_VALUE);
  });

  it('is refused when others may open it, or when Windows cannot say', () => {
    const dir = scratch();
    const key = secretFile(dir);
    const open = fakeAccess({ sddl: { [key]: `O:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FR;;;BU)` } });
    expect(refusal(() => load(dir, key, open)).message).toContain(
      `${key} is not private (Users may open it); run icacls "${key}" /inheritance:r`,
    );
    const blind = fakeAccess({
      readSddl: () => {
        throw new Error('no answer');
      },
    });
    expect(refusal(() => load(dir, key, blind)).message).toContain('cannot be checked for who may open it (no answer)');
  });
});
