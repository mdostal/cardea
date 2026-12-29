// Turns an operation into a thin `commander` command. The command maps flags and arguments to the
// operation's input, gets confirmation where the operation asks for it, calls the handler through
// the registry and prints the result with cli/output. Command modules (src/cli/commands/) call only
// this; they hold no logic of their own (B2.18).
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import type { Answers, ConversationLimits, LlmAdapter, Secret } from '@cardea/conversation';
import { type Command, InvalidArgumentError, Option } from 'commander';
import { ZodError } from 'zod';
import { formatError, formatOutput } from '../cli/output.js';
import type { ConversationHost } from '../contracts/index.js';
import { buildUntrustedEnvelope, untrustedPaths } from '../control/untrusted.js';
import { loadSignUpChoice } from '../core/sign-up-choice.js';
import { type HomePath, resolveHome } from '../home/resolve.js';
import type { ConfirmedVia } from '../log/audit.js';
import type { Slug } from '../store/slug.js';
import { parseStrictYaml } from '../wizard/answers.js';
import { loadAnswersFile } from '../wizard/answers-file.js';
import { createOperationContext } from './context.js';
import { isScriptable, OperationError } from './registry.js';
import type {
  AnyOperation,
  OperationRegistry,
  OperationServices,
  ReceptionistStatus,
  TerminalSecretField,
} from './types.js';

/** What `start` prints of the service it started. */
/** How `setup browser` starts the service: its log goes to `logFile` instead of standard output (PANT-3410). */
export interface ServiceStartOptions {
  logFile?: string;
}

export interface RunningService {
  operatorUrl: string;
  publicUrl?: string;
  receptionists: readonly ReceptionistStatus[];
  /** The slugs of the receptionists that answer phone calls. */
  answering?: readonly string[];
}

/** What the CLI needs at run time; cli/main.ts binds it to the program once. */
export interface CliRuntime {
  registry: OperationRegistry;
  services: OperationServices;
  env: NodeJS.ProcessEnv;
  stdout(text: string): void;
  stderr(text: string): void;
  setExitCode(code: number): void;
  /**
   * Starts the service on `home` and leaves it running; cli/main.ts supplies it and stops the
   * service on SIGINT or SIGTERM. Only `start` and `setup browser` call it.
   */
  startService?(home: HomePath, opts?: ServiceStartOptions): Promise<RunningService>;
  /**
   * Starts the MCP stdio server on `home` with `scope`. Returns the exit code (0 on success).
   */
  startMcp?(home: HomePath, scope: 'read' | 'write' | 'full'): Promise<number>;
  /**
   * Starts Cardea's bundled file-backed MCP memory server over stdio (M5-07).
   */
  startMemoryServer?(filePath?: string): Promise<void>;
  /**
   * Optional confirmation callback. The CLI entry point supplies `ask` for typed confirmation.
   */
  confirm?(description: string): Promise<boolean>;
  /**
   * The terminal front end of setup (cli/prompt): asks a person for the answers the flags left
   * out and returns them with the protected values typed at the masked prompt. Without it, or with
   * `--yes`, a setup command asks nothing and takes its answers from the flags alone. `scope` is set
   * for `settings wizard`: the answers then name a receptionist of `home` and one capability of it.
   * `home` is the home the command works on, where setup keeps its progress between runs (PANT-3360).
   */
  collect?(answers: Answers, scope?: CollectScope, home?: HomePath): Promise<CollectedSetup>;
  /**
   * Opens a stored receptionist for a terminal conversation (`cardea talk <slug>`); cli/main.ts
   * supplies it from the composition root. Absent, `talk` needs `--config`.
   */
  openVoice?: NonNullable<import('./interactive/talk-voice.js').TalkVoiceIo['openStored']>;
  openTalk?(
    home: HomePath,
    input: { slug: Slug; llm?: LlmAdapter; limits: ConversationLimits; write(line: string): void },
  ): Promise<{ host: ConversationHost; salt: string; close(): Promise<void> }>;
  /**
   * Opens a stored receptionist for a try-it conversation (`cardea try <slug>`, PANT-3007): no memory, nothing
   * stored, and `persona` read as each conversation starts. cli/main.ts supplies it from the composition root.
   */
  openTry?: NonNullable<import('./interactive/try-it.js').TryItIo['openTrial']>;
  /** Opens a stored receptionist for a spoken try-it conversation on the local voice page (PANT-3007). */
  openTryVoice?: NonNullable<import('./interactive/talk-voice.js').TalkVoiceIo['openStored']>;
  /** True when stdout and stdin are a terminal; absent counts as not a terminal. */
  isTerminal?: boolean;
  /**
   * Asks the service running on `home` to stop and resolves with what to print once it has (`cardea stop`,
   * PANT-3724); cli/main.ts supplies it. It refuses on a computer where the service stops on a signal.
   */
  stopService?(home: HomePath): Promise<string>;
  /** Asks `question` at the terminal and resolves with the typed line; cli/main.ts supplies it from cli/prompt. */
  ask?(question: string): Promise<string>;
  /** Asks for one protected value at the terminal, masked; undefined when nothing was typed. */
  askSecret?(field: TerminalSecretField): Promise<Secret | undefined>;
}

