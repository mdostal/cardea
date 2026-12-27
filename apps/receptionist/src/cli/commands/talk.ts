// `cardea talk <slug>` (s1-console-channel): a text conversation with a receptionist in the terminal.
// An interactive session, not an operation; it is listed in operations/exclusions.ts. It talks to the
// receptionist as it is stored in the instance home; `--config` is the development form that reads a
// screening file and a model from the environment instead. No flag takes a secret.
// `--voice` (s1-livekit-runtime) runs the local voice page instead: see operations/interactive/talk-voice.ts.
// `--vouched` (PANT-3005) has the operator vouch for `--caller` at the terminal, so the session reads and
// writes that caller's memory card; it is terminal only and no operation takes it (control/exclusions.ts).
//
// `cardea talk-session …` (ui-talk-page): thin wrappers over the talk operations the talk page calls.
// The sessions live in the operator service, so in a one-shot CLI process start, say and end fail
// naming the fix; they are here so every operation has its CLI form.

import type { Command } from 'commander';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { runTalk } from '../../operations/interactive/talk.js';
import { runTalkVoice } from '../../operations/interactive/talk-voice.js';
import {
  talkEndOperation,
  talkSayOperation,
  talkStartOperation,
  talkVoiceOperation,
} from '../../operations/ops/talk.js';
import { OperationError } from '../../operations/registry.js';
import { formatError } from '../output.js';

interface TalkFlags {
  caller?: string;
  script?: string;
  config?: string;
  voice?: boolean;
  vouched?: boolean;
  intake?: string;
  home?: string;
}

export function registerCommands(program: Command): void {
  program
    .command('talk')
    .description('Talk to a receptionist in the terminal, as a caller would; Ctrl-D or Ctrl-C hangs up.')
    .argument('[slug]', 'the receptionist to talk to')
    .option('--caller <label>', 'caller label (default console). Claimed callers are not remembered.')
    .option('--script <file>', 'replay a *.convo.yaml conversation fixture instead of typing')
    .option(
      '--config <file>',
      'development: use this JSON screening config and a model from the environment in place of the stored receptionist',
    )
    .option('--voice', 'talk by voice in a browser on this machine: starts the local LiveKit server and prints a link')
    .option(
      '--vouched',
      "vouch for --caller yourself, at this terminal: the session reads and writes that caller's memory card (default: a claim, no memory)",
    )
    .option(
      '--intake <name>',
      'hold a setup interview in place of a call: you say what receptionists you want, and it drafts them; the same name goes on where it stopped',
    )
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (slug: string | undefined, flags: TalkFlags, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        if (flags.voice) {
          if (flags.script !== undefined || flags.caller !== undefined || flags.vouched === true) {
            throw new Error(
              'cardea talk --voice takes no --script, --caller or --vouched: you are the caller on the page',
            );
          }
          const stop = new AbortController();
          const abort = (): void => stop.abort();
          process.once('SIGINT', abort);
          process.once('SIGTERM', abort);
          try {
            await runTalkVoice(
              {
                slug,
                config: flags.config,
                home: flags.home,
                ...(flags.intake === undefined ? {} : { intake: flags.intake }),
              },
              {
                env: runtime.env,
                write: (line) => runtime.stdout(`${line}\n`),
                signal: stop.signal,
                ...(runtime.openVoice ? { openStored: runtime.openVoice } : {}),
              },
            );
          } finally {
            process.off('SIGINT', abort);
            process.off('SIGTERM', abort);
          }
          return;
        }
        // The session prints its transcript, then the one-line outcome and a taken message's fields.
        await runTalk(
          {
            slug,
            caller: flags.caller,
            script: flags.script,
            config: flags.config,
            home: flags.home,
            ...(flags.vouched === true ? { vouched: true } : {}),
            ...(flags.intake === undefined ? {} : { intake: flags.intake }),
          },
          {
            env: runtime.env,
            isTerminal: runtime.isTerminal === true,
            write: (line) => runtime.stdout(`${line}\n`),
            ...(runtime.openTalk === undefined ? {} : { openStored: runtime.openTalk }),
          },
        );
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });
  registerSessionCommands(program);
}

/** `--try name=Rosie`, repeatable, into `{ name: 'Rosie' }`; the operation checks the fields. */
const tryField = (value: string, previous: unknown): Record<string, string> => {
  const at = value.indexOf('=');
  if (at < 1) throw new OperationError(`--try takes field=value, e.g. name=Rosie; got "${value}".`);
  const known = typeof previous === 'object' && previous !== null ? (previous as Record<string, string>) : {};
  return { ...known, [value.slice(0, at).trim()]: value.slice(at + 1).trim() };
};

const slugArg = { name: 'slug', field: 'slug', description: 'the receptionist' } as const;
const sessionArg = {
  name: 'session',
  field: 'session_id',
  description: 'the session id talk-session start printed',
} as const;

function registerSessionCommands(program: Command): void {
  const session = program
    .command('talk-session')
    .description('The talk operations behind the browser talk page; sessions live in the operator service.');
  registerOperationCommand(session, talkStartOperation, {
    name: 'start',
    arguments: [slugArg],
    options: [
      { flags: '--caller <label>', field: 'caller_label', description: 'who you are playing' },
      { flags: '--interview <name>', field: 'interview', description: 'hold a setup interview in place of a call' },
      {
        flags: '--try <field=value>',
        field: 'trying',
        description:
          'answer as an assistant that is not saved, e.g. --try name=Rosie --try tone="Warm and brief" (repeat; fields as in assistants set)',
        parse: tryField,
      },
    ],
  });
  registerOperationCommand(session, talkSayOperation, {
    name: 'say',
    arguments: [sessionArg, { name: 'text', field: 'text', description: 'what the caller says' }],
  });
  registerOperationCommand(session, talkEndOperation, { name: 'end', arguments: [sessionArg] });
  registerOperationCommand(session, talkVoiceOperation, {
    name: 'voice',
    arguments: [slugArg],
    options: [
      { flags: '--provider <id>', field: 'voice_provider', description: 'ask about this speech provider' },
      { flags: '--model <name>', field: 'voice_model', description: 'with this speech model' },
      { flags: '--voice <voice>', field: 'voice', description: 'and this voice' },
    ],
  });
}
