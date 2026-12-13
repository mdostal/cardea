// The one reader of the recording block outside src/settings (s1-recording-minimum, B5.22). It
// goes through the settings service, so the block is validated before anything here sees it, and
// hands the rest of the application a small policy object in its own words. Nothing here writes:
// changing the recording default is a settings change that a person confirms (D41).
import type { DoctorFinding } from '@cardea/conversation';
import type { HomePath } from '../home/resolve.js';
import { openInstalledRegistry } from '../settings/install.js';
import { readSettings } from '../settings/service.js';
import { ReceptionistStores } from '../store/receptionist-store.js';
import type { Store } from '../store/sqlite.js';

/** A receptionist's recording choice. `audioDefault` is null until the operator has answered the question. */
export interface RecordingPolicy {
  audioDefault: boolean | null;
  announce: boolean;
  perCallOverride: boolean;
}

/** The question the setup wizard asks, as its recording step words it, and the setting behind it. */
export const RECORDING_QUESTION = Object.freeze({
  step: 'Call recording',
  question: 'Record call audio?',
  setting: 'recording.audio_default',
});

/** The recording policy of the receptionist `scope` is the file of. */
export async function readRecordingPolicy(scope: Store): Promise<RecordingPolicy> {
  const { recording } = (await readSettings(scope)).document;
  return Object.freeze({
    audioDefault: recording.audio_default,
    announce: recording.announce,
    perCallOverride: recording.per_call_override,
  });
}

/** The policy of the receptionist `scope` is the file of, read afresh on every call: what a running host is given. */
export function recordingPolicyOf(scope: Store): () => Promise<RecordingPolicy> {
  return () => readRecordingPolicy(scope);
}

/** Why a receptionist whose recording question is unanswered takes no call, and how to answer it. */
export function recordingNotChosen(receptionist: string): { message: string; fix: string } {
  return {
    message: `${receptionist}: call recording has not been chosen, so this receptionist takes no call. The setup wizard's "${RECORDING_QUESTION.step}" step asks "${RECORDING_QUESTION.question}" and it has not been answered.`,
    fix: `Run the setup wizard for ${receptionist}, or cardea settings set ${receptionist} ${RECORDING_QUESTION.setting} true (record) or false (do not record).`,
  };
}

/**
 * The doctor's recording check for one receptionist: a failure while the question is unanswered
 * and a channel is set up (a call could arrive), nothing while no channel is, and otherwise one
 * line saying what is recorded.
 */
export function recordingFinding(
  receptionist: string,
  policy: RecordingPolicy,
  hasChannel: boolean,
): DoctorFinding | undefined {
  if (policy.audioDefault === null) {
    return hasChannel ? { level: 'fail', ...recordingNotChosen(receptionist) } : undefined;
  }
  return {
    level: 'ok',
    message: policy.audioDefault
      ? `${receptionist}: phone calls are recorded as audio through the carrier, after an announcement; every other path keeps a transcript only.`
      : `${receptionist}: no audio is recorded; a transcript is kept.`,
  };
}

/** The recording findings of every receptionist in a home, for `cardea doctor`. */
export async function recordingDoctorFindings(home: HomePath): Promise<DoctorFinding[]> {
  const registry = await openInstalledRegistry(home);
  const stores = new ReceptionistStores(home, registry);
  const findings: DoctorFinding[] = [];
  try {
    for (const row of await registry.listReceptionists()) {
      try {
        const store = await stores.get(row.slug);
        const { document } = await readSettings(store);
        const finding = recordingFinding(
          row.slug,
          await readRecordingPolicy(store),
          (document.adapters.channel ?? null) !== null,
        );
        if (finding !== undefined) findings.push(finding);
      } catch {
        // A receptionist that cannot open, or whose settings are not valid, is reported by its own check.
      }
    }
  } finally {
    await stores.closeAll();
    await registry.close();
  }
  return findings;
}