/**
 * What `collect` is told of the run and its home: for `settings wizard` (`capability`) the home its
 * receptionist lives in; for `receptionist add` (`add`) the home it joins, whose receptionists the
 * suggested short name avoids. `init` is told nothing: it sets up the first receptionist.
 */
export interface CollectScope {
  wizard: 'capability' | 'add';
  home: HomePath;
}

export type CollectedSetup =
  | {
      ok: true;
      answers: Answers;
      secrets: ReadonlyMap<string, Secret>;
      /** True when a person confirmed the change at the review: it counts as the operation's confirmation. */
      confirmed?: boolean;
    }
  | { ok: false; reason: string };

/** An input field read from a positional argument, e.g. `<slug>`, or `[capability]` when `optional`. */
export interface CommandArgumentSpec {
  name: string;
  field: string;
  description: string;
  optional?: boolean;
  /**
   * `text-file`: the argument names a UTF-8 file, or is `-` for what is piped in; the field becomes
   * `{ name, text }` (the file's base name and its content), so the operation never opens a path on the
   * machine that runs it.
   */
  read?: 'text-file' | 'yaml-input';
  /** Maximum file size in bytes when `read` is `text-file` (default 4 MB). */
  maxBytes?: number;
  /**
   * Picks the input field from the value typed, for an argument that names one of two things
   * (e.g. a character id or a receptionist's slug); `field` is used for labels.
   */
  fieldFor?: (value: string) => string;
}

/** An input field read from an option, e.g. `--brand <name>`. */
export interface CommandOptionSpec {
  flags: string;
  field: string;
  description: string;
  /**
   * `json-file`: the option names a file holding a JSON object, which becomes the field's value.
   * `text`: the option names a UTF-8 file whose text becomes the field's value.
   * `url-or-file`: a web address is passed on as typed; anything else names a UTF-8 file, passed as `{ name, text }`.
   */
  read?: 'json-file' | 'text' | 'url-or-file';
  /** Turns the typed text into the field's value; `previous` makes a repeatable option (`--attendee`). */
  parse?: (value: string, previous: unknown) => unknown;
}

export interface CommandSpec {
  /** Return the same marked data as API and MCP for commands that quote web pages. */
  envelopeJson?: boolean;
  /** The command name under its parent, e.g. `add` under `receptionist`. */
  name: string;
  arguments?: readonly CommandArgumentSpec[];
  options?: readonly CommandOptionSpec[];
  /**
   * An input field a person types at the terminal when no flag gave it (e.g. a confirmation
   * sentence). Off a terminal the command fails with `missing`, which names the flag to use.
   */
  ask?: { field: string; question: string; missing: string; when?(input: Record<string, unknown>): boolean };
  /**
   * A flag that repeats the call until `next` returns undefined, printing each result; `next`
   * builds the following input from the last input and output (e.g. `--follow` on events).
   */
  follow?: {
    flags: string;
    description: string;
    next(input: Record<string, unknown>, output: unknown): Record<string, unknown> | undefined;
  };
  /** A flag that calls another operation with the same input instead (e.g. `doctor --fix`). */
  instead?: { flags: string; description: string; operation: AnyOperation };
  /** The exit code a successful call leaves, from its output (e.g. 1 when `doctor` found a `fail`); 0 without it. */
  exitCode?(output: unknown): number;
  /**
   * The text printed for a successful call without `--json`, in place of the usual table, for an output whose text
   * a person reads line by line (`cardea share list` shows each file byte for byte). Escape each line with `inert`.
   */
  print?(output: unknown): string;
  /**
   * Runs at the terminal after a successful call, with what was asked and answered: the setup wizard offers to try
   * the new receptionist (PANT-3007). `reviewed` is true when a person answered the wizard and confirmed its review.
   */
  after?(run: {
    runtime: CliRuntime;
    home: HomePath;
    input: Record<string, unknown>;
    output: unknown;
    reviewed: boolean;
  }): Promise<void>;
}

