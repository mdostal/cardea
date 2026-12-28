// `cardea setup model` (PANT-3394): the model and its key for the whole install, before there is any receptionist.
// The setup chat needs it, and the receptionists it creates fall back to the same key. Trust rules are those of
// every key: it is typed at a masked prompt in a terminal, goes to the secret store and is never printed, so the
// command wraps no operation and has no API or MCP form; it is listed in operations/exclusions.ts.
import type { Registry, Secret } from '@cardea/conversation';
import { type HomePath, resolveHome } from '../../home/resolve.js';
import { saveInstallModel } from '../../settings/install-model.js';
import { chooseModel, type InstallModel, modelChoices, tryInstallModel } from '../../setup-chat/model.js';
import { hasRegistry } from '../../setup-chat/store.js';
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
  const choices = modelChoices(io.registry);
  io.write(
    `Which model provider should your assistants think with?\n\n${choices
      .map((one, index) => `  ${index + 1}. ${one.title}${one.recommended ? ' (recommended)' : ''}`)
      .join('\n')}\n\n`,
  );
  const picked = (await io.ask(`Type a number and press Enter (just Enter for 1): `)).trim() || '1';
  const adapter = /^\d+$/.test(picked) ? choices[Number(picked) - 1] : undefined;
  if (adapter === undefined) throw new Error(`${picked} is not on the list. Nothing changed.`);

  const settings: Record<string, string> = {};
  for (const { name, label, usual } of adapter.fields) {
    settings[name] = (await io.ask(`${label}${usual === undefined ? '' : ` (just Enter for ${usual})`}: `)).trim();
  }
  const early = chooseModel(io.registry, adapter.adapter, settings, new Set(adapter.keys.map(({ name }) => name)));
  if (!early.ok) throw new Error(`${early.message}. Nothing changed.`);
  const secrets = new Map<string, string>();
  for (const field of adapter.keys) {
    const value = await io.askSecret({
      name: field.name,
      label: `${adapter.title} ${field.label}`,
      required: field.required,
    });
    if (value === undefined && field.required) throw new Error('A key is needed for this provider. Nothing changed.');
    if (value !== undefined) secrets.set(field.name, value.reveal());
  }
  const { choice } = early;
  await saveInstallModel(home, choice, secrets);
  io.write(`\nStored: ${adapter.title}, ${choice.settings.model}. The key is in this install's secret store.\n`);
  io.write(`${await tryModel(home, io, choice)}\n`);
}

/** Says whether the model answered, and what to do next. */
async function tryModel(home: HomePath, io: SetupModelIo, choice: InstallModel): Promise<string> {
  const why = await tryInstallModel(home, io.registry, io.env, choice);
  return why === undefined
    ? 'It answers. Go back to the setup page in your browser and choose Check again.'
    : `It is stored, but a first try got no answer (${why}). Run cardea setup model again to change it.`;
}
