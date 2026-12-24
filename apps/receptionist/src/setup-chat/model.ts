// The model of an install that has no receptionist yet (PANT-3394). The setup chat needs one, and a
// receptionist's settings are where a model normally lives, so this is the install's own: the provider and model
// chosen with `cardea setup model`, and its key in the `_install` secrets, which every receptionist falls back to.
// The model itself is built by the adapter, as anywhere else. Its key never leaves the secret store.
import {
  type AdapterDescriptor,
  type Answers,
  buildModelInput,
  createRulesProvider,
  createScope,
  createScopedSecrets,
  INSTALL_SCOPE,
  type LlmAdapter,
  LlmError,
  type Registry,
  type SecretBackend,
  secretKey,
} from '@cardea/conversation';
import { z } from 'zod';
import { createLocalSecretBackend } from '../adapters/secrets-local.js';
import { recommendedAdapter } from '../adapters/stack.js';
import type { HomePath } from '../home/resolve.js';
import { openSystemStore } from '../store/system-store.js';
import { ADAPTER_FIELD_DEFAULTS } from '../wizard/adapter-defaults.js';
import { hasRegistry } from './store.js';

type Env = Readonly<Record<string, string | undefined>>;

/** The install setting that holds the choice, `{"adapter","settings"}`. Not one `settings install set` takes. */
export const SETUP_MODEL_KEY = 'setup_model';
export const SETUP_MODEL_COMMAND = 'cardea setup model';

export interface InstallModel {
  adapter: string;
  settings: { model: string; [field: string]: unknown };
}

const llms = (registry: Registry): AdapterDescriptor<string>[] => {
  const best = recommendedAdapter('llm', false);
  return [...registry.byCapability('llm')].sort((a, b) => Number(b.id === best) - Number(a.id === best));
};

const modelOf = (stored: string | undefined): InstallModel | undefined => {
  if (stored === undefined) return undefined;
  try {
    const parsed = JSON.parse(stored) as Partial<InstallModel>;
    return typeof parsed.adapter === 'string' && typeof parsed.settings?.model === 'string'
      ? (parsed as InstallModel)
      : undefined;
  } catch {
    return undefined;
  }
};

async function keyHeld(backend: SecretBackend, adapter: AdapterDescriptor<string>): Promise<boolean> {
  for (const secret of adapter.secrets) {
    if (secret.required && (await backend.read(secretKey(INSTALL_SCOPE, adapter.id, secret.name))) === undefined) {
      return false;
    }
  }
  return true;
}

/** The model the install uses: the one chosen, else the first whose key is held install-wide. */
export async function installModel(home: HomePath, registry: Registry, env: Env): Promise<InstallModel | undefined> {
  if (!hasRegistry(home)) return undefined;
  const backend = createLocalSecretBackend({ home, env });
  const store = await openSystemStore(home);
  let chosen: InstallModel | undefined;
  try {
    chosen = modelOf((await store.installSettings())[SETUP_MODEL_KEY]);
  } finally {
    await store.close();
  }
  const adapter = chosen === undefined ? undefined : registry.get(chosen.adapter);
  if (chosen !== undefined && adapter !== undefined && (await keyHeld(backend, adapter))) return chosen;
  for (const candidate of llms(registry)) {
    const model = ADAPTER_FIELD_DEFAULTS[candidate.id]?.model;
    // One that needs no key says nothing by having none: it is used only when it was chosen.
    if (typeof model !== 'string' || !candidate.secrets.some((secret) => secret.required)) continue;
    if (await keyHeld(backend, candidate)) return { adapter: candidate.id, settings: { model } };
  }
  return undefined;
}

/** Builds the model through its adapter, with the install's own key. */
export async function openInstallModel(
  home: HomePath,
  registry: Registry,
  env: Env,
  choice: InstallModel,
): Promise<LlmAdapter> {
  const adapter = registry.get(choice.adapter);
  if (adapter === undefined || adapter.capability !== 'llm')
    throw new Error('The chosen model is not in this version.');
  const scope = createScope({
    id: INSTALL_SCOPE,
    displayName: 'Setup',
    dir: home,
    secrets: createScopedSecrets({
      scopeId: INSTALL_SCOPE,
      adapterId: adapter.id,
      specs: adapter.secrets,
      backend: createLocalSecretBackend({ home, env }),
    }),
  });
  return (await adapter.create(scope, adapter.settingsSchema.parse(choice.settings))) as LlmAdapter;
}

/** One short call with nothing of anybody in it; throws the adapter's `LlmError` when it got no answer. */
export async function checkModel(model: LlmAdapter, timeoutMs = 30_000): Promise<void> {
  await model.generate({
    input: buildModelInput(createRulesProvider({ shipped: 'Set "ok" to true.' }).rules(), []),
    history: [{ role: 'party', text: 'Are you there?' }],
    schema: z.strictObject({ ok: z.boolean() }),
    maxOutputTokens: 200,
    timeoutMs,
    signal: AbortSignal.timeout(timeoutMs),
    noTools: { __noTools: true },
  });
}

