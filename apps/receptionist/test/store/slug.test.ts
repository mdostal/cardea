import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { listSourceFiles, parseFile } from '../../../../test/support/source-scan.js';
import {
  containedReceptionistDir,
  containedWorkDir,
  ensureReceptionistsRoot,
  type HomePath,
  isStrictlyInside,
  makeReceptionistDirExclusive,
  parseSlug,
  RECEPTIONISTS_DIR,
  RESERVED_SLUGS,
  type ReceptionistDir,
  type Slug,
} from '../../src/store/slug.js';

// Lets one test make realpath report an escape that symlink refusal would otherwise prevent.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, realpathSync: vi.fn(actual.realpathSync) };
});

const appSrc = fileURLToPath(new URL('../../src', import.meta.url));

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
});
afterEach(async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  vi.mocked(fs.realpathSync).mockImplementation(actual.realpathSync);
});

/** A fresh CARDEA_HOME under TMPDIR with an empty receptionists directory. */
function freshHome(): HomePath {
  const home = fs.mkdtempSync(join(tmpdir(), 'cardea-home-'));
  scratch.push(home);
  fs.mkdirSync(join(home, 'receptionists'));
  return home as HomePath;
}

function slug(input: string): Slug {
  const parsed = parseSlug(input);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.slug;
}

describe('parseSlug', () => {
  it.each(['studio', 'personal-2', 'a'.repeat(32), 'a', '0', 'a-b-c'])('accepts %j', (input) => {
    expect(parseSlug(input)).toEqual({ ok: true, slug: input });
  });

  it.each([
    ['33 characters', 'a'.repeat(33)],
    ['an empty string', ''],
    ['a leading hyphen', '-studio'],
  ])('rejects %s', (_label, input) => {
    const result = parseSlug(input);
    expect(result.ok).toBe(false);
  });

  it('rejects every reserved name and any .tmp- prefix', () => {
    for (const name of [...RESERVED_SLUGS, '.tmp-', '.tmp-studio']) {
      const result = parseSlug(name);
      expect(result.ok, name).toBe(false);
      if (!result.ok) expect(result.reason).toContain('reserved');
    }
    for (const name of ['_install', '.', '..', 'tmp', 'instance', 'adapters', 'default', 'admin', 'system']) {
      expect(RESERVED_SLUGS).toContain(name);
    }
    for (const name of ['all', 'null', 'undefined']) expect(RESERVED_SLUGS).toContain(name);
  });

  it('names the input and the fix in the reason', () => {
    const result = parseSlug('Studio');
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('"Studio"') });
    if (!result.ok) expect(result.reason).toContain('a-z, 0-9 and "-"');
  });
});

describe('B2.6 attack inputs are rejected', () => {
  const attacks: [string, string][] = [
    ['traversal ../x', '../x'],
    ['traversal ..', '..'],
    ['dot', '.'],
    ['separator a/b', 'a/b'],
    ['backslash separator', 'a\\b'],
    ['absolute path', '/etc'],
    ['uppercase', 'Studio'],
    ['unicode letter', 'stüdio'],
    ['unicode homoglyph', 'studіo'],
    ['full-width', 'ｓｔｕｄｉｏ'],
    ['NUL byte', 'studio\0'],
    ['NUL then traversal', 'a\0/../../x'],
    ['newline', 'studio\n'],
    ['space', 'my studio'],
    ['reserved name', 'admin'],
    ['reserved install scope', '_install'],
    ['work directory prefix', '.tmp-abc'],
    ['too long', 'x'.repeat(33)],
    ['empty', ''],
  ];

  it.each(attacks)('%s', (_label, input) => {
    const home = freshHome();
    const result = parseSlug(input);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // The reason never echoes a NUL or other control character raw.
      expect(result.reason).not.toMatch(/\p{Cc}/u);
    }
    // No path is built even when a caller casts the raw string past the brand.
    const joined = containedReceptionistDir(home, input as Slug);
    expect(joined.ok).toBe(false);
    expect(fs.readdirSync(join(home, 'receptionists'))).toEqual([]);
  });

  it('a symlinked receptionists/<slug> entry is refused, naming the path', () => {
    const home = freshHome();
    const outside = fs.mkdtempSync(join(tmpdir(), 'cardea-outside-'));
    scratch.push(outside);
    const entry = join(home, 'receptionists', 'studio');
    fs.symlinkSync(outside, entry);
    for (const mustExist of [false, true]) {
      const result = containedReceptionistDir(home, slug('studio'), { mustExist });
      expect(result).toEqual({ ok: false, reason: expect.stringContaining(`${entry} is a symlink`) });
    }
  });

  it('a symlinked receptionists/<slug> entry pointing at a file is refused too', () => {
    const home = freshHome();
    const file = join(home, 'elsewhere.txt');
    fs.writeFileSync(file, 'x');
    fs.symlinkSync(file, join(home, 'receptionists', 'studio'));
    expect(containedReceptionistDir(home, slug('studio')).ok).toBe(false);
  });
});

