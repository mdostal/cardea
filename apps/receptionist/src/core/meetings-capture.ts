// The functions behind `meetings.capture.start`, `.stop` and `.status` (PANT-2762, D97): local capture,
// the operator hearing a meeting from their own machine with no bot in the room.
//
// - The audio is opened only in the running service, which holds the sessions; a CLI or stdio MCP
//   process asks it (askService). Status reads the receptionist's file in any process.
// - Room audio needs the operator's confirmation (the operation's) and a notice the operator says they
//   gave, in the chat from their own account or aloud. A prepared notice is not enough: without one the
//   start is refused, with the line to give. The notice is written to the file before any track opens.
// - An objection, or the receptionist having been removed or kept out of the meeting, stops room audio on
//   that meeting for good: local capture never listens around it. So does the notetaker having been
//   removed or kept out (PANT-2763, meetings-fallback.ts). The operator's own voice notes (the
//   microphone only) and the chat stay open to them.
// - The sound is kept only with `meetings.record_audio` on, and then the line to give says so (PANT-4250): the room
//   and the microphone in one file, named after the capture. Somebody heard asking to stop recording is an objection.
//   An objection or a removal deletes the sound. Segments go with the meeting, after a
//   `meetings.keep_days` the operator set.
//
// - A capture that ends becomes the meeting's call (PANT-3660): its transcript is kept as the call's turns, and the
//   notes job writes the same summary, decisions and action items as for a meeting the receptionist sat in. A capture
//   stopped by an objection keeps what was said before it, as a recording stopped by "stop recording" does.
//
// Transcribed text and names are outside text (D42): stored and shown, never followed, never logged.

import type { StoredTurn } from '../calls/records.js';
import { recordCall } from '../calls/sqlite-store.js';
import type { StreamingStt } from '../contracts/meeting.js';
import { askService } from '../home/ask-service.js';
import type { HomePath } from '../home/resolve.js';
import { newOpaqueId } from '../log/audit.js';
import { type CaptureSession, openCaptureSession } from '../meetings/capture/session.js';
import { noDiarizer } from '../meetings/capture/speakers.js';
import { createMeetingCaptureStore, type StoredCapture, type StoredSegment } from '../meetings/capture/store.js';
import {
  type CaptureNotice,
  type CaptureSource,
  type CaptureSourceId,
  type CaptureStopReason,
  type CaptureTrack,
  type CaptureTrackSet,
  captureConfirmation,
  captureNoticeLine,
  type Diarizer,
  type OperatorStopReason,
} from '../meetings/capture/types.js';
import { createMeetingChatStore } from '../meetings/chat/store.js';
import type { InsideStep } from '../meetings/companion/notice.js';
import { meetingContact } from '../meetings/contact.js';
import { createMeetingFallbackStore, type MeetingFallbackStore } from '../meetings/fallback/store.js';
import { dropMeetingSound, stoppedMessage } from '../meetings/sound.js';
import { createMeetingStore, type StoredMeeting } from '../meetings/store.js';
import { holdWays, objectionTo } from '../meetings/way-claims.js';
import type { ChangeBy } from '../operations/types.js';
import type { LocalRecordings } from '../recording/local-recordings.js';
import { openSoundTrack, type SoundTrack } from '../recording/sound-file.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import { meetingsOf } from '../settings/schema.js';
import { readSettings } from '../settings/service.js';
import { ensureContactSalt } from '../store/contact-salt.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import type { Slug } from '../store/slug.js';
import type { Store } from '../store/sqlite.js';
import { auditMeeting, MeetingRefusal, withReceptionistFile } from './meetings-access.js';
import { localRecordingsOf } from './recordings.js';

/** How long a CLI process waits for the running service to answer. */
const SERVICE_ANSWER_MS = 15_000;
/** The most names a meeting's chat gives as its participants. */
const PARTICIPANTS_READ = 500;

/** Why the receptionist is out of a meeting in a way that counts as an objection (D97). */
export const REMOVAL_REASONS: readonly string[] = Object.freeze([
  'asked_to_leave',
  'not_admitted',
  'waited_out',
  'removed',
]);

