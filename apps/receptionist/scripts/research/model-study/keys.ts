// Where a run gets its provider keys (D45): from the environment at run time, or from what the setup wizard stored for a
// receptionist of this install. A key is never written to a result, a log or the command line. The environment
// variable may hold the key, or `<NAME>_FILE` the path of a file that does.
import { existsSync, readFileSync } from 'node:fs';

export type KeyName = 'anthropic' | 'google' | 'openai' | 'xai' | 'gateway';

/** The environment variables that hold each key, the first that is set wins. */
export const ENV_NAMES: Readonly<Record<KeyName, readonly string[]>> = Object.freeze({
  anthropic: ['ANTHROPIC_API_KEY'],
  google: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  xai: ['XAI_API_KEY'],
  gateway: ['AI_GATEWAY_API_KEY'],
});

/** The wizard's llm adapter that stores each key, for the keys it can hold. */
export const STORED_BY_ADAPTER: Readonly<Partial<Record<KeyName, string>>> = Object.freeze({
  anthropic: 'llm.anthropic',
  google: 'llm.google',
  openai: 'llm.openai',
});

export interface KeySource {
  env: Readonly<Record<string, string | undefined>>;
  /** Reads what the wizard stored for an adapter (`llm.google`); undefined when there is none. */
  stored?: (adapterId: string) => Promise<string | undefined>;
  readFile?: (path: string) => string;
}

const clean = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text === undefined || text === '' ? undefined : text;
};

export async function resolveKey(name: KeyName, source: KeySource): Promise<string | undefined> {
  const read = source.readFile ?? ((path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : ''));
  for (const variable of ENV_NAMES[name]) {
    const direct = clean(source.env[variable]);
    if (direct !== undefined) return direct;
    const path = clean(source.env[`${variable}_FILE`]);
    const fromFile = path === undefined ? undefined : clean(read(path));
    if (fromFile !== undefined) return fromFile;
  }
  const adapter = STORED_BY_ADAPTER[name];
  return adapter === undefined || source.stored === undefined ? undefined : clean(await source.stored(adapter));
}

export type Keys = Partial<Record<KeyName, string>>;

export async function resolveKeys(names: Iterable<KeyName>, source: KeySource): Promise<Keys> {
  const keys: Keys = {};
  for (const name of new Set(names)) {
    const key = await resolveKey(name, source);
    if (key !== undefined) keys[name] = key;
  }
  return keys;
}

/** The wizard's stored keys of one receptionist of an install, read through Cardea's own secret store. */
export async function storedFromHome(opts: {
  home: string;
  slug: string;
  env: Readonly<Record<string, string | undefined>>;
}): Promise<NonNullable<KeySource['stored']>> {
  const main = await import('../../../src/core/main.js');
  const services = await import('../../../src/cli/services.js');
  return async (adapterId) => {
    if (!existsSync(opts.home)) return undefined;
    const mechanism = main.createAdapterMechanism({
      env: opts.env as NodeJS.ProcessEnv,
      stored: services.storedSettings,
    });
    const runtime = mechanism.open(opts.home as never);
    try {
      const descriptor = mechanism.registry.get(adapterId);
      if (descriptor === undefined) return undefined;
      const scope = await runtime.access.scopeFor(opts.slug, descriptor);
      return (await scope.secrets.get('API_KEY'))?.reveal();
    } catch {
      return undefined;
    } finally {
      await runtime.close();
    }
  };
}