describe('B2.6b containment', () => {
  it('symlinked receptionists directory is refused', () => {
    const home = fs.mkdtempSync(join(tmpdir(), 'cardea-home-'));
    scratch.push(home);
    const real = fs.mkdtempSync(join(tmpdir(), 'cardea-real-'));
    scratch.push(real);
    fs.mkdirSync(join(real, 'studio'));
    const root = join(home, 'receptionists');
    fs.symlinkSync(real, root);
    for (const mustExist of [false, true]) {
      const result = containedReceptionistDir(home as HomePath, slug('studio'), { mustExist });
      expect(result).toEqual({ ok: false, reason: expect.stringContaining(`${root} is a symlink`) });
    }
  });

  it('a missing or non-directory receptionists entry is refused, naming the path', () => {
    const home = fs.mkdtempSync(join(tmpdir(), 'cardea-home-'));
    scratch.push(home);
    const root = join(home, 'receptionists');
    expect(containedReceptionistDir(home as HomePath, slug('studio'))).toEqual({
      ok: false,
      reason: expect.stringContaining(root),
    });
    fs.writeFileSync(root, '');
    expect(containedReceptionistDir(home as HomePath, slug('studio'))).toEqual({
      ok: false,
      reason: expect.stringContaining(`${root} is not a directory`),
    });
  });

  it('joined realpath must stay under receptionists', async () => {
    const home = freshHome();
    fs.mkdirSync(join(home, 'receptionists', 'studio'));
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
    // Simulates an entry that resolves elsewhere (a mount or a swap the lstat did not see).
    vi.mocked(fs.realpathSync).mockImplementation(((path: fs.PathLike) =>
      String(path).endsWith(join(RECEPTIONISTS_DIR, 'studio'))
        ? join(home, 'escaped')
        : actual.realpathSync(path)) as typeof fs.realpathSync);
    const result = containedReceptionistDir(home, slug('studio'));
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('outside') });
  });

  it('the containment predicate is strict and segment-aware', () => {
    expect(isStrictlyInside('/h/receptionists', '/h/receptionists/studio')).toBe(true);
    expect(isStrictlyInside('/h/receptionists', '/h/receptionists')).toBe(false);
    expect(isStrictlyInside('/h/receptionists', '/h/receptionists-evil/studio')).toBe(false);
    expect(isStrictlyInside('/h/receptionists', '/h/other')).toBe(false);
    expect(isStrictlyInside('/h/receptionists', '/etc')).toBe(false);
  });

  it('returns <home>/receptionists/<slug> for a real directory or a free name', () => {
    const home = freshHome();
    const dir = join(home, 'receptionists', 'studio');
    expect(containedReceptionistDir(home, slug('studio'))).toEqual({ ok: true, dir });
    expect(containedReceptionistDir(home, slug('studio'), { mustExist: true })).toEqual({
      ok: false,
      reason: expect.stringContaining(`${dir} does not exist`),
    });
    fs.mkdirSync(dir);
    expect(containedReceptionistDir(home, slug('studio'), { mustExist: true })).toEqual({ ok: true, dir });
  });

  it('refuses an entry that is a regular file', () => {
    const home = freshHome();
    fs.writeFileSync(join(home, 'receptionists', 'studio'), '');
    expect(containedReceptionistDir(home, slug('studio')).ok).toBe(false);
  });
});

