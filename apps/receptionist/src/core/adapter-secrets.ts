// The secrets of an adapter a person adds at the terminal: a text channel or a meeting joiner. They are
// stored in the receptionist's own namespace before its settings name the adapter, so nothing starts
// without its token, taken back when the settings were not changed, and deleted when the adapter goes.
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import type { TerminalSecretField } from '../operations/types.js';
import type { HomeRuntime } from './adapters.js';

type Open = (home: HomePath) => HomeRuntime;
type Secrets = Pick<HomeRuntime['access'], 'secretsFor'>;

/** The secret fields of `adapter`, labelled from its wizard step where that names them. */
export function terminalSecretFields(adapter: AdapterDescriptor<string> | undefined): TerminalSecretField[] {
  const labels = new Map(
    (adapter?.wizardSteps ?? [])
      .flatMap((step) => step.fields)
      .filter((field) => field.kind === 'secret')
      .map((field) => [field.name, field.label]),
  );
  return (adapter?.secrets ?? []).map(({ name, required }) => ({ name, label: labels.get(name) ?? name, required }));
}

/** Why the typed values are not enough, or undefined. */
export function missingSecrets(
  adapter: AdapterDescriptor<string>,
  typed: ReadonlyMap<string, Secret>,
): string | undefined {
  const missing = (adapter.secrets ?? []).filter(({ name, required }) => required && !typed.has(name));
  if (missing.length === 0) return undefined;
  return `${missing.map(({ name }) => name).join(', ')} must be typed at the terminal; nothing changed.`;
}

async function withSecrets(open: Open, home: HomePath, run: (access: Secrets) => Promise<void>): Promise<void> {
  const opened = open(home);
  try {
    await run(opened.access);
  } finally {
    await opened.close();
  }
}

/** Stores the typed values, makes the change, and takes the values back when the change was not made. */
export async function storedWith<T extends { ok: boolean; changed?: boolean }>(
  open: Open,
  home: HomePath,
  { slug, adapter, typed }: { slug: string; adapter: AdapterDescriptor<string>; typed: ReadonlyMap<string, Secret> },
  change: () => Promise<T>,
): Promise<T> {
  const names = (adapter.secrets ?? []).map(({ name }) => name).filter((name) => typed.has(name));
  await withSecrets(open, home, async (access) => {
    const scoped = access.secretsFor(slug, adapter);
    for (const name of names) await scoped.set(name, typed.get(name) as Secret);
  });
  let result: T | undefined;
  try {
    result = await change();
    return result;
  } finally {
    if (result?.ok !== true || result.changed !== true) await deleteSecrets(open, home, slug, adapter, names);
  }
}

/** Deletes the secrets of `adapter` in this receptionist, and in no other. */
export async function deleteSecrets(
  open: Open,
  home: HomePath,
  slug: string,
  adapter: AdapterDescriptor<string>,
  names: readonly string[] = (adapter.secrets ?? []).map(({ name }) => name),
): Promise<void> {
  if (names.length === 0) return;
  await withSecrets(open, home, async (access) => {
    const scoped = access.secretsFor(slug, adapter);
    for (const name of names) await scoped.delete(name);
  });
}
