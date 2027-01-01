// `cardea door …` (PANT-4909): one page for all companies on this computer. Each command acts outside every install,
// so none wraps an operation; each is listed in operations/exclusions.ts.
import type { Command } from 'commander';
import { cliRuntimeOf } from '../../operations/commander.js';
import {
  type DoorIo,
  runDoorAdd,
  runDoorAddress,
  runDoorCode,
  runDoorDevices,
  runDoorDevicesRemove,
  runDoorList,
  runDoorRemove,
  runDoorServe,
  runDoorStart,
  runDoorStop,
} from '../../operations/interactive/door.js';
import { formatError } from '../output.js';

export function registerCommands(program: Command): void {
  const door = program
    .command('door')
    .description('One page, one address and one sign-in for all your companies on this computer.');

  const run = async (self: Command, action: (io: DoorIo) => Promise<void> | void): Promise<void> => {
    const runtime = cliRuntimeOf(self);
    try {
      await action({
        env: runtime.env,
        isTerminal: runtime.isTerminal === true,
        services: runtime.services,
        write: runtime.stdout,
        ...(runtime.ask === undefined ? {} : { ask: runtime.ask }),
      });
    } catch (error) {
      runtime.stderr(formatError(error instanceof Error ? error.message : String(error)));
      runtime.setExitCode(1);
    }
  };

  door
    .command('add <folder>')
    .description('Add a company, by the folder it keeps its data in.')
    .action((folder: string, _flags, self: Command) => run(self, (io) => runDoorAdd(folder, io)));
  door
    .command('remove <company>')
    .description('Take a company off the shared page; the company itself stays as it is.')
    .action((company: string, _flags, self: Command) => run(self, (io) => runDoorRemove(company, io)));
  door
    .command('list')
    .description('The companies on the shared page and whether each is running.')
    .action((_flags, self: Command) => run(self, runDoorList));
  door
    .command('start')
    .description('Start the shared page as a service, now and whenever this computer starts.')
    .action((_flags, self: Command) => run(self, runDoorStart));
  door
    .command('stop')
    .description('Stop the shared page; its address, companies and devices are kept unless --for-good is given.')
    .option(
      '--for-good',
      'end every session it opened, remove its service, give back its address and forget companies and devices',
    )
    .action((flags: { forGood?: boolean }, self: Command) => run(self, (io) => runDoorStop(flags, io)));
  door
    .command('address')
    .description('Show the private address of the shared page, or choose it once, over Tailscale.')
    .option('--port <port>', 'the port of the address (default: the first free one of 443 and 8443 to 8449)')
    .option('--yes', 'take the address without being asked')
    .action((flags: { port?: string; yes?: boolean }, self: Command) => run(self, (io) => runDoorAddress(flags, io)));
  door
    .command('code')
    .description('Print a one-time code that signs a device in to all companies, at a terminal only.')
    .option('--name <label>', 'a label for the device')
    .action((flags: { name?: string }, self: Command) => run(self, (io) => runDoorCode(flags, io)));
  const devices = door
    .command('devices')
    .description('The devices signed in at the shared page.')
    .action((_flags, self: Command) => run(self, runDoorDevices));
  devices
    .command('remove <device>')
    .description('Sign a device out of every company, by its number or name.')
    .action((device: string, _flags, self: Command) => run(self, (io) => runDoorDevicesRemove(device, io)));
  door
    .command('serve', { hidden: true })
    .description('Run the shared page in this window; the service started by `door start` runs this.')
    .action((_flags, self: Command) =>
      run(self, async (io) => {
        const running = await runDoorServe(io);
        const stop = () => void running.close().finally(() => process.exit(0));
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      }),
    );
}
