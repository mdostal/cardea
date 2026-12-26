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
// - Local capture keeps a transcript and no audio: `meetings.record_audio` cannot be met by this way in,
//   as for a joiner that cannot record. Segments go with the meeting after `meetings.keep_days`.
//
// Transcribed text and names are outside text (D42): stored and shown, never followed, never logged.
import type { StreamingStt } from '../contracts/meeting.js';
import { askService } from '../home/ask-service.js';
import type { HomePath } from '../home/resolve.js';
import { type CaptureSession, openCaptureSession } from '../meetings/capture/session.js';
import { noDiarizer } from '../meetings/capture/speakers.js';
import { createMeetingCaptureStore, type StoredCapture, type StoredSegment } from '../meetings/capture/store.js';
import {
  CAPTURE_NOTICE_LINE,
  type CaptureNotice,
  type CaptureSource,
  type CaptureSourceId,
  type CaptureStopReason,
  type CaptureTrack,
  type CaptureTrackSet,
  captureConfirmation,
  type Diarizer,
  type OperatorStopReason,
} from '../meetings/capture/types.js';
import { createMeetingChatStore } from '../meetings/chat/store.js';
import type { InsideStep } from '../meetings/companion/notice.js';
import { createMeetingFallbackStore, type MeetingFallbackStore } from '../meetings/fallback/store.js';
import { createMeetingStore, type StoredMeeting } from '../meetings/store.js';
import type { ChangeBy } from '../operations/types.js';
import type { Slug } from '../store/slug.js';
import { auditMeeting, MeetingRefusal, withReceptionistFile } from './meetings-access.js';

/** How long a CLI process waits for the running service to answer. */
const SERVICE_ANSWER_MS = 15_000;
/** The most names a meeting's chat gives as its participants. */
const PARTICIPANTS_READ = 500;

/** Why the receptionist is out of a meeting in a way that counts as an objection (D97). */
export const REMOVAL_REASONS: readonly string[] = Object.freeze(['asked_to_leave', 'not_admitted', 'removed']);

export interface CaptureStartRequest {
  id: string;
  tracks: CaptureTrackSet;
  /** How the operator told the meeting; required for room audio. */
  notice?: CaptureNotice;
  source: CaptureSourceId | 'auto';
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
}

type Result<T> = ({ ok: true } & T) | { ok: false; reason: string };

export interface MeetingCaptureServices {
  start(home: HomePath, slug: Slug, request: CaptureStartRequest, by: ChangeBy): Promise<Result<CaptureStarted>>;
  stop(
    home: HomePath,
    slug: Slug,
    request: { id: string; reason: OperatorStopReason },
    by: ChangeBy,
  ): Promise<Result<CaptureStopped>>;
  status(home: HomePath, slug: Slug, request: { id: string; limit: number }): Promise<Result<CaptureStatus>>;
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

/** The confirmation of a start: what is opened, in which meeting, and that the operator told everyone. */
export const NOTICE_FIRST = `Tell everyone in the meeting first, then start again with --notice chat (you posted it in the meeting chat from your own account) or --notice aloud (you said it). The line: "${CAPTURE_NOTICE_LINE}"`;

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

const refusal = (error: unknown): { ok: false; reason: string } => {
  if (error instanceof MeetingRefusal) return { ok: false, reason: error.message };
  throw error;
};

/** Whether room audio is off on this meeting for good, and why. */
async function objectionOf(
  meeting: StoredMeeting,
  captures: ReturnType<typeof createMeetingCaptureStore>,
  fallbacks: MeetingFallbackStore,
): Promise<'objection' | 'removed' | null> {
  if (meeting.reason !== null && REMOVAL_REASONS.includes(meeting.reason)) return 'removed';
  // The notetaker removed or kept out, by its adapter or by the operator's word (PANT-2763).
  if (await fallbacks.objected(meeting.id)) return 'removed';
  const stopped = await captures.objected(meeting.id);
  return stopped === 'objection' || stopped === 'removed' ? stopped : null;
}

export function createMeetingCaptureServices(
  deps: { live?: CaptureLive; now?: () => number } = {},
): MeetingCaptureServices {
  const now = deps.now ?? Date.now;
  const sessions = new Map<string, { capture: string; session: CaptureSession }>();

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
    return (run: (captures: ReturnType<typeof createMeetingCaptureStore>) => Promise<unknown>) => {
      queue = queue
        .then(() => withReceptionistFile(home, slug, (store) => run(createMeetingCaptureStore(store, now))))
        // A write that fails loses that segment; the capture goes on. Nothing of it is logged.
        .catch(() => undefined);
      return queue;
    };
  };

  return {
    async start(home, slug, request, by) {
      const live = deps.live;
      if (live === undefined) {
        const body = {
          slug,
          id: request.id,
          tracks: request.tracks,
          source: request.source,
          ...(request.notice === undefined ? {} : { notice: request.notice }),
          confirm: captureConfirmation(slug, request.id, request.tracks),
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
            if (request.tracks === 'room_and_mic') {
              const objected = await objectionOf(meeting, captures, fallbacks);
              if (objected !== null) throw new MeetingRefusal(OBJECTED_TEXT[objected] + NOT_AROUND);
              if (request.notice === undefined) throw new MeetingRefusal(NOTICE_FIRST);
            }
            const source = live.source(request.source);
            if (source === undefined) {
              throw new MeetingRefusal(
                request.source === 'auto'
                  ? 'This machine has no audio source local capture can use: it needs Linux with PipeWire (pw-record) or PulseAudio (parec). macOS comes later.'
                  : `This machine has no ${request.source === 'pipewire' ? 'PipeWire (pw-record)' : 'PulseAudio (parec)'}; try --source auto.`,
              );
            }
            // This way in cannot record audio, so meetings.record_audio is not met by it: a transcript only.
            const audioKept = false;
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
      let session: CaptureSession;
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
            // Opt-in (s18-notice): what was captured is read by the inside step too, as outside text.
            inside?.step.hear({ text: segment.text });
          },
          stopped: (reason) => {
            stopInside();
            live.listening?.(slug, request.id, false, reason);
            if (sessions.get(key)?.capture === capture.id) sessions.delete(key);
            void write((captures) => captures.end(capture.id, reason));
          },
        });
      } catch {
        stopInside();
        return { ok: false, reason: 'The audio source could not be opened; nothing was captured.' };
      }
      if (session.state().stopped !== null) {
        stopInside();
        return { ok: false, reason: 'The audio source ended as it was opened; nothing was captured.' };
      }
      sessions.set(key, { capture: capture.id, session });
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
        audioKept: opened.audioKept,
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
            await auditMeeting(tx, store.receptionistId, 'capture_stop', id, by);
            return { ok: true as const, id, capture: latest.id, stopped: held !== undefined || closed, reason };
          }),
        );
      } catch (error) {
        return refusal(error);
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
            objected: await objectionOf(meeting, captures, createMeetingFallbackStore(store, now)),
            live:
              state === undefined
                ? null
                : { open: state.open, samples: state.samples, transcribing: state.transcribing },
            segments: await captures.segmentCount(id),
            recent: await captures.segments(id, { limit }),
          };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
