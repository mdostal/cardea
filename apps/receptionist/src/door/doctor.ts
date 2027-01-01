// `cardea doctor` check for the shared page of all companies (PANT-4911).
// Silent when the shared page is not set up on this account; otherwise reports whether it runs,
// on which address, and which joined company it cannot reach.
import { existsSync } from 'node:fs';
import type { DoctorFinding } from '@cardea/conversation';
import { runningService } from '../home/run-file.js';
import { createCompanies } from './companies.js';
import { DEFAULT_DOOR_PORT } from './service.js';
import { doorFolder, openDoorStore } from './store.js';

export async function doorDoctorFindings(
  env: Readonly<Record<string, string | undefined>>,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<DoctorFinding[]> {
  const folder = doorFolder(env);
  if (folder === undefined || !existsSync(folder)) return [];
  const store = openDoorStore(folder);
  const companies = store.companies();
  const kept = store.address();
  const running = runningService(folder);
  if (companies.length === 0 && kept === undefined && running === undefined) return [];

  const findings: DoctorFinding[] = [];
  const fetchImpl = opts.fetchImpl ?? fetch;
  let answers = false;
  if (running !== undefined) {
    try {
      answers = (await fetchImpl(`${running.operatorUrl}/health`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      answers = false;
    }
  }
  const localUrl = running?.operatorUrl ?? `http://127.0.0.1:${env.CARDEA_DOOR_PORT ?? DEFAULT_DOOR_PORT}`;
  const address = kept === undefined ? `${localUrl}/ui/ (local only)` : `${kept.url}/ui/`;
  if (answers) {
    findings.push({
      level: 'ok',
      message: `Shared page (door): running at ${address}`,
    });
  } else {
    findings.push({
      level: 'warn',
      message: `Shared page (door): not running (address ${address})`,
      fix: 'Start it with cardea door start, or remove it with cardea door stop --for-good.',
    });
  }

  if (companies.length > 0) {
    const listed = await createCompanies(store).list();
    const down = listed.filter((one) => one.state !== 'up');
    if (down.length === 0) {
      findings.push({
        level: 'ok',
        message: `Shared page companies: all ${listed.length} reachable (${listed.map((one) => one.name).join(', ')})`,
      });
    } else {
      for (const one of down) {
        const record = store.company(one.tag);
        findings.push({
          level: 'warn',
          message: `Shared page cannot reach ${one.name}${record === undefined ? '' : ` (${record.folder})`}`,
          fix: `Start ${one.name}'s service, or take it off the shared page with cardea door remove ${JSON.stringify(one.name)}.`,
        });
      }
    }
  }

  return findings;
}