const runtimes = new WeakMap<Command, CliRuntime>();
const operationNames = new WeakMap<Command, string>();
const insteadNames = new WeakMap<Command, string>();

function root(command: Command): Command {
  let current = command;
  while (current.parent) current = current.parent;
  return current;
}

/** Binds the run-time dependencies to a program; every operation command under it uses them. */
export function bindCliRuntime(program: Command, runtime: CliRuntime): void {
  runtimes.set(root(program), runtime);
}

/** The run-time dependencies bound to the program `command` belongs to; for commands listed in exclusions.ts. */
export function cliRuntimeOf(command: Command): CliRuntime {
  const runtime = runtimes.get(root(command));
  if (runtime === undefined) throw new Error('cliRuntimeOf: bindCliRuntime was not called on the program');
  return runtime;
}

/** Every operation a command can call: the one it wraps, and the one a flag calls instead. */
export function operationsOf(command: Command): string[] {
  return [operationNames.get(command), insteadNames.get(command)].filter((name) => name !== undefined);
}

/** The operation a command wraps, or undefined for a command registerOperationCommand did not create. */
export function operationOf(command: Command): string | undefined {
  return operationNames.get(command);
}

function issueText(error: ZodError, labels: ReadonlyMap<string, string>): string {
  return error.issues
    .map((issue) => {
      const field = issue.path[0];
      const label = typeof field === 'string' ? (labels.get(field) ?? field) : 'input';
      return `${label}: ${issue.message}`;
    })
    .join('\n');
}

