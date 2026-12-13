// Where a receptionist's phone setup stands (s1-wizard-e2e). Buying a number and binding it happen
// after the receptionist exists, and either can fail at the carrier. A failure is not rolled back
// (a bought number cannot be un-bought): the receptionist stays, its phone path is `pending`, and
// what setup was asked to do is kept here so `cardea settings wizard <slug> phone` can finish it.
//
// The state lives in the receptionist's own file. It holds the receptionist's own number choice and
// a reason Cardea wrote itself; never a credential.
import type { DoctorFinding } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';
import { openSystemStore } from '../store/system-store.js';
import type { PhoneIntent } from '../wizard/steps/phone.js';
import { phoneSetupCommand } from './start-hook.js';

const KEY = 'phone_setup';

export interface PhoneSetupState {
  status: 'ready' | 'pending';
  intent: PhoneIntent;
  /** Why it is pending, in Cardea's own words. */
  reason?: string;
}

export async function readPhoneSetup(store: Store): Promise<PhoneSetupState | undefined> {
  const row = await store.get<{ value: string }>('select value from meta where key = ?', [KEY]);
  if (row === undefined) return undefined;
  try {
    const parsed = JSON.parse(row.value) as PhoneSetupState;
    return parsed.status === 'ready' || parsed.status === 'pending' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function writePhoneSetup(store: Store, state: PhoneSetupState): Promise<void> {
  await store.run(
    'insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value',
    [KEY, JSON.stringify(state)],
  );
}

/** What `doctor` says of one receptionist's phone setup: a failure naming the retry while it is pending. */
export function phoneSetupFinding(slug: string, state: PhoneSetupState | undefined): DoctorFinding | undefined {
  if (state === undefined) return undefined;
  if (state.status === 'pending') {
    return {
      level: 'fail',
      message: `${slug}: phone: pending. The phone number is not set up yet${state.reason ? ` (${state.reason})` : ''}, so no call can arrive.`,
      fix: `Run ${phoneSetupCommand(slug)}.`,
    };
  }
  return state.intent.number.choice === 'skip'
    ? {
        level: 'note',
        message: `${slug}: phone: no number was chosen; run ${phoneSetupCommand(slug)} after choosing one.`,
      }
    : { level: 'ok', message: `${slug}: phone: the number is set up.` };
}

/** The phone-setup findings of every receptionist in a home, for `cardea doctor`. */
export async function phoneDoctorFindings(home: HomePath): Promise<DoctorFinding[]> {
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  const findings: DoctorFinding[] = [];
  try {
    for (const row of await registry.listReceptionists()) {
      try {
        const finding = phoneSetupFinding(row.slug, await readPhoneSetup(await stores.get(row.slug)));
        if (finding !== undefined) findings.push(finding);
      } catch {
        // A receptionist that cannot open is reported by its own check.
      }
    }
  } finally {
    await stores.closeAll();
    await registry.close();
  }
  return findings;
}
