// Lets the running service restart itself when a person asks for it in the browser (PANT-3453): after a phone
// number is set up, the public listener and the tunnel start with the service. Only the process that this
// machine's own Cardea service runs may do it, so a second Cardea on the machine never restarts the first.
//
// With several homes on one machine (PANT-3662) each runs as a service of its own name. The process finds
// its own unit in its control group, and restarts that one only when the unit's main process is itself.
import type { HostShell } from './host.js';
import { SERVICE_UNIT } from './service.js';

const TIMEOUT_MS = 5_000;
/** A Cardea service unit, `cardea.service` or `cardea-<tag>.service`, and never an update service. */
const CARDEA_UNIT = /^cardea(?:-[a-z0-9-]+)?\.service$/;

export interface SelfRestart {
  canRestart(): Promise<boolean>;
  /** Asks the service manager and returns at once; false when this process is not the service. */
  restart(): Promise<boolean>;
}

/** The Cardea unit named in a `/proc/<pid>/cgroup` text, or undefined. */
export function unitOfCgroup(text: string): string | undefined {
  for (const line of text.split('\n')) {
    const unit = line.trim().split('/').at(-1) ?? '';
    if (CARDEA_UNIT.test(unit) && !unit.endsWith('-update.service')) return unit;
  }
  return undefined;
}

export function selfRestart(shell: HostShell, pid: number = process.pid): SelfRestart {
  const ownUnit = async (): Promise<string> => {
    const read = await shell.run(['cat', `/proc/${pid}/cgroup`], { timeoutMs: TIMEOUT_MS });
    return (read.code === 0 ? unitOfCgroup(read.stdout) : undefined) ?? SERVICE_UNIT;
  };
  const mine = async (): Promise<string | undefined> => {
    const unit = await ownUnit();
    const shown = await shell.run(['systemctl', '--user', 'show', '--property=MainPID', '--value', unit], {
      timeoutMs: TIMEOUT_MS,
    });
    return shown.code === 0 && shown.stdout.trim() === String(pid) ? unit : undefined;
  };
  return {
    canRestart: async () => (await mine()) !== undefined,
    async restart() {
      const unit = await mine();
      if (unit === undefined) return false;
      const asked = await shell.run(['systemctl', '--user', '--no-block', 'restart', unit], {
        timeoutMs: TIMEOUT_MS,
      });
      return asked.code === 0;
    },
  };
}