export interface CaptureStartRequest {
  id: string;
  tracks: CaptureTrackSet;
  /** How the operator told the meeting; required for room audio. */
  notice?: CaptureNotice;
  source: CaptureSourceId | 'auto';
  /** False when everyone was told that the sound is not kept; then it is not, whatever the setting says. */
  sound?: boolean;
}

export interface CaptureStarted {
  id: string;
  capture: string;
  tracks: CaptureTrackSet;
  source: string;
  notice: CaptureNotice | null;
  noticeAt: string | null;
  transcribing: boolean;
  audioKept: boolean;
}

export interface CaptureStopped {
  id: string;
  capture: string | null;
  stopped: boolean;
  reason: OperatorStopReason;
}

export interface CaptureStatus {
  id: string;
  capturing: boolean;
  latest: StoredCapture | null;
  /** Room audio is off on this meeting for good, and why. */
  objected: 'objection' | 'removed' | null;
  /** Only from the running service, for a capture it holds. */
  live: { open: CaptureTrack[]; samples: Record<CaptureTrack, number>; transcribing: boolean } | null;
  segments: number;
  recent: StoredSegment[];
  /** Whether a start would keep the sound: the line to give says which. */
  keepsSound: boolean;
}

type Result<T> = ({ ok: true } & T) | { ok: false; reason: string };

export interface MeetingCaptureServices {
  /** Makes a meeting that starts now, with no calendar and no way in, for a capture to be started on (PANT-3740). */
  begin(home: HomePath, slug: Slug, title: string, by: ChangeBy): Promise<{ id: string; startsAt: string }>;
  start(home: HomePath, slug: Slug, request: CaptureStartRequest, by: ChangeBy): Promise<Result<CaptureStarted>>;
  stop(
    home: HomePath,
    slug: Slug,
    request: { id: string; reason: OperatorStopReason },
    by: ChangeBy,
  ): Promise<Result<CaptureStopped>>;
  status(home: HomePath, slug: Slug, request: { id: string; limit: number }): Promise<Result<CaptureStatus>>;
  /**
   * At the start of the service (PANT-4247): what an earlier one was capturing when it was killed becomes that
   * meeting's call, so its notes are written. Nothing is captured again. A failure is reported and stops no other.
   */
  recover(home: HomePath, slugs: readonly Slug[], warn: (slug: Slug, error: unknown) => void): Promise<void>;
  /** Stops every capture this process holds (the running service, as it stops). */
  closeAll(): void;
}

/** What only the running service has: the audio, the speech adapter and the diarizer. */
export interface CaptureLive {
  /** The source to open; undefined when this machine has none of the kind asked for. */
  source(wanted: CaptureSourceId | 'auto'): CaptureSource | undefined;
  /** The receptionist's streaming speech adapter, when it has one. */
  speech(slug: Slug): Promise<StreamingStt | undefined>;
  diarizer?: Diarizer;
  /** Tells the operator that somebody asked for nothing more to be recorded. */
  notify?(slug: Slug, text: string): Promise<unknown>;
  /**
   * The inside step this capture feeds, with `meetings.companion.capture_feed` on (s18-notice); `own` when it was
   * started for the capture, which then stops it. The capture's own confirmation and notice stay as they are (D97).
   */
  inside?(
    slug: Slug,
    meetingId: string,
  ): Promise<{ step: Pick<InsideStep, 'hear' | 'stop'>; own: boolean } | undefined>;
  /**
   * A capture with its notice started or ended, and why (s24-listening-gate): the call screen's steps may run on it
   * while it runs, and an objection or a removal stops them for the rest of the meeting.
   */
  listening?(slug: Slug, meetingId: string, running: boolean, reason?: CaptureStopReason): void;
}

/** How long a meeting started here is taken to last; what it was is the capture's own start and stop. */
const STARTED_HERE_MS = 60 * 60_000;

/** The confirmation of a start: what is opened, in which meeting, and that the operator told everyone. */
export const noticeFirst = (sound: boolean) =>
  `Tell everyone in the meeting first, then start again with --notice chat (you posted it in the meeting chat from your own account) or --notice aloud (you said it). The line: "${captureNoticeLine(sound)}"`;

