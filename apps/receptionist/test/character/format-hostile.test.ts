// S9.02: Given a file named `.png` that holds HTML or SVG, a 50 MB image or a path that leaves the folder,
// When it is validated, Then each is refused with the file named.
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateCharacterFolder } from '../../src/character/format.js';

const dirs: string[] = [];
function makeTempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cardea-char-hostile-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe('S9.02 hostile character folder inputs', () => {
  it('refuses a .png file holding HTML and names the file', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, 'idle.png'), '<html><body><script>alert(1)</script></body></html>');
    writeFileSync(
      join(dir, 'character.yaml'),
      ['format_version: 1', 'name: Hostile HTML', 'states:', '  idle: idle.png', ''].join('\n'),
    );

    const result = validateCharacterFolder(dir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.file === 'idle.png')).toBe(true);
  });

  it('refuses a .png file holding SVG and names the file', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, 'idle.png'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    writeFileSync(
      join(dir, 'character.yaml'),
      ['format_version: 1', 'name: Hostile SVG', 'states:', '  idle: idle.png', ''].join('\n'),
    );

    const result = validateCharacterFolder(dir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.file === 'idle.png')).toBe(true);
  });

  it('refuses a 50 MB image and names the file', () => {
    const dir = makeTempDir();
    const bigFile = join(dir, 'huge.png');
    writeFileSync(bigFile, Buffer.alloc(0));
    truncateSync(bigFile, 50 * 1024 * 1024);
    writeFileSync(
      join(dir, 'character.yaml'),
      ['format_version: 1', 'name: Huge Image', 'states:', '  idle: huge.png', ''].join('\n'),
    );

    const result = validateCharacterFolder(dir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.file === 'huge.png')).toBe(true);
  });

  it('refuses a path that leaves the folder and names the file', () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, 'character.yaml'),
      ['format_version: 1', 'name: Escaping Path', 'states:', '  idle: ../outside.png', ''].join('\n'),
    );

    const result = validateCharacterFolder(dir);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.file === '../outside.png')).toBe(true);
  });
});
