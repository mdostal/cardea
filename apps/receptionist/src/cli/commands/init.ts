// `cardea init`: a thin wrapper over the `init` operation; no logic here. The flags map to answers
// of the setup wizard; without --yes the terminal asks for the rest.
import { type Command, Help } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { openInBrowser } from '../../operations/interactive/flayr-link.js';
import { runSetupBrowser } from '../../operations/interactive/setup-browser.js';
import { runSetupModel } from '../../operations/interactive/setup-model.js';
import { tryAfterSetup } from '../../operations/interactive/try-it.js';
import { setupChromeOperation } from '../../operations/ops/doctor.js';
import { initOperation } from '../../operations/ops/init.js';
import { scenarioApplyOperation } from '../../operations/ops/scenario.js';
import { SETUP_OPTIONS } from '../../operations/ops/setup.js';
import { setupApplyOperation } from '../../operations/ops/setup-apply.js';
import {
  setupChatEditOperation,
  setupChatFinishOperation,
  setupChatSayOperation,
  setupChatShowOperation,
  setupChatStartOperation,
} from '../../operations/ops/setup-chat.js';
import { setupOverviewOperation, setupPrepareOperation } from '../../operations/ops/setup-guide.js';
import { setupTalkStartOperation } from '../../operations/ops/setup-talk.js';
import { formatError } from '../output.js';

export function registerCommands(program: Command): void {
  registerOperationCommand(
    program.command('scenario').description('Install a scenario with terminal review.'),
    scenarioApplyOperation,
    {
      name: 'apply',
      options: [{ flags: '--file <file>', field: 'scenario', read: 'text', description: 'scenario YAML' }],
    },
  );
  const setup = registerOperationCommand(program, initOperation, {
    name: 'init',
    options: [
      { flags: '--receptionist <slug>', field: 'receptionist', description: 'the slug of the first receptionist' },
      ...SETUP_OPTIONS,
    ],
    // Once set up at the terminal, the wizard offers to try it (PANT-3007).
    after: tryAfterSetup,
  }).alias('setup');
  // Its subcommands are typed as `cardea setup …`, so their help says so (PANT-3410); `init` keeps its own.
  // Commands made under `setup` from here on inherit this.
  setup.configureHelp({
    commandUsage: (cmd) => {
      const usage = new Help().commandUsage(cmd);
      return cmd === setup ? usage : usage.replace(/^cardea init /, 'cardea setup ');
    },
  });
  registerOperationCommand(setup, setupApplyOperation, {
    name: 'apply',
    arguments: [
      { name: 'answers.yaml', field: 'answers', description: 'setup YAML', read: 'yaml-input', maxBytes: 65536 },
    ],
  });
  registerOperationCommand(setup, setupChromeOperation, { name: 'chrome' });
  registerOperationCommand(setup, setupOverviewOperation, { name: 'overview' });
  registerOperationCommand(setup, setupPrepareOperation, { name: 'prepare' });
  // PANT-3394: setting up by chatting; the browser's start page uses the same operations.
  const chatId = { flags: '--chat <id>', field: 'chat_id', description: 'the setup chat; the open one when left out' };
  const chat = setup.command('chat').description('Set up assistants and what they do by saying what you want.');
  registerOperationCommand(chat, setupChatStartOperation, {
    name: 'start',
    options: [{ flags: '--fresh', field: 'fresh', description: 'leave the open chat and start over' }],
  });
  registerOperationCommand(chat, setupChatSayOperation, {
    name: 'say',
    arguments: [{ name: 'text', field: 'text', description: 'what you want, in your own words' }],
    options: [chatId],
  });
  registerOperationCommand(chat, setupChatShowOperation, { name: 'show', options: [chatId] });
  registerOperationCommand(chat, setupChatEditOperation, {
    name: 'edit',
    arguments: [
      { name: 'what', field: 'what', description: 'company, assistant or role' },
      {
        name: 'id',
        field: 'id',
        description: 'the part to change, such as a1; left out, one is added',
        optional: true,
      },
    ],
    options: [
      { flags: '--name <name>', field: 'name', description: 'the name of the company or the assistant' },
      { flags: '--manner <text>', field: 'manner', description: 'how the assistant comes across' },
      { flags: '--character <text>', field: 'character', description: 'who the assistant is, in a sentence or two' },
      { flags: '--kind <kind>', field: 'kind', description: 'what the role is, from cardea roles templates' },
      { flags: '--job <text>', field: 'job', description: 'what the role does, in a few words' },
      {
        flags: '--assistants <list>',
        field: 'assistants',
        description: 'who may do the role, comma-separated; the first normally does',
        parse: (value) =>
          value
            .split(',')
            .map((one) => one.trim())
            .filter(Boolean),
      },
      { flags: '--remove', field: 'remove', description: 'take it out of the draft' },
      chatId,
    ],
  });
  registerOperationCommand(chat, setupChatFinishOperation, { name: 'finish', options: [chatId] });
  // PANT-3461: the same by talking. It prints the interview to hold: `cardea talk setup-helper --intake <name>`.
  registerOperationCommand(setup, setupTalkStartOperation, {
    name: 'talk',
    options: [{ flags: '--fresh', field: 'fresh', description: 'leave the last interview and begin another one' }],
  });
  // The model for the chat and for what it creates. It takes a key, so it wraps no operation (exclusions.ts).
  setup
    .command('model')
    .description('Choose the model your assistants think with and type its key, at a terminal only.')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (flags: { home?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        const { ask, askSecret } = runtime;
        const registry = runtime.services.setupChat?.registry;
        if (registry === undefined || ask === undefined || askSecret === undefined) {
          throw new Error('Run cardea setup model in an interactive terminal. Nothing changed.');
        }
        // Also from `cardea setup --home <path> model`.
        const { home } = { ...self.optsWithGlobals<{ home?: string }>(), ...flags };
        await runSetupModel(home === undefined ? {} : { home }, {
          env: runtime.env,
          isTerminal: runtime.isTerminal === true,
          registry,
          ask,
          askSecret,
          write: runtime.stdout,
        });
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
  // PANT-3320: the first setup in the browser. It owns the process and prints a pairing code, so it
  // wraps no operation and is listed in operations/exclusions.ts.
  setup
    .command('browser')
    .description(
      'Set up in the browser: prepare the instance home, start Cardea and print the setup wizard address with a one-time pairing code, at a terminal only.',
    )
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .option('--open', 'open the page in your browser; on a machine without a desktop the address is printed')
    .action(async (flags: { home?: string; open?: boolean }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        await runSetupBrowser(flags, {
          env: runtime.env,
          isTerminal: runtime.isTerminal === true,
          services: runtime.services,
          ...(runtime.startService === undefined ? {} : { startService: runtime.startService }),
          openPage: openInBrowser,
          write: runtime.stdout,
        });
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
}