const OBJECTED_TEXT = {
  objection: 'Someone in this meeting objected, so its room audio is not captured again.',
  removed:
    'The receptionist or the notetaker was removed from this meeting, or kept out of it, so its room audio is not captured.',
} as const;
const NOT_AROUND =
  ' Local capture never listens around that. You can still keep your own voice notes (--tracks mic) or import the meeting chat.';

const noSuchMeeting = (slug: Slug) =>
  new MeetingRefusal(`There is no such meeting for ${slug}; run cardea meetings list ${slug}.`);

const keyOf = (slug: Slug, id: string) => `${slug}\u0000${id}`;

/** The channel a captured meeting's call is recorded on: this computer, with no bot in the room. */
export const CAPTURE_CHANNEL = 'channel.capture';

/** The speaker of what the microphone heard: the operator's side of the room, kept as outside text. */
export const OPERATOR_MICROPHONE = 'Operator microphone';

/**
 * The turns of a capture, every one a party turn (D42): what a microphone hears is transcribed outside speech,
 * whoever is near the laptop and the remote people out of its speakers, so it never reaches a model as trusted
 * text. The microphone is labelled as the operator's side; a remote speaker is named only when the capture named them.
 */
export function capturedTurns(segments: readonly StoredSegment[], startedAt: string): StoredTurn[] {
  const start = Date.parse(startedAt);
  return segments
    .filter((segment) => segment.text.trim() !== '')
    .map((segment, idx) => {
      const at = Date.parse(segment.at) - start;
      const speaker =
        segment.speaker === 'operator'
          ? OPERATOR_MICROPHONE
          : segment.speaker === 'named'
            ? segment.name?.trim()
            : undefined;
      return {
        idx,
        role: 'party' as const,
        text: segment.text,
        ...(speaker ? { speaker } : {}),
        ...(Number.isFinite(at) && at >= 0 ? { atMs: at } : {}),
      };
    });
}

/**
 * Records a capture that ended as the meeting's call, once (PANT-3660). A capture nothing was heard in records
 * nothing. The contact is the meeting's own, from its event uid: one meeting, one contact (D58).
 */
async function recordCaptured(
  store: ReceptionistStore,
  captureId: string,
  now: () => number,
  recordings: LocalRecordings,
  /** Set for one an earlier service was cut off from: the last moment it heard anything. */
  cutOff?: string,
  /** How it ended, when that is not in its row yet; `soundEndedAtMs`: the sound stopped while the capture went on. */
  end?: { stoppedAt: string; reason: string; soundEndedAtMs: number | undefined },
): Promise<void> {
  const captures = createMeetingCaptureStore(store, now);
  const capture = await store.get<{
    meeting_id: string;
    started_at: string;
    stopped_at: string | null;
    stop_reason: string | null;
    audio_kept: number;
  }>('select meeting_id, started_at, stopped_at, stop_reason, audio_kept from meeting_captures where id = ?', [
    captureId,
  ]);
  if (capture === undefined) return;
  const meeting = await createMeetingStore(store, now).get(capture.meeting_id);
  if (meeting === undefined) return;
  const turns = capturedTurns(await captures.captureSegments(captureId), capture.started_at);
  const reason = end?.reason ?? capture.stop_reason;
  const objected = reason === 'objection' || reason === 'removed';
  const soundEndedAtMs = end?.soundEndedAtMs;
  const sound = Number(capture.audio_kept) === 1 && !objected && recordings.has(captureId);
  // With no speech service nothing is written down, and the sound is still the meeting's.
  if (turns.length === 0 && !sound) return;
  // Killed between storing the call and ending the capture: it is stored already.
  if (
    cutOff !== undefined &&
    (await store.get('select 1 from calls where meeting_id = ? and channel_id = ? and started_at = ?', [
      meeting.id,
      CAPTURE_CHANNEL,
      capture.started_at,
    ])) !== undefined
  )
    return;
  const endedAt = cutOff ?? end?.stoppedAt ?? capture.stopped_at ?? new Date(now()).toISOString();
  const salt = await ensureContactSalt(store);
  await recordCall(store, {
    callId: newOpaqueId(),
    contactId: meetingContact(salt, { eventUid: meeting.eventUid }).contactId,
    outcome: { kind: 'ended', why: 'completed' },
    endedAt,
    facts: {
      startedAt: capture.started_at,
      channelId: CAPTURE_CHANNEL,
      runtimeId: 'capture',
      modelId: 'none',
      rulesHash: 'none',
      counters: {},
      // An objection stopped it: what was said before is kept, as after "stop recording".
      recordingState: objected ? 'stopped' : 'on',
      ...(objected ? { transcriptStoppedAtTurn: turns.length } : {}),
      ...(sound
        ? {
            recordingMode: 'audio' as const,
            // The capture's own id, and its start: a place in the sound is a time since then.
            audioRecordingId: captureId,
            audioLeadMs: 0,
            ...(soundEndedAtMs === undefined
              ? {}
              : { audioEndMs: Math.max(0, soundEndedAtMs - Date.parse(capture.started_at)) }),
          }
        : { recordingMode: 'transcript_only' as const }),
      meeting: {
        id: meeting.id,
        leaveReason: objected ? 'asked_to_leave' : cutOff !== undefined ? 'lost' : 'outcome',
        ...(cutOff !== undefined ? { gap: 'restart' as const } : {}),
      },
      turns,
    },
  });
}