describe('makeReceptionistDirExclusive', () => {
  function joined(home: HomePath, input: string): ReceptionistDir {
    const result = containedReceptionistDir(home, slug(input));
    if (!result.ok) throw new Error(result.reason);
    return result.dir;
  }

  it('creates the directory private and fails if it already exists', () => {
    const home = freshHome();
    const dir = joined(home, 'studio');
    expect(makeReceptionistDirExclusive(dir)).toEqual({ ok: true });
    const stat = fs.lstatSync(dir);
    expect(stat.isDirectory()).toBe(true);
    expect(stat.mode & 0o077).toBe(0);
    expect(makeReceptionistDirExclusive(dir)).toEqual({ ok: false, reason: expect.stringContaining('already exists') });
  });

  it('fails when a symlink appeared at the path after the join', () => {
    const home = freshHome();
    const dir = joined(home, 'studio');
    const outside = fs.mkdtempSync(join(tmpdir(), 'cardea-outside-'));
    scratch.push(outside);
    fs.symlinkSync(outside, dir);
    expect(makeReceptionistDirExclusive(dir).ok).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('does not create missing parents', () => {
    const home = fs.mkdtempSync(join(tmpdir(), 'cardea-home-'));
    scratch.push(home);
    const dir = join(home, 'receptionists', 'studio') as ReceptionistDir;
    expect(makeReceptionistDirExclusive(dir).ok).toBe(false);
    expect(fs.existsSync(join(home, 'receptionists'))).toBe(false);
  });
});

describe('ensureReceptionistsRoot and containedWorkDir', () => {
  it('creates the receptionists directory once, with mode 0700, and never the home', () => {
    const home = fs.mkdtempSync(join(tmpdir(), 'cardea-home-')) as HomePath;
    scratch.push(home);
    expect(ensureReceptionistsRoot(home)).toEqual({ ok: true, created: true });
    expect(fs.statSync(join(home, 'receptionists')).mode & 0o777).toBe(0o700);
    expect(ensureReceptionistsRoot(home)).toEqual({ ok: true, created: false });

    const missing = join(home, 'no-such-home') as HomePath;
    expect(ensureReceptionistsRoot(missing).ok).toBe(false);
    expect(fs.existsSync(missing)).toBe(false);
  });

  it('refuses a symlink or a file at the receptionists path', () => {
    const linked = fs.mkdtempSync(join(tmpdir(), 'cardea-home-')) as HomePath;
    const outside = fs.mkdtempSync(join(tmpdir(), 'cardea-outside-'));
    scratch.push(linked, outside);
    fs.symlinkSync(outside, join(linked, 'receptionists'));
    expect(ensureReceptionistsRoot(linked)).toEqual({ ok: false, reason: expect.stringContaining('is a symlink') });

    const filed = fs.mkdtempSync(join(tmpdir(), 'cardea-home-')) as HomePath;
    scratch.push(filed);
    fs.writeFileSync(join(filed, 'receptionists'), '');
    expect(ensureReceptionistsRoot(filed)).toEqual({ ok: false, reason: expect.stringContaining('not a directory') });
  });

  it('names a fresh work directory next to the slug directory and creates nothing', () => {
    const home = freshHome();
    const first = containedWorkDir(home, slug('studio'));
    const second = containedWorkDir(home, slug('studio'));
    if (!first.ok || !second.ok) throw new Error('work directory refused');
    expect(relative(join(home, 'receptionists'), first.dir)).toMatch(/^\.tmp-studio-[0-9a-f]{16}$/);
    expect(second.dir).not.toBe(first.dir);
    expect(fs.readdirSync(join(home, 'receptionists'))).toEqual([]);
    expect(makeReceptionistDirExclusive(first.dir)).toEqual({ ok: true });
    expect(fs.statSync(first.dir).mode & 0o777).toBe(0o700);
  });

  it('refuses a work directory for a bad slug or a symlinked receptionists directory', () => {
    const home = freshHome();
    expect(containedWorkDir(home, '../escape' as Slug).ok).toBe(false);
    const linked = fs.mkdtempSync(join(tmpdir(), 'cardea-home-')) as HomePath;
    const outside = fs.mkdtempSync(join(tmpdir(), 'cardea-outside-'));
    scratch.push(linked, outside);
    fs.symlinkSync(outside, join(linked, 'receptionists'));
    expect(containedWorkDir(linked, slug('studio'))).toEqual({
      ok: false,
      reason: expect.stringContaining('is a symlink'),
    });
  });
});

/**
 * Findings for code that could join the receptionists directory name with a variable: a path-like
 * string or template piece naming `receptionists` as a segment, or a use of RECEPTIONISTS_DIR.
 */
function receptionistsJoinFindings(sf: ts.SourceFile): string[] {
  const segment = /(^|[/\\])receptionists([/\\]|$)/;
  const findings: string[] = [];
  const add = (node: ts.Node, text: string) =>
    findings.push(`${sf.fileName}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${text}`);
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (segment.test(node.text) && !ts.isImportDeclaration(node.parent) && !ts.isExportDeclaration(node.parent)) {
        add(node, node.text);
      }
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (segment.test(node.text)) add(node, node.text);
    } else if (ts.isIdentifier(node) && ts.idText(node) === 'RECEPTIONISTS_DIR') {
      add(node, 'RECEPTIONISTS_DIR');
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

describe('B2.6b every entry point uses the contained join', () => {
  it('nothing outside store/slug.ts joins the receptionists directory name', () => {
    const findings = listSourceFiles(appSrc)
      .filter((file) => relative(appSrc, file) !== join('store', 'slug.ts'))
      .flatMap((file) => receptionistsJoinFindings(parseFile(file)));
    expect(findings).toEqual([]);
  });

  it('the scan catches the join shapes it guards against', () => {
    const planted = [
      "join(home, 'receptionists', slug)",
      'join(home, "receptionists")',
      'path.resolve(home, `receptionists`, name)',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: planted source text, not a template
      '`${home}/receptionists/${slug}`',
      "home + '/receptionists/' + slug",
      'join(home, RECEPTIONISTS_DIR, slug)',
    ];
    for (const code of planted) {
      const sf = ts.createSourceFile('planted.ts', code, ts.ScriptTarget.Latest, true);
      expect(receptionistsJoinFindings(sf), code).not.toEqual([]);
    }
    const allowed = ["db.prepare('select slug from receptionists')", "log('receptionist added')"];
    for (const code of allowed) {
      const sf = ts.createSourceFile('allowed.ts', code, ts.ScriptTarget.Latest, true);
      expect(receptionistsJoinFindings(sf), code).toEqual([]);
    }
  });
});
