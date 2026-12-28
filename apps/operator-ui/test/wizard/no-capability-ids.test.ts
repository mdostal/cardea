// @vitest-environment node
// The foundation's rule, extended to the browser: the wizard and settings code know no capability,
// adapter or provider by name. Steps, fields, adapters and capabilities all come from `wizard.next`
// and `settings.show`. The names are read from the server's own sources as text (no server code is
// loaded), so a new adapter or capability is covered without touching this test.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../..', import.meta.url));
const ui = join(root, 'apps', 'operator-ui', 'src');
const SCANNED = [join(ui, 'wizard'), join(ui, 'settings'), join(ui, 'screens', 'Settings.tsx')];

function files(path: string): string[] {
  if (/\.(ts|tsx)$/.test(path)) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => files(join(path, entry.name)));
}

const read = (...parts: string[]) => readFileSync(join(root, ...parts), 'utf8');
const quoted = (text: string) => [...text.matchAll(/'([^'\n]+)'/g)].map((match) => match[1] ?? '');

/** The capability ids: the engine's list and the application's. */
function capabilityIds(): string[] {
  const engine = read('packages', 'conversation', 'src', 'capabilities', 'ids.ts').match(
    /ENGINE_CAPABILITY_IDS = Object\.freeze\(\[([^\]]+)\]/,
  );
  const application = read('apps', 'receptionist', 'src', 'capabilities.ts').match(
    /APPLICATION_CAPABILITY_IDS = Object\.freeze\(\[([^\]]+)\]/,
  );
  return [...quoted(engine?.[1] ?? ''), ...quoted(application?.[1] ?? '')];
}

/**
 * Adapter ids (`<capability>.<name>`) and their names, and provider ids and names, from the adapter
 * sources of the application and the engine. A generic name ("local", "builtin", "none") counts only as the
 * full id.
 */
function adapterNames(capabilities: string[]): string[] {
  // Field keys such as room_sound.choice also match the adapter pattern. The browser
  // knows "choice" as a field kind, but must still never name the full key. "test" is the contract suite's memory adapter and a word of the talk button.
  // "search" is the planned lookup.search (s24-research) and the query part of a URL, which a link shows.
  const generic = new Set(['local', 'builtin', 'none', 'choice', 'test', 'search', ...capabilities]);
  const sources = [
    ...files(join(root, 'apps', 'receptionist', 'src', 'adapters')),
    ...files(join(root, 'packages', 'conversation', 'src')),
  ];
  const names = new Set<string>();
  for (const file of sources) {
    const text = readFileSync(file, 'utf8');
    for (const literal of quoted(text)) {
      const [capability, name, ...rest] = literal.split('.');
      if (!capability || !name || rest.length > 0 || !capabilities.includes(capability)) continue;
      if (!/^[a-z][a-z0-9_-]+$/.test(name)) continue;
      names.add(literal);
      if (!generic.has(name)) names.add(name);
    }
    for (const match of text.matchAll(/\bprovider(?:Id|Name): '([^']+)'/g)) names.add(match[1] ?? '');
  }
  return [...names];
}

/** The code without comments: a comment may explain the rule in words. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('UI.80 no capability ids in the browser wizard', () => {
  it('the browser wizard knows no adapter', () => {
    const capabilities = capabilityIds();
    expect(capabilities).toEqual(expect.arrayContaining(['llm', 'numbers', 'voice_runtime', 'channel']));
    const adapters = adapterNames(capabilities);
    expect(adapters).toEqual(expect.arrayContaining(['secrets.local', 'memory.builtin', 'twilio', 'OpenAI']));

    const sources = SCANNED.flatMap(files);
    expect(sources.length).toBeGreaterThanOrEqual(7);
    const found: string[] = [];
    for (const file of sources) {
      const text = code(readFileSync(file, 'utf8'));
      const literals = [...text.matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map((match) => match[2] ?? '');
      for (const capability of capabilities) {
        // A capability id is a word too ("memory", "email"); it may not be a literal or a key of its own.
        if (literals.some((literal) => literal === capability || literal.startsWith(`${capability}.`)))
          found.push(`${relative(root, file)}: capability '${capability}'`);
        if (new RegExp(`[.?]${capability}\\b(?!\\()|\\b${capability}:`).test(text))
          found.push(`${relative(root, file)}: capability key ${capability}`);
      }
      for (const name of adapters) {
        if (new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text))
          found.push(`${relative(root, file)}: adapter or provider '${name}'`);
      }
    }
    expect(found).toEqual([]);
  });
});