/** Registers `wrapped` as the command `spec.name` under `parent` and returns the new command. */
export function registerOperationCommand(parent: Command, wrapped: AnyOperation, spec: CommandSpec): Command {
  const command = parent.command(spec.name).description(wrapped.description);
  const labels = new Map<string, string>();
  for (const arg of spec.arguments ?? []) {
    const shown = arg.optional === true ? `[${arg.name}]` : `<${arg.name}>`;
    command.argument(shown, arg.description);
    labels.set(arg.field, shown);
  }
  const options = (spec.options ?? []).map((o) => {
    const option = new Option(o.flags, o.description);
    if (o.parse) option.argParser(o.parse);
    command.addOption(option);
    labels.set(o.field, option.long ?? o.flags);
    return { option, field: o.field, read: o.read };
  });
  command
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .option('--json', 'print the result as JSON')
    .option('-y, --yes', 'confirm without asking, where the operation allows a script to confirm');
  if (wrapped.setup !== undefined) {
    command.option(
      '--answers <file>',
      'take the setup answers from a file and ask nothing; a protected value is named by a <field>_FILE key, never written in it',
    );
  }
  const follow = spec.follow ? new Option(spec.follow.flags, spec.follow.description) : undefined;
  if (follow) command.addOption(follow);
  const instead = spec.instead ? new Option(spec.instead.flags, spec.instead.description) : undefined;
  if (instead) command.addOption(instead);
  operationNames.set(command, wrapped.name);
  if (spec.instead) insteadNames.set(command, spec.instead.operation.name);

  command.action(async (...args: unknown[]) => {
    const self = args.at(-1) as Command;
    const runtime = runtimes.get(root(self));
    if (runtime === undefined)
      throw new Error('registerOperationCommand: bindCliRuntime was not called on the program');
    const opts = wrapped.confirm?.batch
      ? self.optsWithGlobals()
      : self.opts<{ home?: string; json?: boolean; yes?: boolean; answers?: string }>();
    const switched = instead !== undefined && self.getOptionValue(instead.attributeName()) === true;
    const operation = switched && spec.instead !== undefined ? spec.instead.operation : wrapped;
    const untrusted = untrustedPaths(operation.output)
      .filter((p) => p.source !== 'operator')
      .map((p) => p.path);
    let input: Record<string, unknown> = {};
    try {
      (spec.arguments ?? []).forEach((arg, i) => {
        if (args[i] === undefined) return;
        if (arg.read === 'yaml-input') {
          const file = textFile(arg.name, args[i], arg.maxBytes);
          try {
            input = wrapped.input.parse(parseStrictYaml(file.text, file.name)) as Record<string, unknown>;
          } catch {
            throw new OperationError('Invalid setup file. Check the YAML and setup fields.');
          }
          return;
        }
        const field = arg.fieldFor === undefined ? arg.field : arg.fieldFor(String(args[i]));
        input[field] = arg.read === 'text-file' ? textFile(`<${arg.name}>`, args[i], arg.maxBytes) : args[i];
      });
      for (const { option, field, read } of options) {
        const value = opts[option.attributeName() as keyof typeof opts];
        if (value === undefined) continue;
        if (read === 'json-file') input[field] = jsonFile(option, value);
        else if (read === 'text') input[field] = textFile(option.long ?? option.flags, value).text;
        else if (read === 'url-or-file' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(String(value)))
          input[field] = textFile(option.long ?? option.flags, value);
        else input[field] = value;
      }

      if (runtime.registry.get(operation.name) !== operation) {
        throw new Error(`The operation ${operation.name} is not in the registry.`);
      }
      // A setup command without --yes asks a person for what the flags left out; the operation
      // then checks and applies those answers exactly as it does a script's.
      const home = resolveHome({
        // A home given before the command name, `cardea setup --home <path> chat start`, counts as well.
        flag: opts.home ?? self.optsWithGlobals<{ home?: string }>().home,
        env: runtime.env,
      });
      // The guides a setup step shows link to the install's own sign-up pages, if it chose any (PANT-3528).
      await loadSignUpChoice(home);
      let secrets: ReadonlyMap<string, Secret> | undefined;
      let reviewed = false;
      if (operation.setup !== undefined && opts.answers !== undefined) {
        // An answers file is a script: nothing is asked. A flag given beside it wins over the file.
        const loaded = loadAnswersFile(opts.answers);
        if (!loaded.ok) throw new OperationError(loaded.reason);
        input = { ...operation.setup.input(loaded.answers), ...input };
        secrets = loaded.secrets;
      } else if (
        operation.setup !== undefined &&
        runtime.collect !== undefined &&
        opts.yes !== true &&
        !(operation.setup.wizard === 'capability' && input.capability === 'phone')
      ) {
        const answers = operation.setup.answers(input);
        const collected = await (operation.setup.wizard === undefined
          ? runtime.collect(answers, undefined, home)
          : runtime.collect(answers, { wizard: operation.setup.wizard, home }, home));
        if (!collected.ok) throw new OperationError(collected.reason);
        input = operation.setup.input(collected.answers);
        secrets = collected.secrets;
        reviewed = collected.confirmed === true;
      }
      if (spec.ask !== undefined && input[spec.ask.field] === undefined && (spec.ask.when?.(input) ?? true)) {
        if (runtime.isTerminal !== true || runtime.ask === undefined) throw new OperationError(spec.ask.missing);
        input[spec.ask.field] = await runtime.ask(spec.ask.question);
      }
      // A person who confirmed the change at the wizard's review is not asked a second time.
      const confirmedVia: ConfirmedVia | undefined = reviewed
        ? 'prompt'
        : await confirmation(operation, input, opts.yes === true, runtime, home);
      // Protected values an operation needs are typed now, after the confirmation, at this terminal only.
      if ((operation.terminalSecrets || operation.confirm?.batch) && secrets === undefined) {
        const parsed = operation.input.safeParse(input);
        if (parsed.success) {
          await runTerminalSetup(operation, parsed.data, runtime, home);
          secrets = await askTerminalSecrets(operation, parsed.data, runtime, home);
        }
      }
      const ctx = createOperationContext({
        home,
        via: 'cli',
        services: runtime.services,
        ...(confirmedVia ? { confirmedVia } : {}),
        ...(secrets ? { secrets } : {}),
      });
      let next: Record<string, unknown> | undefined = input;
      const following = follow !== undefined && self.getOptionValue(follow.attributeName()) === true;
      let last: unknown;
      while (next !== undefined) {
        const output = await runtime.registry.invoke(ctx, operation.name, next, {
          confirmed: confirmedVia !== undefined,
        });
        last = output;
        const printable =
          opts.json === true && spec.envelopeJson ? buildUntrustedEnvelope(operation.output, output) : output;
        runtime.stdout(
          opts.json !== true && spec.print !== undefined
            ? spec.print(output)
            : formatOutput(printable, { json: opts.json === true, untrusted }),
        );
        const code = spec.exitCode?.(output) ?? 0;
        if (code !== 0) runtime.setExitCode(code);
        next = following ? spec.follow?.next(next, output) : undefined;
      }
      if (spec.after !== undefined && opts.json !== true) {
        await spec.after({ runtime, home, input, output: last, reviewed });
      }
    } catch (error) {
      const message =
        error instanceof ZodError ? issueText(error, labels) : error instanceof Error ? error.message : String(error);
      runtime.stderr(formatError(message));
      runtime.setExitCode(1);
    }
  });
  return command;
}

