import { spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'cardea-plugin-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const pack = (destination: string) =>
  spawnSync(process.execPath, [join(root, 'scripts/plugin-pack.mjs'), destination], { encoding: 'utf8' });

it('packages a self-contained, read-only plugin for both local marketplaces', () => {
  const destination = join(scratch, 'marketplace');
  const result = pack(destination);
  expect(result.status, result.stderr).toBe(0);
  const claude = json(join(destination, '.claude-plugin/marketplace.json'));
  const codex = json(join(destination, '.agents/plugins/marketplace.json'));
  expect(claude.plugins).toHaveLength(1);
  expect(codex.plugins).toHaveLength(1);
  expect(claude.name).toBe('mdostal');
  expect(codex.name).toBe(claude.name);
  expect(codex.plugins[0].source).toEqual({ source: 'local', path: claude.plugins[0].source });
  const plugin = join(destination, claude.plugins[0].source);
  const manifest = json(join(plugin, '.claude-plugin/plugin.json'));
  expect(json(join(plugin, '.codex-plugin/plugin.json'))).toEqual(manifest);
  expect(manifest.name).toBe(claude.plugins[0].name);
  expect(manifest).not.toHaveProperty('distribution');
  expect(manifest.version).toBe(json(join(root, 'package.json')).version);
  expect(json(join(plugin, manifest.mcpServers))).toEqual({
    mcpServers: { cardea: { command: 'cardea', args: ['mcp'] } },
  });
  expect(globSync('skills/*/SKILL.md', { cwd: plugin }).sort()).toEqual([
    'skills/cardea-move-to-server/SKILL.md',
    'skills/cardea-operate/SKILL.md',
    'skills/cardea-settings/SKILL.md',
    'skills/cardea-setup/SKILL.md',
  ]);
  const guides = globSync('skills/cardea-*/**/*.md', { cwd: root }).sort();
  expect(globSync('skills/**/*.md', { cwd: plugin }).sort()).toEqual(guides);
  for (const guide of guides) expect(readFileSync(join(plugin, guide))).toEqual(readFileSync(join(root, guide)));
  expect(readFileSync(join(plugin, 'LICENSE'))).toEqual(readFileSync(join(root, 'LICENSE')));
  expect(globSync('**/node_modules', { cwd: plugin })).toEqual([]);
});

it('refuses to overwrite a destination or retain stale files during a rebuild', () => {
  const sentinel = join(scratch, 'keep.txt');
  writeFileSync(sentinel, 'keep');
  expect(pack(scratch).status).not.toBe(0);
  expect(readFileSync(sentinel, 'utf8')).toBe('keep');
});