/** The setup wizard's answers for this model, so that a receptionist uses the same one. */
export function modelAnswers(registry: Registry, choice: InstallModel): Answers {
  const adapter = registry.get(choice.adapter);
  const fields = adapter?.wizardSteps.flatMap((step) => step.fields) ?? [];
  const listed = fields.find((field) => field.name === 'model')?.choices ?? [];
  const { model, ...rest } = choice.settings;
  const answers: Record<string, string | boolean> = {
    'stack.recommended': false,
    'adapters.llm': choice.adapter,
    ...(listed.includes(model)
      ? { [`${choice.adapter}.model`]: model }
      : { [`${choice.adapter}.model`]: 'other', [`${choice.adapter}.model_other`]: model }),
  };
  for (const [name, value] of Object.entries(rest)) {
    if (typeof value === 'string' || typeof value === 'boolean') answers[`${choice.adapter}.${name}`] = value;
  }
  return answers;
}

/** One provider a person can pick, with what to ask for it. Names and labels only. */
export interface ModelChoice {
  adapter: string;
  title: string;
  recommended: boolean;
  fields: { name: string; label: string; usual?: string }[];
  keys: { name: string; label: string; required: boolean }[];
}

/** The providers in the order they are offered, the recommended one first (`cardea setup model`, the browser). */
export function modelChoices(registry: Registry): ModelChoice[] {
  const best = recommendedAdapter('llm', false);
  return llms(registry).map((adapter) => {
    const fields = adapter.wizardSteps.flatMap((step) => step.fields);
    return {
      adapter: adapter.id,
      title: adapter.title,
      recommended: adapter.id === best,
      fields: fields
        .filter((field) => field.kind !== 'secret' && field.name !== 'model_other')
        .map((field) => {
          const usual = ADAPTER_FIELD_DEFAULTS[adapter.id]?.[field.name];
          return { name: field.name, label: field.label, ...(usual === undefined ? {} : { usual: String(usual) }) };
        }),
      keys: fields
        .filter((field) => field.kind === 'secret')
        .map((field) => ({ name: field.name, label: field.label, required: field.required === true })),
    };
  });
}

/** Checks a pick: a provider of this version, its settings (empty ones take the usual value) and its keys. */
export function chooseModel(
  registry: Registry,
  id: string,
  typed: Readonly<Record<string, string | boolean>>,
  given: ReadonlySet<string>,
): { ok: true; choice: InstallModel } | { ok: false; message: string } {
  const adapter = llms(registry).find((one) => one.id === id);
  const offered = modelChoices(registry).find((one) => one.adapter === id);
  if (adapter === undefined || offered === undefined) {
    return { ok: false, message: 'That provider is not in this version.' };
  }
  const settings: Record<string, unknown> = {};
  for (const { name } of offered.fields) {
    const value = typed[name];
    settings[name] = value === undefined || value === '' ? ADAPTER_FIELD_DEFAULTS[id]?.[name] : value;
  }
  const parsed = adapter.settingsSchema.safeParse(settings);
  if (!parsed.success) return { ok: false, message: parsed.error.issues.map((issue) => issue.message).join('; ') };
  if ([...given].some((name) => !offered.keys.some((key) => key.name === name))) {
    return { ok: false, message: 'That provider takes no such key.' };
  }
  if (offered.keys.some((key) => key.required && !given.has(key.name))) {
    return { ok: false, message: 'A key is needed for this provider.' };
  }
  return { ok: true, choice: { adapter: id, settings: parsed.data as InstallModel['settings'] } };
}

/**
 * Stores the choice and, when one was typed, the key. Called by the terminal command and by the browser's own
 * route for a signed-in person (D110); no operation reaches it.
 */
export async function saveInstallModel(
  home: HomePath,
  choice: InstallModel,
  secrets: ReadonlyMap<string, string>,
  surface: 'cli' | 'api' = 'cli',
): Promise<void> {
  const backend = createLocalSecretBackend({ home, env: {} });
  for (const [name, value] of secrets) await backend.write(secretKey(INSTALL_SCOPE, choice.adapter, name), value);
  const store = await openSystemStore(home);
  try {
    await store.setInstallSetting(SETUP_MODEL_KEY, JSON.stringify(choice), { surface });
  } finally {
    await store.close();
  }
}

/** One short call, so that a wrong key is said at once; why it got no answer, or `undefined` when it did. */
export async function tryInstallModel(
  home: HomePath,
  registry: Registry,
  env: Env,
  choice: InstallModel,
): Promise<string | undefined> {
  try {
    await checkModel(await openInstallModel(home, registry, env, choice));
    return undefined;
  } catch (error) {
    return error instanceof LlmError ? error.message : 'the model could not be opened';
  }
}