/**
 * Registers a command that wraps no operation because it owns the process (`start`). It takes
 * `--home`, resolves the home the same way an operation command does and reports a failure the same
 * way; `run` gets the runtime and the home. Such a command needs an entry in exclusions.ts.
 */
export function registerProcessCommand(
  parent: Command,
  spec: { name: string; description: string },
  run: (call: { runtime: CliRuntime; home: HomePath }) => Promise<void>,
): Command {
  const command = parent
    .command(spec.name)
    .description(spec.description)
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)');
  command.action(async (...args: unknown[]) => {
    const self = args.at(-1) as Command;
    const runtime = runtimes.get(root(self));
    if (runtime === undefined) throw new Error('registerProcessCommand: bindCliRuntime was not called on the program');
    try {
      const home = resolveHome({ flag: self.opts<{ home?: string }>().home, env: runtime.env });
      await loadSignUpChoice(home);
      await run({ runtime, home });
    } catch (error) {
      runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
      runtime.setExitCode(1);
    }
  });
  return command;
}

/** The largest file a `text-file` argument reads, in bytes. */
const TEXT_FILE_MAX_BYTES = 4 * 1024 * 1024;

/** The name a `text-file` argument of `-` is given: the text was piped in, not read from a file. */
export const PIPED_TEXT_NAME = 'pasted.txt';

/**
 * The base name and UTF-8 content of the file `flag` names, or of what is piped in when it is `-`; a
 * failure names the flag, never the content.
 */
export function textFile(
  flag: string,
  path: unknown,
  maxBytes = TEXT_FILE_MAX_BYTES,
  readPiped: () => string = () => readFileSync(0, 'utf8'),
): { name: string; text: string } {
  const file = String(path);
  if (file === '-') {
    let piped: string;
    try {
      piped = readPiped();
    } catch {
      throw new OperationError(`${flag}: nothing could be read from what was piped in`);
    }
    if (Buffer.byteLength(piped, 'utf8') > maxBytes) {
      throw new OperationError(`${flag}: what was piped in is larger than ${maxBytes} bytes`);
    }
    return { name: PIPED_TEXT_NAME, text: piped };
  }
  let text: string;
  try {
    if (statSync(file).size > maxBytes) {
      throw new OperationError(`${flag}: ${file} is larger than ${maxBytes} bytes`);
    }
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error instanceof OperationError) throw error;
    throw new OperationError(`${flag}: cannot read ${file}`);
  }
  return { name: basename(file), text };
}