const refusal = (error: unknown): { ok: false; reason: string } => {
  if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
  throw error;
};

/** Whether room audio is off on this meeting for good, and why. */
async function objectionOf(
  db: Store,
  meeting: StoredMeeting,
  captures: ReturnType<typeof createMeetingCaptureStore>,
  fallbacks: MeetingFallbackStore,
): Promise<'objection' | 'removed' | null> {
  if (meeting.reason !== null && REMOVAL_REASONS.includes(meeting.reason)) return 'removed';
  // The notetaker removed or kept out, by its adapter or by the operator's word (PANT-2763).
  if (await fallbacks.objected(meeting.id)) return 'removed';
  const stopped = await captures.objected(meeting.id);
  if (stopped === 'objection' || stopped === 'removed') return stopped;
  // Whatever else was a person's no to this meeting ends this way too (PANT-4311).
  const why = await objectionTo(db, meeting.id);
  return why === undefined ? null : why === 'stop_recording' || why === 'right_withdrawn' ? 'objection' : 'removed';
}

export function createMeetingCaptureServices(
  deps: { live?: CaptureLive; now?: () => number } = {},
): MeetingCaptureServices {
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, { capture: string; session: CaptureSession; written(): Promise<unknown> }>();

  const asked = async (home: HomePath, operation: string, body: Record<string, unknown>) => {
    const answer = await askService(home, operation, body, SERVICE_ANSWER_MS).catch(() => 'silent' as const);
    if (answer === 'silent') {
      return {
        ok: false as const,
        reason: 'The running Cardea service did not answer; run cardea meetings capture status.',
      };
    }
    return answer;
  };

  /** Writes what a session hears, one after another, on the receptionist's own file. */
  const writer = (home: HomePath, slug: Slug) => {
    let queue: Promise<unknown> = Promise.resolve();
    return (
      run: (captures: ReturnType<typeof createMeetingCaptureStore>, store: ReceptionistStore) => Promise<unknown>,
    ) => {
      queue = queue
        .then(() => withReceptionistFile(home, slug, (store) => run(createMeetingCaptureStore(store, now), store)))
        // A write that fails loses that segment; the capture goes on. Nothing of it is logged.
        .catch(() => undefined);
      return queue;
    };
  };

  return {
    begin: (home, slug, title, by) =>
      withReceptionistFile(home, slug, async (store) => {
        const startsAt = new Date(now()).toISOString();
        const endsAt = new Date(now() + STARTED_HERE_MS).toISOString();
        const made = await createMeetingStore(store, now).putImported(
          { title, startsAt, endsAt, platform: 'unknown' },
          (tx, id) => auditMeeting(tx, store.receptionistId, 'start_here', id, by),
          'started_here',
        );
        return { id: made.id, startsAt: made.startsAt };
      }),

    async start(home, slug, request, by) {
      const live = deps.live;
      if (live === undefined) {
        const body = {
          slug,
          id: request.id,
          tracks: request.tracks,
          source: request.source,
          ...(request.notice === undefined ? {} : { notice: request.notice }),
          ...(request.sound === undefined ? {} : { sound: request.sound }),
          confirm: captureConfirmation(slug, request.id, request.tracks, request.sound),
        };
        const answer = await asked(home, 'meetings.capture.start', body);
        if (answer === undefined) {
          return {
            ok: false,
            reason: 'Cardea is not running, and only the running service opens audio; run cardea start.',
          };
        }
        if (!answer.ok) return answer;
        const d = answer.data;
        return {
          ok: true,
          id: String(d.id),
          capture: String(d.capture),
          tracks: d.tracks === 'mic' ? 'mic' : 'room_and_mic',
          source: String(d.source),
          notice: d.notice === 'chat' || d.notice === 'aloud' ? d.notice : null,
          noticeAt: typeof d.notice_at === 'string' ? d.notice_at : null,
          transcribing: d.transcribing === true,
          audioKept: d.audio_kept === true,
        };
      }

      const key = keyOf(slug, request.id);
      const hold = holdWays(request.id, (write) => withReceptionistFile(home, slug, write), {
        ownVoice: request.tracks === 'mic',
        byHand: true,
        lost: () => sessions.get(key)?.session.stop('service_stopped'),
      });
      const letGo = () => hold.release().catch(() => undefined);
      let opened: { capture: StoredCapture; source: CaptureSource; participants: string[]; audioKept: boolean };
      try {
        opened = await withReceptionistFile(home, slug, (store) =>
          store.transaction(async (tx) => {
            const meeting = await createMeetingStore(tx, now).get(request.id);
            if (meeting === undefined) throw noSuchMeeting(slug);
            if (meeting.state === 'cancelled') throw new MeetingRefusal('This meeting was cancelled.');
            if (meeting.state === 'joining' || meeting.state === 'in_meeting') {
              throw new MeetingRefusal(
                'The receptionist is in this meeting itself; it does not also capture it from this machine.',
              );
            }
            if (sessions.has(key)) throw new MeetingRefusal('This meeting is being captured already.');
            const captures = createMeetingCaptureStore(tx, now);
            const fallbacks = createMeetingFallbackStore(tx, now);
            const audioKept = request.sound !== false && meetingsOf((await readSettings(tx)).document).record_audio;
            if (request.tracks === 'room_and_mic') {
              const objected = await objectionOf(tx, meeting, captures, fallbacks);
              if (objected !== null) throw new MeetingRefusal(OBJECTED_TEXT[objected] + NOT_AROUND);
              if (request.notice === undefined) throw new MeetingRefusal(noticeFirst(audioKept));
            }
            const source = live.source(request.source);
            if (source === undefined) {
              throw new MeetingRefusal(
                request.source === 'auto'
                  ? 'This machine has no audio source local capture can use: it needs Linux with PipeWire (pw-record) or PulseAudio (parec). macOS comes later.'
                  : `This machine has no ${request.source === 'pipewire' ? 'PipeWire (pw-record)' : 'PulseAudio (parec)'}; try --source auto.`,
              );
            }
            const may = await hold.enter('this_computer', { store, tx });
            if (may === 'no' || may === 'kept_out') throw new MeetingRefusal(OBJECTED_TEXT.objection + NOT_AROUND);
            if (may === 'unsure')
              throw new MeetingRefusal(
                'Something else of Cardea was in this meeting a moment ago and may still be. Try again in ten seconds.',
              );
            if (may === 'taken')
              throw new MeetingRefusal(
                'Something else of Cardea is in this meeting now; it does not also capture it from this machine.',
              );
            await captures.endOrphans(meeting.id, 'service_stopped');
            const capture = await captures.begin({
              meetingId: meeting.id,
              tracks: request.tracks,
              source: source.id,
              ...(request.notice === undefined ? {} : { notice: request.notice }),
              audioKept,
            });
            await auditMeeting(tx, store.receptionistId, 'capture_start', meeting.id, by);
            // A start is the operator's answer to an offer of local capture, if one stands (PANT-2763).
            await fallbacks.answer(meeting.id, request.tracks === 'mic' ? 'voice_notes' : 'capture');
            const chat = await createMeetingChatStore(tx, now).list(meeting.id, { limit: PARTICIPANTS_READ });
            const participants = [...new Set(chat.map((message) => message.author.trim()).filter(Boolean))];
            return { capture, source, participants, audioKept };
          }),
        );
      } catch (error) {
        await letGo();
        return refusal(error);
      }

      // Only now, with the notice in the file, is any audio opened.
      const stt = await live.speech(slug).catch(() => undefined);
      const write = writer(home, slug);
      const { capture } = opened;
      const inside = await live.inside?.(slug, request.id).catch(() => undefined);
      const stopInside = () => {
        if (inside?.own === true) inside.step.stop();
      };
      const recordings = localRecordingsOf(home, slug);
      let audioKept = opened.audioKept;
      let sound: SoundTrack | undefined;
      if (audioKept) {
        try {
          sound = await openSoundTrack({
            path: recordings.pathOf(capture.id),
            beganAtMs: Date.parse(capture.startedAt),
            clock: {
              now,
              setTimeout: (fn, ms) => setTimeout(fn, ms),
              clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
            },
          });
        } catch {
          // Everyone was told of a recording; notes alone are less than that, so the capture goes on.
          audioKept = false;
          void write((captures) => captures.noSound(capture.id));
        }
      }
      let session: CaptureSession | undefined;
      try {
        session = openCaptureSession({
          tracks: request.tracks,
          source: opened.source,
          ...(stt === undefined ? {} : { stt }),
          diarizer: live.diarizer ?? noDiarizer,
          participants: opened.participants,
          now,
          segment: (segment) => {
            void write((captures) => captures.addSegment(capture.id, request.id, segment));
            if (request.tracks === 'room_and_mic' && detectStopRequest(segment.text)) {
              session?.stop('objection');
              void live.notify?.(slug, stoppedMessage(segment.text, audioKept)).catch(() => undefined);
              return;
            }
            // Opt-in (s18-notice): what was captured is read by the inside step too, as outside text.
            inside?.step.hear({ text: segment.text });
          },
          ...(sound === undefined ? {} : { sound: (track, chunk, atMs) => sound.push(track, chunk, atMs) }),
          stopped: (reason) => {
            const soundEndedAtMs = sound?.lostAtMs();
            sound?.stop();
            if (reason === 'objection' || reason === 'removed') recordings.delete(capture.id);
            stopInside();
            live.listening?.(slug, request.id, false, reason);
            if (sessions.get(key)?.capture === capture.id) sessions.delete(key);
            // After every segment it heard is written: the meeting's call, and its notes after it (PANT-3660). Its end
            // is written last, so one that fails here is stored by the next start.
            const stoppedAt = new Date(now()).toISOString();
            void write(async (captures, store) => {
              if (reason === 'objection' || reason === 'removed') {
                // First of all, so it holds whatever happens next.
                await captures.markObjection(capture.id, reason);
                // What an earlier capture of the same meeting recorded goes too.
                await dropMeetingSound(store, recordings, request.id);
              }
              await recordCaptured(store, capture.id, now, recordings, undefined, {
                stoppedAt,
                reason,
                soundEndedAtMs,
              });
              await captures.end(capture.id, reason, stoppedAt);
              // Before a stop answers: the next way may start right after it.
              await letGo();
            }).then(letGo);
          },
        });
      } catch {
        stopInside();
        await letGo();
        return { ok: false, reason: 'The audio source could not be opened; nothing was captured.' };
      }
      if (session.state().stopped !== null) {
        stopInside();
        return { ok: false, reason: 'The audio source ended as it was opened; nothing was captured.' };
      }
      sessions.set(key, { capture: capture.id, session, written: () => write(async () => {}) });
      live.listening?.(slug, request.id, true);
      return {
        ok: true,
        id: request.id,
        capture: capture.id,
        tracks: capture.tracks,
        source: capture.source,
        notice: capture.notice,
        noticeAt: capture.noticeAt,
        transcribing: session.state().transcribing,
        audioKept,
      };
    },

    async stop(home, slug, { id, reason }, by) {
      const key = keyOf(slug, id);
      if (deps.live === undefined) {
        const answer = await asked(home, 'meetings.capture.stop', { slug, id, reason });
        if (answer !== undefined) {
          if (!answer.ok) return answer;
          const d = answer.data;
          return {
            ok: true,
            id: String(d.id),
            capture: typeof d.capture === 'string' ? d.capture : null,
            stopped: d.stopped === true,
            reason,
          };
        }
        // No service runs, so nothing is open: a capture left without a stop is closed on the file.
      }
      const held = sessions.get(key);
      if (held !== undefined) {
        sessions.delete(key);
        // Both tracks and both speech streams are closed before this returns.
        held.session.stop(reason);
        // Its call is stored before its end is.
        await held.written();
      }
      try {
        return await withReceptionistFile(home, slug, (store) =>
          store.transaction(async (tx) => {
            const meeting = await createMeetingStore(tx, now).get(id);
            if (meeting === undefined) throw noSuchMeeting(slug);
            const captures = createMeetingCaptureStore(tx, now);
            const latest = await captures.latest(id);
            if (latest === undefined) throw new MeetingRefusal('Nothing has been captured in this meeting.');
            const closed = latest.stoppedAt === null && (await captures.end(latest.id, reason));
            // A stop that came after the capture had ended still records the objection or the removal.
            if (!closed && reason !== 'done' && latest.stopReason !== 'objection' && latest.stopReason !== 'removed') {
              await captures.markObjection(latest.id, reason);
            }
            if (reason !== 'done') await dropMeetingSound(tx, localRecordingsOf(home, slug), id);
            await auditMeeting(tx, store.receptionistId, 'capture_stop', id, by);
            return { ok: true as const, id, capture: latest.id, stopped: held !== undefined || closed, reason };
          }),
        );
      } catch (error) {
        return refusal(error);
      }
    },

    async recover(home, slugs, warn) {
      for (const slug of slugs) {
        await withReceptionistFile(home, slug, async (store) => {
          const captures = createMeetingCaptureStore(store, now);
          for (const { id, lastAt } of await captures.cutOff()) {
            try {
              await recordCaptured(store, id, now, localRecordingsOf(home, slug), lastAt);
              await captures.endCutOff(id, lastAt);
            } catch (error) {
              warn(slug, error); // It has no stop yet, so the next start tries again.
            }
          }
        }).catch((error: unknown) => warn(slug, error));
      }
    },

    closeAll() {
      for (const { session } of [...sessions.values()]) session.stop('service_stopped');
      sessions.clear();
    },

    async status(home, slug, { id, limit }) {
      try {
        return await withReceptionistFile(home, slug, async (store) => {
          const meeting = await createMeetingStore(store, now).get(id);
          if (meeting === undefined) throw noSuchMeeting(slug);
          const captures = createMeetingCaptureStore(store, now);
          const latest = (await captures.latest(id)) ?? null;
          const held = sessions.get(keyOf(slug, id));
          const state = held?.capture === latest?.id ? held?.session.state() : undefined;
          // The running service knows what it holds; another process reads only the file.
          const capturing =
            latest !== null && latest.stoppedAt === null && (deps.live === undefined || state !== undefined);
          return {
            ok: true as const,
            id,
            capturing,
            latest,
            objected: await objectionOf(store, meeting, captures, createMeetingFallbackStore(store, now)),
            live:
              state === undefined
                ? null
                : { open: state.open, samples: state.samples, transcribing: state.transcribing },
            segments: await captures.segmentCount(id),
            recent: await captures.segments(id, { limit }),
            keepsSound: meetingsOf((await readSettings(store)).document).record_audio,
          };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
