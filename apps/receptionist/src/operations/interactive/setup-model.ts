// `cardea setup model` (PANT-3394): the model and its key for the whole install, before there is any receptionist.
// The setup chat needs it, and the receptionists it creates fall back to the same key. Trust rules are those of
// every key: it is typed at a masked prompt in a terminal, goes to the secret store and is never printed, so the
// command wraps no operation and has no API or MCP form; it is listed in operations/exclusions.ts.
import type { Registry, Secret } from '@cardea/conversation';
import { INSTALL_SCOPE, LlmError, secretKey } from '@cardea/conversation';
import { createLocalSecretBackend } from '../../adapters/secrets-local.js';
import { recommendedAdapter } from '../../adapters/stack.js';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { checkModel, type InstallModel, openInstallModel, SETUP_MODEL_KEY } from '../../setup-chat/model.js';
import { hasRegistry } from '../../setup-chat/store.js';
import { openSystemStore } from '../../store/system-store.js';
import { ADAPTER_FIELD_DEFAULTS } from '../../wizard/adapter-defaults.js';
import type { TerminalSecretField } from '../types.js';

export interface SetupModelIo {
  env: NodeJS.ProcessEnv;
  /** True when stdout and stdin are a terminal. */
  isTerminal: boolean;
  registry: Registry;
  ask(question: string): Promise<string>;
  askSecret(field: TerminalSecretField): Promise<Secret | undefined>;
  write(text: string): void;
}

export async function runSetupModel(opts: { home?: string }, io: SetupModelIo): Promise<void> {
  if (!io.isTerminal) {
    throw new Error('A key is typed by a person: run cardea setup model in an interactive terminal. Nothing changed.');
  }
  const home = resolveHome({ flag: opts.home, env: io.env });
  if (!hasRegistry(home)) throw new Error('This Cardea home is not prepared yet. Run cardea setup browser first.');
  const best = recommendedAdapter('llm', false);
  const choices = [...io.registry.byCapability('llm')].sort((a, b) => Number(b.id === best) - Number(a.id === best));
  io.write(
    `Which model provider should your assistants think with?\n\n${choices
      .map((one, index) => `  ${index + 1}. ${one.title}${one.id === best ? ' (recommended)' : ''}`)
      .join('\n')}\n\n`,
  );
  const picked = (await io.ask(`Type a number and press Enter (just Enter for 1): `)).trim() || '1';
  const adapter = /^\d+$/.test(picked) ? choices[Number(picked) - 1] : undefined;
  if (adapter === undefined) throw new Error(`${picked} is not on the list. Nothing changed.`);

  const settings: Record<string, unknown> = {};
  for (const step of adapter.wizardSteps) {
    for (const field of step.fields) {
      if (field.kind === 'secret' || field.name === 'model_other') continue;
      const usual = ADAPTER_FIELD_DEFAULTS[adapter.id]?.[field.name];
      const typed = (
        await io.ask(`${field.label}${usual === undefined ? '' : ` (just Enter for ${String(usual)})`}: `)
      ).trim();
      settings[field.name] = typed === '' ? usual : typed;
    }
  }
  const parsed = adapter.settingsSchema.safeParse(settings);
  if (!parsed.success) {
    throw new Error(`${parsed.error.issues.map((issue) => issue.message).join('; ')}. Nothing changed.`);
  }
  const secrets = new Map<string, string>();
  for (const field of adapter.wizardSteps.flatMap((step) => step.fields).filter(({ kind }) => kind === 'secret')) {
    const value = await io.askSecret({
      name: field.name,
      label: `${adapter.title} ${field.label}`,
      required: field.required,
    });
    if (value === undefined && field.required) throw new Error('A key is needed for this provider. Nothing changed.');
    if (value !== undefined) secrets.set(field.name, value.reveal());
  }
  const choice: InstallModel = { adapter: adapter.id, settings: parsed.data as InstallModel['settings'] };
  await saveInstallModel(home, choice, secrets);
  io.write(`\nStored: ${adapter.title}, ${choice.settings.model}. The key is in this install's secret store.\n`);
  io.write(`${await tryModel(home, io, choice)}\n`);
}

/** Stores the choice and, when one was typed, the key. Only the terminal command calls this. */
export async function saveInstallModel(
  home: HomePath,
  choice: InstallModel,
  secrets: ReadonlyMap<string, string>,
): Promise<void> {
  const backend = createLocalSecretBackend({ home, env: {} });
  for (const [name, value] of secrets) await backend.write(secretKey(INSTALL_SCOPE, choice.adapter, name), value);
  const store = await openSystemStore(home);
  try {
    await store.setInstallSetting(SETUP_MODEL_KEY, JSON.stringify(choice), { surface: 'cli' });
  } finally {
    await store.close();
  }
}

/** One short call, so that a wrong key is said here and not in the chat. */
async function tryModel(home: ReturnType<typeof resolveHome>, io: SetupModelIo, choice: InstallModel): Promise<string> {
  const again = 'Run cardea setup model again to change it.';
  try {
    const model = await openInstallModel(home, io.registry, io.env, choice);
    await checkModel(model);
    return 'It answers. Go back to the setup page in your browser and choose Check again.';
  } catch (error) {
    const why = error instanceof LlmError ? error.message : 'the model could not be opened';
    return `It is stored, but a first try got no answer (${why}). ${again}`;
  }
}
