// The functions behind the `meetings` operations (meetings plan 4.10). Reading a receptionist's meetings
// and deciding about one work on its own file, in whatever process asked. Joining and leaving happen in
// the running service, and so does reading the calendar: there `live` does them, and from any other
// process they are sent to it over the operator API. With no service running the command says so, and
// nothing is stored.
import type { AdapterDescriptor, DoctorFinding, Registry } from '@cardea/conversation';
import { PLIVO } from '../adapters/channel/phone-plivo/adapter.js';
import { MEET_BROWSER_ID } from '../adapters/index.js';
import { pairedPresence } from '../assistants/presence.js';
import { NO_PICTURE_NOTE } from '../character/meeting-name.js';
import { readInstalledCharacter } from '../character/store.js';
import { removeMeetingBotEnvFile } from '../character/voice.js';
import type { MeetingPlatform } from '../contracts/meeting.js';
import { askService } from '../home/ask-service.js';
import type { HomePath } from '../home/resolve.js';
import { guestConfirmation } from '../meetings/admission.js';
import { QUIET_NOW_MS } from '../meetings/behaviour/commands.js';
import { confirmation } from '../meetings/call-tools.js';
import { replyText } from '../meetings/companion/replies.js';
import { companionOf, createMeetingCompanionStore, isCompanionRoom } from '../meetings/companion/store.js';
import { createMeetingCoverSayStore } from '../meetings/cover/say-store.js';
import { coverRefusal, effectiveCover } from '../meetings/cover/settings.js';
import { createMeetingCoverStore, type MeetingCoverOverride } from '../meetings/cover/store.js';
import { type CheckedJoiner, checkedJoiner } from '../meetings/joiner-check.js';
import { type JoinerKinds, linkJoiner, transcriptChoices, usableWays } from '../meetings/joiners.js';
import { runQuiet } from '../meetings/live-transcript.js';
import { createMeetingNetworkingStore, type MeetingMode } from '../meetings/networking/store.js';
import { allowLastCall, lastCallAllowed } from '../meetings/phone-line.js';
import {
  effectiveStance,
  readStanceChoice,
  type StanceChoice,
  type StanceOwner,
  type StanceRole,
  sentForNotes,
  writeStanceChoice,
} from '../meetings/stance-choice.js';
import {
  createMeetingStore,
  MEETING_STORE_STATES,
  type MeetingStore,
  type MeetingStoreState,
} from '../meetings/store.js';
import type { SyncOutcome } from '../meetings/sync.js';
import { calendarSyncFinding, readSyncState, syncFailureText } from '../meetings/sync-state.js';
import { askForTranscript, SWITCH_SAYS, SWITCHED, transcriptStatus } from '../meetings/transcripts/status.js';
import { objectionTo, triesNow, triesOf } from '../meetings/way-claims.js';
import { hasWayIn, type WayIn, wayInOf } from '../meetings/way-in.js';
import { handJoinConfirmation } from '../meetings/ways.js';
import { servicesWays } from '../meetings/ways-list.js';
import {
  CompanionReplyAnswerSchema,
  CompanionRoomLineAnswerSchema,
} from '../operations/ops/meetings-companion-replies.js';
import { CoverReplyAnswerSchema, CoverSayAnswerSchema } from '../operations/ops/meetings-cover.js';
import { SyncAnswerSchema } from '../operations/ops/meetings-sync.js';
import type {
  ChangeBy,
  JoinerSettings,
  MeetingActionResult,
  MeetingStanceView,
  MeetingSyncResult,
  MeetingsServices,
  SettingsChangeResult,
} from '../operations/types.js';
import { type MeetingSettings, meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { type ReceptionistStore, ReceptionistStores } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { openSystemStore } from '../store/system-store.js';
import { deleteSecrets, missingSecrets, storedWith, terminalSecretFields } from './adapter-secrets.js';
import type { HomeRuntime } from './adapters.js';
import type { ReadReadiness } from './meeting-readiness.js';
import { openTranscripts } from './meeting-transcripts.js';
import {
  assertJoinable,
  auditMeeting,
  LAST_CALL_NEEDED,
  MeetingRefusal,
  NO_CALL_TO_TAKE,
  storeQuiet,
  withReceptionistFile,
} from './meetings-access.js';
import type { LiveMeetings } from './meetings-live.js';

// Until 0.1.1 a Google password could be stored for the browser joiner (D102). Cardea no longer stores or reads
// one (D257): a person signs the profile in. A value left from then is deleted when the joiner is removed.
const RETIRED_SECRETS: Readonly<Record<string, readonly string[]>> = { [MEET_BROWSER_ID]: ['GOOGLE_PASSWORD'] };

export interface MeetingsServicesDeps {
  registry: Registry;
  settings: JoinerSettings;
  kinds: JoinerKinds;
  /** Opens a home for its secrets; the caller's mechanism. */
  open(home: HomePath): HomeRuntime;
  /** Whether a receptionist is ready for a meeting (PANT-3284). */
  readiness?: ReadReadiness;
  /** The meetings of this process, when it is the running service. */
  live?: LiveMeetings;
  now?: () => number;
}

/** Leaving says a last line and writes the record first; a calendar may take a while. */
const SERVICE_ANSWER_MS = 75_000;

/** What the operator reads of one look at the calendar. */
function syncResult(slug: Slug, outcome: SyncOutcome): MeetingSyncResult {
  if (outcome.ok) {
    const { readAt, complete, counts, changed } = outcome;
    return { ok: true, readAt, complete, counts, changed };
  }
  const { reason } = outcome;
  if (reason === 'no_calendar') {
    return { ok: false, reason: `${slug} has no calendar yet; run cardea settings wizard ${slug} calendar.` };
  }
  if (reason === 'stopped') {
    return { ok: false, reason: `The running service does not watch the calendar of ${slug}; run cardea doctor.` };
  }
  return { ok: false, reason: `${syncFailureText(reason)} The meetings it already knows are kept (${reason}).` };
}

/** The calendars that cannot be read, one finding per receptionist, for `cardea doctor`. */
export async function calendarDoctorFindings(home: HomePath): Promise<DoctorFinding[]> {
  const registry = await openSystemStore(home);
  const stores = new ReceptionistStores(home, registry);
  const findings: DoctorFinding[] = [];
  try {
    for (const { slug } of await registry.listReceptionists()) {
      try {
        const finding = calendarSyncFinding(slug, await readSyncState(await stores.get(slug)));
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

/** A meeting that is ahead: its service can be asked to write a transcript of it by itself (PANT-4313). */
const SWITCH_STATES: readonly MeetingStoreState[] = ['held', 'scheduled'];
const SWITCH_MS = 30_000;

/**
 * Runs `use` on the check of one joiner, created for this and let go of afterwards; undefined when the
 * joiner has no check or does not take these settings, which the settings service refuses by itself.
 */
export async function withJoinerCheck<T>(
  runtime: HomeRuntime,
  { slug, adapter, settings }: { slug: string; adapter: AdapterDescriptor<string>; settings: unknown },
  use: (joiner: CheckedJoiner) => Promise<T>,
): Promise<T | undefined> {
  const parsed = adapter.settingsSchema.safeParse(settings);
  if (!parsed.success) return undefined;
  const instance = await adapter.create(await runtime.access.scopeFor(slug, adapter), parsed.data);
  try {
    const joiner = checkedJoiner(instance);
    return joiner === undefined ? undefined : await use(joiner);
  } finally {
    await (instance as { dispose?(): Promise<void> | void }).dispose?.();
  }
}

/** Whether a receptionist that joins meetings shows a picture there, for `cardea doctor` (PANT-2801). */
export async function pictureFinding(home: HomePath, slug: string): Promise<DoctorFinding> {
  let character: ReturnType<typeof readInstalledCharacter> = null;
  try {
    // The assistant that answers for it brings its own look (PANT-3338).
    const paired = await pairedPresence(home, slug);
    character = paired === undefined ? readInstalledCharacter(home, slug) : paired.character;
  } catch {
    // A character that cannot be read is replaced by the default picture too.
  }
  if (character === null) {
    return {
      level: 'warn',
      message: `${slug}: ${NO_PICTURE_NOTE}`,
      fix: `Run cardea character import ${slug} --default, or import a character of your own.`,
    };
  }
  return { level: 'ok', message: `${slug}: joins meetings as ${character.manifest.name} on camera.` };
}

/** The joiners that run beside Cardea and are not there, for `cardea doctor`. */
export async function joinerDoctorFindings(
  home: HomePath,
  deps: Pick<MeetingsServicesDeps, 'registry' | 'kinds' | 'open'>,
): Promise<DoctorFinding[]> {
  const runtime = deps.open(home);
  const findings: DoctorFinding[] = [];
  try {
    for (const { slug } of await runtime.access.receptionists()) {
      let joiners: readonly { id: string; settings: unknown }[] = [];
      try {
        const { document } = await withReceptionistFile(home, slug, readSettings);
        joiners = meetingsOf(document).joiners;
      } catch {
        // A receptionist that cannot open is reported by its own check.
      }
      if (joiners.some(({ id }) => deps.kinds(id) !== 'afterwards')) findings.push(await pictureFinding(home, slug));
      for (const { id, settings } of joiners) {
        const adapter = linkJoiner(deps.registry, deps.kinds, id);
        if (adapter === undefined) {
          const fix = `Run cardea meetings joiners remove ${slug} ${id}.`;
          findings.push({ level: 'warn', message: `${slug}: the meeting joiner ${id} is not in this version`, fix });
          continue;
        }
        const checked = await withJoinerCheck(runtime, { slug, adapter, settings }, async (joiner) => {
          if (joiner.accountStatus) {
            const state = await joiner.accountStatus(false);
            const message = `${slug} Google Meet sign-in: ${state.challenge ?? state.status}`;
            findings.push(
              state.status === 'signed_in'
                ? { level: 'ok', message }
                : {
                    level: 'warn',
                    message,
                    fix: `Check google_account, then sign ${slug}'s Google profile in by hand: docs/meetings.md, "Google Meet in Chrome".`,
                  },
            );
          }
          return joiner.check('reachable');
        });
        if (checked === undefined) continue;
        findings.push(
          checked.ok
            ? { level: 'ok', message: `${slug} ${id}: ${checked.says ?? 'it answers on this machine.'}` }
            : { level: 'warn', message: `${slug} ${id}: ${checked.reason}`, fix: checked.fix },
        );
      }
    }
  } finally {
    await runtime.close();
  }
  return findings;
}

const NOT_A_JOINER = 'that is not a way to join a meeting by its link in this build; run cardea adapters list';

/** How it is for whom the choice was asked, and where each part comes from (PANT-4301). */
async function stanceView(
  db: Store,
  role: StanceRole,
  owner: StanceOwner | undefined,
  now: number,
): Promise<MeetingStanceView> {
  if (owner === undefined) return effectiveStance(db, role);
  if ('meetingId' in owner) {
    const { meetingId: id } = owner;
    return {
      id,
      ...(await effectiveStance(db, role, { id, notes: await sentForNotes(db, id) })),
      ...(await runQuiet(db, id, now)),
    };
  }
  const own = await readStanceChoice(db, owner);
  const usual = await effectiveStance(db, role);
  return {
    ...usual,
    ...(own.stance === undefined ? {} : { stance: own.stance, stanceFrom: 'calendar' as const }),
    ...(own.answersToName === undefined ? {} : { answersToName: own.answersToName, answersFrom: 'calendar' as const }),
  };
}

/** The states in which a meeting's mode can be set: before it, and while it runs. */
const MODE_STATES: readonly MeetingStoreState[] = ['held', 'scheduled', 'joining', 'in_meeting'];

export function createMeetingsServices(deps: MeetingsServicesDeps): MeetingsServices {
  const { registry, kinds } = deps;
  const now = deps.now ?? Date.now;

  const reading = <T>(
    home: HomePath,
    slug: Slug,
    read: (meetings: MeetingStore, store: ReceptionistStore) => Promise<T>,
  ): Promise<T> => withReceptionistFile(home, slug, (store) => read(createMeetingStore(store, now), store));

  /** Runs one decision of the operator; a refusal leaves everything as it was. */
  const deciding = async (
    home: HomePath,
    slug: Slug,
    run: (meetings: MeetingStore, store: ReceptionistStore) => Promise<{ state: MeetingStoreState; changed: boolean }>,
    id: string,
  ): Promise<MeetingActionResult> => {
    try {
      return await withReceptionistFile(home, slug, async (store) => ({
        ok: true,
        id,
        ...(await run(createMeetingStore(store, now), store)),
      }));
    } catch (error) {
      if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
      throw error;
    }
  };

  const found = async (meetings: MeetingStore, slug: Slug, id: string) => {
    const meeting = await meetings.get(id);
    if (meeting === undefined) {
      throw new MeetingRefusal(`There is no such meeting for ${slug}; run cardea meetings list ${slug}.`);
    }
    return meeting;
  };

  /** Asks the running service of `home`, from another process. */
  const asked = async (
    home: HomePath,
    operation: string,
    body: Record<string, unknown>,
  ): Promise<{ ok: true; data: Readonly<Record<string, unknown>> } | { ok: false; reason: string }> => {
    const answer = await askService(home, operation, body, SERVICE_ANSWER_MS).catch(() => 'silent' as const);
    if (answer === 'silent') {
      return { ok: false, reason: 'The running Cardea service did not answer; run cardea meetings list to see.' };
    }
    if (answer === undefined) {
      return {
        ok: false,
        reason:
          'Cardea is not running, and only the running service reads calendars and joins and leaves meetings; run cardea start.',
      };
    }
    return answer;
  };
  const UNKNOWN_ANSWER = {
    ok: false,
    reason: 'The running Cardea service gave an answer this version does not know.',
  } as const;

  const forwarded = async (
    home: HomePath,
    operation: string,
    body: Record<string, unknown>,
  ): Promise<MeetingActionResult> => {
    const answer = await asked(home, operation, body);
    if (!answer.ok) return answer;
    const { id, state, changed } = answer.data;
    const known = MEETING_STORE_STATES.find((name) => name === state);
    if (typeof id !== 'string' || known === undefined) return UNKNOWN_ANSWER;
    return { ok: true, id, state: known, changed: changed === true };
  };

  const withRuntime = async <T>(home: HomePath, use: (runtime: HomeRuntime) => Promise<T>): Promise<T> => {
    const runtime = deps.open(home);
    try {
      return await use(runtime);
    } finally {
      await runtime.close();
    }
  };
  /** The check of a joiner about to be added; undefined when it has none. */
  const checked = (
    home: HomePath,
    wanted: { slug: Slug; adapter: AdapterDescriptor<string>; settings: unknown },
    ...how: Parameters<CheckedJoiner['check']>
  ) => withRuntime(home, (runtime) => withJoinerCheck(runtime, wanted, (joiner) => joiner.check(...how)));

  const liveOf = (home: HomePath): LiveMeetings | undefined => (deps.live?.home === home ? deps.live : undefined);

  return {
    ...(deps.readiness === undefined ? {} : { readiness: deps.readiness }),

    list: (home, slug, limit) => reading(home, slug, (meetings) => meetings.list(limit)),

    show: (home, slug, id) =>
      reading(home, slug, async (meetings, store) => {
        const meeting = await meetings.get(id);
        if (meeting === undefined) return undefined;
        const objection = await objectionTo(store, id);
        return {
          meeting,
          history: await meetings.history(id),
          target: await meetings.target(id),
          lastCall: await lastCallAllowed(store, id),
          tries: await triesOf(store, id),
          ...(objection === undefined ? {} : { objection }),
        };
      }),

    ways: (home, slug) =>
      reading(home, slug, async (_meetings, store) =>
        servicesWays(slug, (await readSettings(store)).document, kinds, deps.registry),
      ),

    transcript: {
      status: (home, slug, id) =>
        reading(home, slug, async (meetings, store) => {
          const meeting = await meetings.get(id);
          return meeting === undefined ? undefined : transcriptStatus(store, meeting, now());
        }),
      lookFor: (home, slug, id, by) =>
        reading(home, slug, async (meetings, store) => {
          const meeting = await meetings.get(id);
          if (meeting === undefined) return undefined;
          const asked = await askForTranscript(store, meeting, now());
          if (asked.ok) await auditMeeting(store, store.receptionistId, 'transcript_fetch', id, by);
          return asked.ok ? { ok: true, status: await transcriptStatus(store, meeting, now()) } : asked;
        }),
      canSwitch: (home, slug, id) =>
        reading(home, slug, async (meetings, store) => {
          const meeting = await meetings.get(id);
          if (meeting === undefined || !SWITCH_STATES.includes(meeting.state)) return false;
          const { document } = await readSettings(store);
          return transcriptChoices(document, kinds, meeting.platform).length > 0;
        }),
      async switchOn(home, slug, { id, on }, by) {
        const about = await reading(home, slug, async (meetings, store) => {
          const meeting = await meetings.get(id);
          return (
            meeting && { meeting, target: await meetings.target(id), document: (await readSettings(store)).document }
          );
        });
        if (about === undefined) return undefined;
        const { meeting, target, document } = about;
        const link = target?.link;
        if (!SWITCH_STATES.includes(meeting.state) || link === undefined)
          return { ok: false, reason: 'Only a meeting that is still ahead, and that has a link, can be set to it.' };
        const deadline = AbortSignal.timeout(SWITCH_MS);
        const runtime = deps.open(home);
        const { opened, close } = await openTranscripts(
          { registry, joinerKinds: kinds, runtime, slug },
          document,
          meeting.platform,
        );
        try {
          const one = opened.find(({ transcripts }) => transcripts.switchOn !== undefined);
          if (one === undefined)
            return { ok: false, reason: 'No service that can do this is set up for this receptionist and meeting.' };
          const answer = await one.transcripts.switchOn?.({ link, on, signal: deadline });
          if (answer !== 'done') {
            const why = SWITCH_SAYS[answer ?? 'unreachable'];
            return { ok: false, reason: on || answer === 'still_on' ? why : `${SWITCH_SAYS.still_on} ${why}` };
          }
        } finally {
          await close();
        }
        await reading(home, slug, (_meetings, store) =>
          auditMeeting(store, store.receptionistId, on ? 'transcript_auto_on' : 'transcript_auto_off', id, by),
        );
        return { ok: true, says: SWITCHED[on ? 'on' : 'off'] };
      },
    },

    waysIn: (home, slug, listed) =>
      reading(home, slug, async (meetings, store) => {
        const { document } = await readSettings(store);
        const ways = new Map<string, WayIn>();
        for (const meeting of listed) {
          if (!hasWayIn(meeting, now())) continue;
          const { id } = meeting;
          const how = await effectiveStance(store, meetingsOf(document), { id, notes: await sentForNotes(store, id) });
          const facts = {
            document,
            kinds,
            meeting,
            onlyNotes: how.stance === 'notes' && how.stanceFrom !== 'operator',
          };
          const way = wayInOf({ ...facts, target: await meetings.target(id), tries: await triesNow(store, id) });
          // Left out for want of a way that is there now: the next look at the calendar decides it anew.
          if (meeting.state !== 'skipped' || way.way === null) ways.set(id, way);
        }
        return ways;
      }),

    canTakeLastCall: (home, slug, listed) =>
      reading(home, slug, async (_meetings, store) => {
        const { document } = await readSettings(store);
        const waysOf = (platform: MeetingPlatform) => usableWays(document, kinds, platform);
        const can = new Set<string>();
        if (document.adapters.channel?.id !== PLIVO || !usableWays(document, kinds).dialIn) return can;
        for (const { id, state, wayIn, platform } of listed) {
          const ways = waysOf(platform);
          if (!ways.dialIn) continue;
          // Google Meet is called only where no browser joins it.
          const called = wayIn === 'dial_in' || (wayIn === 'both' && !(platform === 'google_meet' && ways.link));
          if (state === 'scheduled' && called && !(await lastCallAllowed(store, id))) can.add(id);
        }
        return can;
      }),

    // The audit names who had it joined; a panel's caller id is the id of its pass.
    fromPanel: (home, slug) =>
      reading(home, slug, async (_meetings, store) => {
        const rows = await store.all<{ subject_id: string }>(
          "select subject_id from audit_log where kind = 'meeting_action' and reason = 'join' and token_id glob 'panel_*'",
        );
        return new Set(rows.map(({ subject_id }) => subject_id));
      }),

    approve: (home, slug, id, by, lastCall = false) =>
      deciding(
        home,
        slug,
        async (meetings, store) => {
          const meeting = await found(meetings, slug, id);
          if (meeting.state === 'scheduled' && !lastCall) return { state: meeting.state, changed: false };
          if (meeting.state !== 'held' && meeting.state !== 'scheduled') {
            throw new MeetingRefusal(`Only a held meeting can be approved; this one is ${meeting.state}.`);
          }
          // It waits because it takes the last call: a yes that did not say so is no yes to that.
          if (meeting.reason === 'no_line_free' && meeting.state === 'held' && !lastCall)
            throw new MeetingRefusal(LAST_CALL_NEEDED);
          const { document } = await readSettings(store);
          const way = { platform: meeting.platform, ...(await meetings.target(id)) };
          if (
            lastCall &&
            !(
              document.adapters.channel?.id === PLIVO &&
              way.dialIn &&
              usableWays(document, kinds, meeting.platform).dialIn
            )
          )
            throw new MeetingRefusal(NO_CALL_TO_TAKE);
          if (meeting.state === 'scheduled') {
            if (await lastCallAllowed(store, id)) return { state: meeting.state, changed: false };
            await store.transaction(async (tx) => {
              await allowLastCall(tx, id, now());
              await auditMeeting(tx, store.receptionistId, 'last_call', id, by);
            });
            return { state: meeting.state, changed: true };
          }
          const approved = await meetings.move(id, 'scheduled', { reason: 'operator' }, async (tx) => {
            // Read in the same transaction, so two approvals cannot both take the last place of a day.
            const day = await createMeetingStore(tx, now).day(meeting);
            const times = { startsAt: Date.parse(meeting.startsAt), endsAt: Date.parse(meeting.endsAt) };
            assertJoinable({ ...times, way }, document, usableWays(document, kinds, meeting.platform), day, now());
            if (lastCall) await allowLastCall(tx, id, now());
            await auditMeeting(tx, store.receptionistId, 'approve', id, by);
          });
          return { state: approved.state, changed: true };
        },
        id,
      ),

    decline: (home, slug, id, by) =>
      deciding(
        home,
        slug,
        async (meetings, store) => {
          const meeting = await found(meetings, slug, id);
          if (meeting.state === 'declined') return { state: meeting.state, changed: false };
          if (meeting.state !== 'held' && meeting.state !== 'scheduled') {
            throw new MeetingRefusal(
              `Only a held or scheduled meeting can be declined; this one is ${meeting.state}. ` +
                `To leave a meeting in progress, run cardea meetings leave ${slug}.`,
            );
          }
          const declined = await meetings.move(id, 'declined', { reason: 'operator' }, (tx) =>
            auditMeeting(tx, store.receptionistId, 'decline', id, by),
          );
          return { state: declined.state, changed: true };
        },
        id,
      ),

    async join(home, slug, wanted, by) {
      const live = liveOf(home);
      if (live !== undefined) return live.join(slug, wanted, by);
      // The service asks for the confirmation the operator gave here, in the same words.
      const confirm = handJoinConfirmation(slug, wanted.way, wanted.lastCall);
      return forwarded(home, 'meetings.join', {
        slug,
        way_in: wanted.text,
        ...(wanted.intake === undefined ? {} : { intake: wanted.intake }),
        ...(wanted.notes === true ? { notes: true } : {}),
        ...(wanted.lastCall === true ? { last_call: true } : {}),
        ...(wanted.operatorThere === undefined ? {} : { operator_there: wanted.operatorThere }),
        confirm,
      });
    },

    async tool(home, slug, input, by) {
      const live = liveOf(home);
      if (live) return live.tool?.(slug, input, by) ?? 'unavailable';
      const answer = await asked(home, 'meetings.tool', { slug, ...input, confirm: confirmation(slug, input) });
      if (answer.ok)
        for (const result of ['removed', 'warned', 'ended', 'cleared'] as const)
          if (answer.data.result === result) return result;
      return 'unavailable';
    },
    async admit(home, slug, decision, by) {
      const live = liveOf(home);
      if (live) return live.admit(slug, decision, by);
      return forwarded(home, 'meetings.admit', { slug, ...decision, confirm: guestConfirmation(slug, decision) });
    },
    async here(home, slug, { id, name }, by) {
      const live = liveOf(home);
      if (live) return live.here?.(slug, { id, name }, by) ?? UNKNOWN_ANSWER;
      return forwarded(home, 'meetings.here', { slug, id, ...(name === undefined ? {} : { name }) });
    },
    async leave(home, slug, meeting, by) {
      const live = liveOf(home);
      if (live !== undefined) return live.leave(slug, meeting, by);
      return forwarded(home, 'meetings.leave', { slug, id: meeting.id, handed_over: meeting.handedOver });
    },

    async mode(home, slug, { id, mode }, by) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const meeting = await found(createMeetingStore(store, now), slug, id);
          if (!MODE_STATES.includes(meeting.state)) {
            throw new MeetingRefusal(`Only a coming or running meeting has a mode; this one is ${meeting.state}.`);
          }
          return store.transaction(async (tx) => {
            const networking = createMeetingNetworkingStore(tx, now);
            const was: MeetingMode = await networking.mode(id);
            if (was === mode) return { ok: true as const, id, mode, changed: false };
            await networking.setMode(id, mode);
            await auditMeeting(tx, store.receptionistId, `mode_${mode}`, id, by);
            return { ok: true as const, id, mode, changed: true };
          });
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async companion(home, slug, { id, companion, series = false }, by) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const meeting = await found(createMeetingStore(store, now), slug, id);
          if (!MODE_STATES.includes(meeting.state)) {
            throw new MeetingRefusal(
              `Only a coming or running meeting can have the internal assistant; this one is ${meeting.state}.`,
            );
          }
          // Where a room line may go is one meeting's choice (s18-speak-up); a series is switched on or off only.
          if (series && isCompanionRoom(companion)) {
            throw new MeetingRefusal('Where a room line may go is set for one meeting, not for a series.');
          }
          const settings = meetingsOf((await readSettings(store)).document).companion;
          return store.transaction(async (tx) => {
            const companions = createMeetingCompanionStore(tx, now);
            const before = await companionOf(companions, meeting, settings);
            const own = await companions.get(id);
            const onSeries = await companions.series(meeting.eventUid);
            const unchanged = series
              ? own === undefined && onSeries === (companion === 'on')
              : isCompanionRoom(companion)
                ? own === 'on' && (await companions.room(id)) === companion
                : own === companion;
            if (unchanged) return { ok: true as const, id, ...before, changed: false };
            if (series) {
              await companions.setSeries(meeting.eventUid, companion === 'on');
              await companions.set(id, undefined);
            } else if (isCompanionRoom(companion)) await companions.setRoom(id, companion);
            else await companions.set(id, companion);
            await auditMeeting(
              tx,
              store.receptionistId,
              series ? `companion_series_${companion === 'on' ? 'on' : 'off'}` : `companion_${companion}`,
              id,
              by,
            );
            return { ok: true as const, id, ...(await companionOf(companions, meeting, settings)), changed: true };
          });
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async companionStatus(home, slug, { id }) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const meeting = await found(createMeetingStore(store, now), slug, id);
          const settings = meetingsOf((await readSettings(store)).document).companion;
          const effective = await companionOf(createMeetingCompanionStore(store, now), meeting, settings);
          return { ok: true as const, id, ...effective };
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async cover(home, slug, { id, mode, after_minutes }, by) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const meeting = await found(createMeetingStore(store, now), slug, id);
          if (!MODE_STATES.includes(meeting.state)) {
            throw new MeetingRefusal(
              `Only a coming or running meeting has a cover setting; this one is ${meeting.state}.`,
            );
          }
          const role = meetingsOf((await readSettings(store)).document).cover;
          return store.transaction(async (tx) => {
            const covers = createMeetingCoverStore(tx, now);
            const was = await covers.get(id);
            const next: MeetingCoverOverride = { ...was };
            if (mode === 'unset') delete next.mode;
            else if (mode !== undefined) next.mode = mode;
            if (after_minutes === 'unset') delete next.after_minutes;
            else if (after_minutes !== undefined) next.after_minutes = after_minutes;
            const refused = coverRefusal(role, next);
            if (refused !== undefined) throw new MeetingRefusal(refused);
            const cover = { id, ...effectiveCover(role, next) };
            if (next.mode === was.mode && next.after_minutes === was.after_minutes) {
              return { ok: true as const, cover, changed: false };
            }
            await covers.set(id, next);
            await auditMeeting(
              tx,
              store.receptionistId,
              mode === undefined ? 'cover_minutes' : `cover_${mode}`,
              id,
              by,
            );
            return { ok: true as const, cover, changed: true };
          });
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async stance(home, slug, { owner, stance, answersToName, quiet }, by) {
      try {
        const result = await withReceptionistFile(home, slug, async (store) => {
          if ('meetingId' in owner) {
            const meeting = await found(createMeetingStore(store, now), slug, owner.meetingId);
            if (quiet !== undefined && !['joining', 'in_meeting'].includes(meeting.state)) {
              throw new MeetingRefusal(`Only in a running meeting can it be quiet; this one is ${meeting.state}.`);
            }
            if (!MODE_STATES.includes(meeting.state)) {
              throw new MeetingRefusal(
                `Only for a coming or running meeting can you choose how it is there; this one is ${meeting.state}.`,
              );
            }
            if (stance === 'screen' && ['joining', 'in_meeting'].includes(meeting.state)) {
              throw new MeetingRefusal('Screening can only be chosen before the meeting; this one is running.');
            }
          }
          const role = meetingsOf((await readSettings(store)).document);
          return store.transaction(async (tx) => {
            const was = await readStanceChoice(tx, owner);
            const next: StanceChoice = { ...was };
            if (stance === 'unset') delete next.stance;
            else if (stance !== undefined) next.stance = stance;
            if (answersToName === 'unset') delete next.answersToName;
            else if (answersToName !== undefined) next.answersToName = answersToName === 'on';
            const chose = next.stance !== was.stance || next.answersToName !== was.answersToName;
            // Told to be quiet, it speaks again only by the operator's word (PANT-4524): that it may, or that it
            // takes part or runs this meeting.
            const at = now();
            const lifts = quiet === 'off' || (quiet === undefined && (stance === 'meeting' || stance === 'host'));
            const hushed =
              quiet === 'rest'
                ? { kind: quiet, by: 'page' as const }
                : quiet === 'now'
                  ? { kind: quiet, until: at + QUIET_NOW_MS, by: 'page' as const }
                  : undefined;
            const quieted =
              'meetingId' in owner &&
              (lifts || hushed !== undefined) &&
              (await storeQuiet(
                tx,
                { receptionistId: store.receptionistId, meetingId: owner.meetingId },
                hushed,
                by,
                at,
              ));
            const changed = chose || quieted;
            if (chose) {
              await writeStanceChoice(tx, owner, next, now());
              // The running service reads it again within seconds. An audit row never names a calendar, whose id is
              // often an address: a choice for one is a row about the receptionist itself.
              const subject = 'meetingId' in owner ? owner.meetingId : store.receptionistId;
              const audit = (action: Parameters<typeof auditMeeting>[2]) =>
                auditMeeting(tx, store.receptionistId, action, subject, by);
              if (stance !== undefined) await audit(`stance_${stance}`);
              if (answersToName !== undefined) await audit(`answers_name_${answersToName}`);
            }
            return { ok: true as const, view: await stanceView(tx, role, owner, now()), changed };
          });
        });
        // At once where the meeting runs in this process; another process reads it within seconds.
        if ('meetingId' in owner) liveOf(home)?.follow?.(slug, owner.meetingId);
        return result;
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async stanceStatus(home, slug, owner) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          if (owner !== undefined && 'meetingId' in owner) {
            await found(createMeetingStore(store, now), slug, owner.meetingId);
          }
          const role = meetingsOf((await readSettings(store)).document);
          return { ok: true as const, view: await stanceView(store, role, owner, now()) };
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async coverStatus(home, slug, { id }) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const role = meetingsOf((await readSettings(store)).document).cover;
          if (id === undefined) return { ok: true as const, cover: effectiveCover(role, {}) };
          await found(createMeetingStore(store, now), slug, id);
          const override = await createMeetingCoverStore(store, now).get(id);
          return { ok: true as const, cover: { id, ...effectiveCover(role, override) } };
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
    },

    async intro(home, slug, meeting, by) {
      const live = liveOf(home);
      if (live !== undefined) return live.intro(slug, meeting, by);
      const answer = await asked(home, `meetings.intro.${meeting.answer}`, { slug, id: meeting.id });
      if (!answer.ok) return answer;
      const { id, posted } = answer.data;
      if (typeof id !== 'string' || typeof posted !== 'boolean') return UNKNOWN_ANSWER;
      return { ok: true, id, posted };
    },

    async companionReply(home, slug, meeting, by) {
      const { id, ...reply } = meeting;
      const live = liveOf(home);
      if (live !== undefined) return live.companionReply(slug, { id, text: replyText(reply) }, by);
      const answer =
        reply.reply === 'ask_about'
          ? await asked(home, 'meetings.companion.reply.ask', { slug, id, topic: reply.topic })
          : reply.reply === 'say'
            ? await asked(home, 'meetings.companion.reply.say', { slug, id, line: reply.line })
            : await asked(home, 'meetings.companion.reply', { slug, id, reply: reply.reply });
      if (!answer.ok) return answer;
      const read = CompanionReplyAnswerSchema.safeParse(answer.data);
      if (!read.success) return UNKNOWN_ANSWER;
      const { notes_per_call: notesPerCall, gap_seconds: gapSeconds, ...rest } = read.data;
      return {
        ok: true,
        ...rest,
        ...(notesPerCall === undefined ? {} : { notesPerCall }),
        ...(gapSeconds === undefined ? {} : { gapSeconds }),
      };
    },

    async companionRoomLineApprove(home, slug, line, by) {
      const live = liveOf(home);
      if (live !== undefined) return live.companionRoomLineApprove(slug, line, by);
      const answer = await asked(home, 'meetings.companion.room_line.approve', {
        slug,
        id: line.id,
        line_id: line.lineId,
      });
      if (!answer.ok) return answer;
      const read = CompanionRoomLineAnswerSchema.safeParse(answer.data);
      if (!read.success) return UNKNOWN_ANSWER;
      return { ok: true, id: read.data.id, lineId: read.data.line_id };
    },

    async coverReply(home, slug, meeting, by) {
      const live = liveOf(home);
      if (live !== undefined) return live.coverReply(slug, meeting, by);
      const answer = await asked(home, 'meetings.cover.reply', { slug, id: meeting.id, answer: meeting.answer });
      if (!answer.ok) return answer;
      const read = CoverReplyAnswerSchema.safeParse(answer.data);
      if (!read.success) return UNKNOWN_ANSWER;
      const { id, phase, starts_at: startsAt, waits_left: waitsLeft } = read.data;
      return { ok: true, id, phase, startsAtMs: Date.parse(startsAt), waitsLeft };
    },

    async coverSay(home, slug, { id, say }, by) {
      const live = liveOf(home);
      if (live === undefined) {
        // The running service holds the meeting's ask: it stores the word and tells the ask at once.
        const answer = await askService(home, 'meetings.cover.say', { slug, id, say }, SERVICE_ANSWER_MS).catch(
          () => 'silent' as const,
        );
        if (answer === 'silent') {
          return { ok: false, reason: 'The running Cardea service did not answer; run cardea meetings list to see.' };
        }
        if (answer !== undefined) {
          if (!answer.ok) return answer;
          const read = CoverSayAnswerSchema.safeParse(answer.data);
          if (!read.success) return UNKNOWN_ANSWER;
          return { ok: true, ...read.data };
        }
        // No service runs: the word waits in the receptionist's file for the meeting it names.
      }
      try {
        await withReceptionistFile(home, slug, async (store) => {
          const meeting = await found(createMeetingStore(store, now), slug, id);
          if (!MODE_STATES.includes(meeting.state)) {
            throw new MeetingRefusal(
              `Only a coming or running meeting can be told late or wait; this one is ${meeting.state}.`,
            );
          }
          await store.transaction(async (tx) => {
            await createMeetingCoverSayStore(tx, now).set(id, say);
            await auditMeeting(tx, store.receptionistId, `cover_say_${say}`, id, by);
          });
        });
      } catch (error) {
        if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
        throw error;
      }
      return { ok: true, id, say, running: live?.coverSay(slug, id, say) ?? false };
    },

    async sync(home, slug) {
      const live = liveOf(home);
      if (live !== undefined) return syncResult(slug, await live.sync(slug));
      const answer = await asked(home, 'meetings.sync', { slug });
      if (!answer.ok) return answer;
      const read = SyncAnswerSchema.safeParse(answer.data);
      if (!read.success) return UNKNOWN_ANSWER;
      const { read_at: readAt, complete, meetings, changed } = read.data;
      return { ok: true, readAt, complete, counts: meetings, changed };
    },

    async account(home, slug, fresh) {
      const { document } = await withReceptionistFile(home, slug, readSettings);
      const entry = meetingsOf(document).joiners.find((item) => item.id === MEET_BROWSER_ID);
      const adapter = linkJoiner(registry, kinds, MEET_BROWSER_ID);
      if (entry && adapter) {
        const result = await withRuntime(home, (runtime) =>
          withJoinerCheck(runtime, { slug, adapter, settings: entry.settings }, async (joiner) =>
            joiner.accountStatus?.(fresh),
          ),
        );
        if (result) return result;
      }
      return { status: 'unknown', checked_at: new Date().toISOString() };
    },
    secretFields: (adapter) => terminalSecretFields(linkJoiner(registry, kinds, adapter)),

    async joinerSetup(home, { slug, adapter, settings }) {
      const descriptor = linkJoiner(registry, kinds, adapter);
      if (descriptor === undefined) return undefined;
      // One that is there already is refused by the change itself; nothing is started for it.
      const { document } = await withReceptionistFile(home, slug, readSettings);
      if (meetingsOf(document).joiners.some(({ id }) => id === adapter)) return undefined;
      const wanted = { slug, adapter: descriptor, settings };
      const setup = await withRuntime(home, (runtime) =>
        withJoinerCheck(runtime, wanted, async (joiner) => {
          const { acknowledge } = joiner;
          return { text: joiner.setup(), ...(acknowledge === undefined ? {} : { acknowledge }) };
        }),
      );
      if (setup === undefined) return undefined;
      return { ...setup, test: async () => (await checked(home, wanted, 'prepared')) ?? { ok: true } };
    },

    async addJoiner(home, { slug, adapter, settings, secrets }, by: ChangeBy): Promise<SettingsChangeResult> {
      const descriptor = linkJoiner(registry, kinds, adapter);
      if (descriptor === undefined) return { ok: false, reason: NOT_A_JOINER };
      if (!(by.via === 'cli' && by.confirmedVia === 'prompt')) {
        return {
          ok: false,
          reason: 'adding a meeting joiner needs a person to confirm it in an interactive terminal; nothing changed.',
        };
      }
      const missing = missingSecrets(descriptor, secrets);
      if (missing !== undefined) return { ok: false, reason: missing };
      const change = () => deps.settings.setJoiner(home, { slug, adapter, change: { kind: 'add', settings } }, by);
      // One that is there already keeps the secrets it runs with: the change is refused as it is.
      const { document } = await withReceptionistFile(home, slug, readSettings);
      if (meetingsOf(document).joiners.some(({ id }) => id === adapter)) return change();
      const test = await checked(home, { slug, adapter: descriptor, settings }, 'usable', secrets);
      if (test?.ok === false) return { ok: false, reason: `${test.reason} Nothing changed. ${test.fix}` };
      return storedWith(deps.open, home, { slug, adapter: descriptor, typed: secrets }, change);
    },

    async removeJoiner(home, { slug, adapter }, by): Promise<SettingsChangeResult> {
      const result = await deps.settings.setJoiner(home, { slug, adapter, change: { kind: 'remove' } }, by);
      const descriptor = registry.get(adapter);
      if (result.ok && descriptor !== undefined) {
        // A value an earlier version stored and this one no longer reads goes with the joiner (D257).
        const names = [
          ...(descriptor.secrets ?? []).map(({ name }) => name),
          ...(RETIRED_SECRETS[descriptor.id] ?? []),
        ];
        await deleteSecrets(deps.open, home, slug, descriptor, names);
      }
      if (result.ok && adapter === MEET_BROWSER_ID) removeMeetingBotEnvFile(home, slug);
      return result;
    },
  };
}
