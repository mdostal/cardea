// The readiness check of meetings over stored receptionists (PANT-3284): read for the operator
// (`meetings list`, `meetings show`, `cardea doctor`), and asked by the running service before a join.
import type { DoctorFinding } from '@cardea/conversation';
import type { PublicKnowledgeReader } from '@cardea/conversation/public';
import type { HomePath } from '../home/resolve.js';
import type { JoinerKinds } from '../meetings/joiners.js';
import { missingText, type Readiness, readinessOf } from '../meetings/readiness.js';
import type { MeetingRunnerClock } from '../meetings/runner.js';
import type { StoredMeeting } from '../meetings/store.js';
import { meetingsOf } from '../settings/schema.js';
import { type ScreeningSettingsDocument, settingsConfigSource } from '../settings/screening-source.js';
import { readSettings } from '../settings/service.js';
import type { Slug } from '../store/slug.js';
import { withReceptionistFile } from './meetings-access.js';

/** A notice that hangs delays no meeting longer than this. */
const TELL_MS = 5_000;
const AGAIN_MS = 30_000;

export interface ReadinessDeps {
  kinds: JoinerKinds;
  publicKnowledge(home: HomePath, slug: Slug): Promise<PublicKnowledgeReader>;
}

export type ReadReadiness = (home: HomePath, slug: Slug) => Promise<Readiness>;

export const createReadiness =
  ({ kinds, publicKnowledge }: ReadinessDeps): ReadReadiness =>
  async (home, slug) => {
    const { document } = await withReceptionistFile(home, slug, readSettings);
    const name = await settingsConfigSource({
      readSettings: async () => document as unknown as ScreeningSettingsDocument,
    })
      .load()
      .then(
        (config) => config.receptionistName,
        () => undefined,
      );
    // Counted through the door a conversation reads through, so what nobody could hear does not count.
    const publicEntries = (await (await publicKnowledge(home, slug)).list()).length;
    return readinessOf({ slug, document, name, publicEntries, kinds });
  };

/** What is missing from the receptionists that join meetings, one finding per piece, for `cardea doctor`. */
export async function readinessDoctorFindings(
  home: HomePath,
  slugs: readonly Slug[],
  readiness: ReadReadiness,
): Promise<DoctorFinding[]> {
  const findings: DoctorFinding[] = [];
  for (const slug of slugs) {
    try {
      const { document } = await withReceptionistFile(home, slug, readSettings);
      if (meetingsOf(document).joiners.length === 0) continue;
      const { missing } = await readiness(home, slug);
      if (missing.length === 0) findings.push({ level: 'ok', message: `${slug}: is ready for meetings.` });
      for (const { says, fix } of missing) {
        findings.push({ level: 'warn', message: `${slug} is not ready for meetings: ${says}`, fix });
      }
    } catch {
      // A receptionist that cannot open is reported by its own check.
    }
  }
  return findings;
}

export interface ReadyGateDeps {
  slug: Slug;
  readiness(): Promise<Readiness>;
  notify?: ((text: string) => Promise<void>) | undefined;
  clock: Pick<MeetingRunnerClock, 'now' | 'setTimeout' | 'clearTimeout'>;
  warn(error: unknown, message: string): void;
}

export interface ReadyGate {
  /** For the calendar loop: looks once when a meeting comes near and once at its door. Never throws. */
  before(meeting: StoredMeeting, joinsAt: number): Promise<'join' | 'hold'>;
  /** For a join by hand: what is missing, after the operator was told when the join goes on. */
  now(): Promise<Readiness | undefined>;
}

export function createReadyGate({ slug, readiness, notify, clock, warn }: ReadyGateDeps): ReadyGate {
  /** What was found for each meeting that came near, and whether its operator was told. */
  const seen = new Map<string, { joinsAt: number; at: number; door: boolean; act: 'join' | 'hold'; told: boolean }>();

  const read = async (): Promise<Readiness | undefined> => {
    try {
      return await readiness();
    } catch (error) {
      // A check that cannot be made keeps nobody out of a meeting.
      warn(error, 'whether the receptionist is ready for a meeting could not be checked');
      return undefined;
    }
  };

  const tell = async (text: string): Promise<void> => {
    warn(new Error(text), 'a receptionist is not ready for a meeting');
    if (notify === undefined) return;
    let timer: unknown;
    const waited = new Promise<void>((resolve) => {
      timer = clock.setTimeout(resolve, TELL_MS);
    });
    const sent = notify(text).catch((error: unknown) => warn(error, 'the operator could not be told'));
    await Promise.race([sent, waited]);
    clock.clearTimeout(timer);
  };

  return {
    async before(meeting, joinsAt) {
      const { id } = meeting;
      const now = clock.now();
      const door = now >= joinsAt;
      const last = seen.get(id);
      const known = last?.joinsAt === joinsAt ? last : undefined;
      // The loop looks every few seconds: read again now and then, and once more at the door.
      if (known !== undefined && ((known.door && known.act === 'join') || (!door && now - known.at < AGAIN_MS))) {
        return known.act;
      }
      const found = await read();
      const lacks = found !== undefined && found.missing.length > 0;
      // An approval by the operator is their answer to what is missing.
      const act = lacks && meeting.reason !== 'operator' ? found.whenNotReady : 'join';
      seen.set(id, { joinsAt, at: now, door, act, told: known?.told === true || lacks });
      if (lacks && known?.told !== true) {
        const at = new Date(Date.parse(meeting.startsAt)).toISOString().slice(11, 16);
        const what =
          act === 'hold'
            ? `${slug} is held out of the meeting at ${at} UTC because it is not ready; cardea meetings approve ${slug} ${id} sends it in as it is.`
            : `${slug} joins the meeting at ${at} UTC and is not ready for it.`;
        await tell(`${what} ${missingText(found)} See cardea meetings show ${slug} ${id}.`);
      }
      return act;
    },

    async now() {
      const found = await read();
      if (found !== undefined && found.missing.length > 0 && found.whenNotReady === 'join') {
        await tell(`${slug} is about to join a meeting and is not ready for it. ${missingText(found)}`);
      }
      return found;
    },
  };
}
