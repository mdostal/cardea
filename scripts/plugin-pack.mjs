import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/** Build a local marketplace from the canonical skills, without publishing or installing anything. */
export function packPlugin(destination) {
  const { distribution, ...metadata } = JSON.parse(readFileSync(join(root, 'plugins/cardea.json'), 'utf8'));
  const { marketplace } = distribution;
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const target = resolve(destination);
  // Refuse existing destinations so a rebuild never deletes files or keeps stale skills.
  mkdirSync(target);
  const plugin = join(target, 'plugins', metadata.name);
  const json = (path, value) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  };
  const manifest = { ...metadata, version, skills: './skills/', mcpServers: './.mcp.json' };
  json(join(plugin, '.claude-plugin/plugin.json'), manifest);
  json(join(plugin, '.codex-plugin/plugin.json'), manifest);
  json(join(plugin, '.mcp.json'), { mcpServers: { cardea: { command: 'cardea', args: ['mcp'] } } });
  for (const entry of readdirSync(join(root, 'skills'), { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('cardea-'))
      cpSync(join(root, 'skills', entry.name), join(plugin, 'skills', entry.name), { recursive: true });
  }
  cpSync(join(root, 'LICENSE'), join(plugin, 'LICENSE'));
  cpSync(join(root, 'docs/plugins.md'), join(plugin, 'README.md'));
  const source = `./plugins/${metadata.name}`;
  json(join(target, '.claude-plugin/marketplace.json'), {
    name: marketplace,
    description: metadata.description,
    owner: metadata.author,
    plugins: [{ name: metadata.name, source, description: metadata.description }],
  });
  json(join(target, '.agents/plugins/marketplace.json'), {
    name: marketplace,
    plugins: [{ name: metadata.name, source: { source: 'local', path: source } }],
  });
  return { marketplace, plugin, target };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/plugin-pack.mjs <new-marketplace-directory>');
    process.exitCode = 1;
  } else {
    const { target } = packPlugin(process.argv[2]);
    console.log(`Local marketplace prepared: ${target}`);
  }
}
