// Lets the running service restart itself when a person asks for it in the browser (PANT-3453): after a phone
// number is set up, the public listener and the tunnel start with the service. Only the process that this
// machine's own `cardea.service` runs may do it, so a second Cardea on the machine never restarts the first.
import type { HostShell } from './host.js';
import { SERVICE_UNIT } from './service.js';

const TIMEOUT_MS = 5_000;

export interface SelfRestart {
  canRestart(): Promise<boolean>;
  /** Asks the service manager and returns at once; false when this process is not the service. */
  restart(): Promise<boolean>;
}

export function selfRestart(shell: HostShell, pid: number = process.pid): SelfRestart {
  const canRestart = async (): Promise<boolean> => {
    const shown = await shell.run(['systemctl', '--user', 'show', '--property=MainPID', '--value', SERVICE_UNIT], {
      timeoutMs: TIMEOUT_MS,
    });
    return shown.code === 0 && shown.stdout.trim() === String(pid);
  };
  return {
    canRestart,
    async restart() {
      if (!(await canRestart())) return false;
      const asked = await shell.run(['systemctl', '--user', '--no-block', 'restart', SERVICE_UNIT], {
        timeoutMs: TIMEOUT_MS,
      });
      return asked.code === 0;
    },
  };
}
