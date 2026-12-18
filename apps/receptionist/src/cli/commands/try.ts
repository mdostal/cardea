// `cardea try <slug>` (PANT-3007): a short conversation with a receptionist in the terminal to get the feel of how
// it sounds, with no memory and nothing stored; `--voice` runs it on the local voice page. An interactive session,
// not an operation: it is listed in operations/exclusions.ts (see operations/interactive/try-it.ts).
//
// `cardea try-session …`: thin wrappers over the try operations the API and MCP reach. The sessions live in the
// operator service, so in a one-shot CLI process they fail naming the fix; they are here so every operation has
// its CLI form.
import type { Command } from 'commander';
import { resolveHome } from '../../home/resolve.js';
import { cliRuntimeOf, registerOperationCommand } from '../../operations/commander.js';
import { stdinLines } from '../../operations/interactive/talk.js';
import { confirmAtTerminal, keepAtTerminal, runSpokenTry, runTryIt } from '../../operations/interactive/try-it.js';
import { tryEndOperation, trySayOperation, tryStartOperation } from '../../operations/ops/try.js';
import { parseSlug } from '../../store/slug.js';
import { formatError } from '../output.js';

export function registerCommands(program: Command): void {
  program
    .command('try')
    .description(
      'Try a receptionist to get the feel of how it sounds: you are the caller, nothing is remembered or stored; an empty line finishes.',
    )
    .argument('<slug>', 'the receptionist to try')
    .option('--voice', 'talk by voice on the local voice page instead of typing (needs browser voice set up)')
    .option('--home <path>', 'the instance home (default: CARDEA_HOME, then cardea under the XDG data directory)')
    .action(async (named: string, flags: { voice?: boolean; home?: string }, self: Command) => {
      const runtime = cliRuntimeOf(self);
      try {
        const slug = parseSlug(named);
        if (!slug.ok) throw new Error(`cardea try: ${slug.reason}`);
        const home = resolveHome({ flag: flags.home, env: runtime.env });
        if (flags.voice) {
          await runSpokenTry(runtime, { slug: slug.slug, home });
          return;
        }
        await runTryIt(
          { slug: slug.slug, home },
          {
            ...(runtime.openTry === undefined ? {} : { openTrial: runtime.openTry }),
            lines: stdinLines(),
            write: (line) => runtime.stdout(`${line}\n`),
            confirm: confirmAtTerminal(runtime),
            keep: keepAtTerminal(runtime, home),
          },
        );
      } catch (error) {
        runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
        runtime.setExitCode(1);
      }
    });

  const session = program
    .command('try-session')
    .description('The try-it operations the API and MCP reach; sessions live in the operator service.');
  const sessionArg = {
    name: 'session',
    field: 'session_id',
    description: 'the session id try-session start printed',
  } as const;
  registerOperationCommand(session, tryStartOperation, {
    name: 'start',
    arguments: [{ name: 'slug', field: 'slug', description: 'the receptionist' }],
  });
  registerOperationCommand(session, trySayOperation, {
    name: 'say',
    arguments: [
      sessionArg,
      { name: 'text', field: 'text', description: 'what the caller says, or how it should sound' },
    ],
  });
  registerOperationCommand(session, tryEndOperation, { name: 'end', arguments: [sessionArg] });
}