/** The JSON object in the file an option names; a failure names the option, never the content. */
function jsonFile(option: Option, path: unknown): Record<string, unknown> {
  const flag = option.long ?? option.flags;
  let text: string;
  try {
    text = readFileSync(String(path), 'utf8');
  } catch {
    throw new OperationError(`${flag}: cannot read ${String(path)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OperationError(`${flag}: the file is not JSON; write one object of answers`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OperationError(`${flag}: the file must hold one JSON object of answers`);
  }
  return parsed as Record<string, unknown>;
}

/** How the call was confirmed (`--yes` or a person at the prompt); undefined when the operation needs no confirmation for this input. */
/**
 * Shows a person at the terminal what they have to agree to, or to start by hand, before `operation`
 * applies, and waits until its test succeeds. Nothing is started for them. Typing "stop" leaves everything as it was.
 */
export async function runTerminalSetup(
  operation: AnyOperation,
  input: unknown,
  runtime: CliRuntime,
  home: HomePath,
): Promise<void> {
  if (runtime.isTerminal !== true || runtime.ask === undefined) return;
  const setup = await operation.terminalSetup?.(home, input, runtime.services);
  if (setup === undefined) return;
  runtime.stdout(`\n${setup.text}\n\n`);
  if (setup.acknowledge !== undefined) {
    const answer = await runtime.ask(`${setup.acknowledge} Type "yes" to agree and go on: `);
    if (answer.trim().toLowerCase() !== 'yes') throw new OperationError('Stopped; nothing changed.');
    const tested = await setup.test();
    if (!tested.ok) throw new OperationError(`${tested.reason} Nothing changed. ${tested.fix ?? ''}`.trim());
    return;
  }
  for (;;) {
    const answer = await runtime.ask('Press Enter when it is running, or type "stop": ');
    if (answer.trim().toLowerCase() === 'stop') throw new OperationError('Stopped; nothing changed.');
    const tested = await setup.test();
    if (tested.ok) return;
    runtime.stdout(`Not yet: ${tested.reason}\n`);
  }
}

/**
 * Asks a person at the terminal for the protected values `operation` needs for `input`. Without a
 * terminal nothing is asked and the map is empty: the handler then refuses, naming the fix.
 */
export async function askTerminalSecrets(
  operation: AnyOperation,
  input: unknown,
  runtime: CliRuntime,
  home: HomePath,
): Promise<ReadonlyMap<string, Secret>> {
  const batch = await operation.confirm?.batch?.({ home, services: runtime.services }, input);
  if (batch) {
    if (!runtime.isTerminal || !runtime.ask) throw new OperationError('Setup needs a person at the terminal.');
    for (const change of batch.decisions) {
      const answer = await runtime.ask(`${change} Type yes to confirm: `);
      if (answer.trim().toLowerCase() !== 'yes') throw new OperationError('Cancelled. Nothing changed.');
    }
  }
  const fields = batch?.fields ?? operation.terminalSecrets?.(input, runtime.services) ?? [];
  const secrets = new Map<string, Secret>();
  if (fields.length === 0 || runtime.isTerminal !== true || runtime.askSecret === undefined) return secrets;
  const help = operation.terminalHelp?.(input, runtime.services);
  if (help !== undefined) runtime.stdout(`\n${help}\n\n`);
  for (const field of fields) {
    const value = await runtime.askSecret(field);
    if (value === undefined) {
      if (field.required) throw new OperationError(`${field.name} is required; nothing changed.`);
      continue;
    }
    secrets.set(field.name, value);
  }
  return secrets;
}

async function confirmation(
  operation: AnyOperation,
  input: Record<string, unknown>,
  yes: boolean,
  runtime: CliRuntime,
  home: HomePath,
): Promise<ConfirmedVia | undefined> {
  const confirm = operation.confirm;
  if (confirm === undefined) return undefined;
  const parsed = operation.input.safeParse(input);
  // An invalid input fails in invoke with the field errors.
  if (!parsed.success || !confirm.required(parsed.data)) return undefined;
  let description = confirm.describe(parsed.data);
  if (confirm.batch) {
    if (!runtime.isTerminal || yes) throw new OperationError('Setup needs a person at the terminal.');
    const review = await confirm.batch({ home, services: runtime.services }, parsed.data);
    runtime.stdout(`${review.summary}\n`);
    description = 'Apply the reviewed setup?';
  }
  if (confirm.preview !== undefined) {
    const ctx = createOperationContext({ home, via: 'cli', services: runtime.services });
    const preview = await confirm.preview(ctx, parsed.data);
    if (preview !== '') description = `${description}\n${preview}\n`;
  }
  const scriptable = isScriptable(confirm, parsed.data);
  if (yes && scriptable) return 'yes-flag';
  if (yes || runtime.confirm === undefined) {
    // A change a script may confirm is still asked of the person who is there (PANT-3749).
    if (!yes && runtime.isTerminal === true && runtime.ask) {
      const answer = await runtime.ask(`${description} Type yes to confirm.`);
      if (answer !== 'yes') throw new OperationError('Cancelled; nothing changed.');
      return 'prompt';
    }
    throw new OperationError(
      scriptable
        ? `${description} Re-run with --yes to confirm.`
        : `${description} A person must confirm this in an interactive terminal; --yes does not apply.`,
    );
  }
  if (!(await runtime.confirm(description))) throw new OperationError('Cancelled; nothing changed.');
  return 'prompt';
}

/** A `yes|no` option value (`--meeting-link`, `--waiting`), shared by command modules so they stay thin wrappers. */
export function parseYesNo(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (v === 'yes' || v === 'true') return true;
  if (v === 'no' || v === 'false') return false;
  throw new InvalidArgumentError(`write yes or no, not ${JSON.stringify(value)}`);
}
