import type { ContactRef, TtsAdapter } from '@cardea/conversation';
import type { Page } from 'playwright-core';
import type { CharacterState } from '../../../character/format.js';
import type { LiveConversation } from '../../../contracts/channel.js';
import type {
  JoinRequest,
  JoinResult,
  LeaveReason,
  MeetingAudioMetric,
  MeetingEnd,
  MeetingHearingSample,
  MeetingMedia,
  MeetingRoomSignal,
  MeetingStateSignal,
  MeetingUtterance,
  StreamingStt,
  TextMeetingMedia,
} from '../../../contracts/meeting.js';
import { isPresentationTile } from '../../../meetings/behaviour/commands.js';
import type { LiveChatLine } from '../../../meetings/chat/types.js';
import { knockDialog } from './admission.js';
import { closeOldChrome } from './attach.js';
import type { MeetCameraConfig } from './camera.js';
import { panelReader, panelWriter } from './chat.js';
import { meetingEars } from './ears.js';
import { describeJoinError, type JoinErrorInfo, joinFailureOf } from './join-error.js';
import type { JoinerClock } from './joiner.js';
import { captionReader, type MeetFaceNews, meetPage } from './meet-page.js';
import { pageSoundReader } from './page-sound.js';
import { createRoomAllow, type RoomAllow } from './room-allow.js';
import { roomTracker } from './rooms.js';
import { createEchoGuard } from './speech.js';

/** The browser one meeting runs in: a launched context, or a Chrome attached to (attach.ts). */
export interface MeetBrowser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

export interface GoogleMeetCameraOptions {
  onChat?: (meetingId: string, lines: LiveChatLine[]) => Promise<void>;
  /** Hears why the still picture is shown in place of the live face, and when the face is back (PANT-4773). */
  onFace?: (news: MeetFaceNews) => void;
  resolveCamera?: () => Promise<MeetCameraConfig | undefined> | MeetCameraConfig | undefined;
  subscribeState?: (fn: (state: CharacterState) => void) => () => void;
  /**
   * Where the operator's copy of the camera goes while the meeting lasts (s20-camera-mirror): the
   * receptionist's live media, in memory. Undefined leaves the page without the bridge.
   */
  openCameraCopy?: () => Promise<GoogleMeetCameraCopy | undefined> | GoogleMeetCameraCopy | undefined;
  /**
   * Where the operator's copy of the character's voice goes while the meeting lasts (s20-voice-listen):
   * the receptionist's live media, in memory. Undefined leaves the page without the bridge.
   */
  openVoiceCopy?: () => GoogleMeetVoiceCopy | undefined;
}

/** One meeting's feed of voice chunks (Opus in WebM); closed when the seat leaves. */
export interface GoogleMeetVoiceCopy {
  chunk(bytes: Uint8Array): unknown;
  close(): void;
}

/** One meeting's feed of camera copies; closed when the seat leaves. */
export interface GoogleMeetCameraCopy {
  frame(jpeg: Uint8Array): unknown;
  /** Set when `meetings.room_picture` is `ask` (s20-room-picture): the page composes the room picture. */
  readonly takesRoom?: boolean;
  room?(jpeg: Uint8Array): unknown;
  close(): void;
}

/** Room sound of a meeting (D79). */
export interface GoogleMeetRoomSound {
  /** One seamless loop as a WAV file at its set level, or undefined for none. */
  resolve(): Promise<Uint8Array | undefined> | Uint8Array | undefined;
}

/**
 * A meeting heard and spoken through LiveKit (`speech: voice_runtime`, s1-livekit-meetings): the page
 * joins `join`'s room, publishes what the meeting says and plays the agent; the runner's conversation
 * runs on the voice runtime through `attach`.
 */
export interface GoogleMeetLiveKitRoom {
  join: { serverUrl: string; accessToken: string };
  attach(conversation: LiveConversation, contact: ContactRef): Promise<void>;
  speak(text: string, opts?: { last?: boolean }): Promise<void>;
  onState(cb: (signal: MeetingStateSignal) => void): void;
  close(): Promise<void>;
}

export interface GoogleMeetLiveKit {
  /** livekit-client's UMD bundle, loaded into the Meet tab. */
  client: string;
  /** A room for one meeting; undefined while LiveKit is not running, and the meeting uses captions. */
  open(): Promise<GoogleMeetLiveKitRoom | undefined>;
}

type Controls = ReturnType<typeof meetPage>;

/** A look at the page that takes longer than this counts as one that failed; the next one is a new look. */
const LOOK_LIMIT_MS = 10_000;
/** How often the caption loop also looks for breakout rooms: every so many reads. */
const ROOMS_EVERY = 5;
/** How often, in reads, captions found off are turned on again (PANT-2804). */
const CAPTIONS_EVERY = 25;
/** How many looks somebody who came in may stay without a name before they count as a person: one second. */
const UNNAMED_READS = 5;
/** For how many looks somebody must be shown speaking, with only recorders here, to be a person after all. */
const VOICED_READS = 4;
/** How long Meet may show no picture of the receptionist before the operator is told (PANT-4774). */
export const UNSEEN_MS = 15_000;

export function humanRoster(tiles: readonly { name: string; recorder: boolean }[]) {
  return tiles.filter((tile) => !tile.recorder && !isPresentationTile(tile.name)).map((tile) => tile.name);
}

async function humanCount(
  page: Controls,
  count: number | undefined,
  report?: (names: readonly string[], complete: boolean, recorders: number) => void,
  /** Names that look like a recorder's but have spoken, which are people; filled with the recorders seen now. */
  machines?: { spoke: ReadonlySet<string>; now: string[]; listed: boolean },
) {
  if (count === 1 || (!count && !report)) {
    if (count === 1) report?.([], true, 0);
    return count;
  }
  const read: unknown = await page.others().catch(() => undefined);
  const there = Array.isArray(read)
    ? read
        .filter((one: { name: string; recorder: boolean }) => !isPresentationTile(one.name))
        .map((one: { name: string; recorder: boolean }) =>
          machines?.spoke.has(one.name) ? { ...one, recorder: false } : one,
        )
    : undefined;
  const recorded = (there ?? []).filter(({ recorder }) => recorder).map(({ name }) => name);
  const recorders = recorded.length;
  if (machines) {
    machines.now = recorded;
    machines.listed = there !== undefined;
  }
  if (report) {
    const names = there ? humanRoster(there) : [];
    report(names, count !== undefined && names.length + recorders === count - 1, recorders);
  }
  return count ? Math.max(1, count - recorders) : count;
}

export function mediaFor(
  page: Controls,
  voice: TtsAdapter,
  clock: JoinerClock,
  close: () => Promise<void>,
  left: AbortSignal,
  chat: (text: string) => Promise<void>,
  stt?: StreamingStt | 'realtime',
  configured = false,
  initialCount?: number,
  /** Who may be shown in the room picture (s20-guest-allow); only when the seat takes room pictures. */
  allow?: RoomAllow,
  /** Whether it has a picture to show. */
  pictured = false,
): TextMeetingMedia {
  const states = new Set<(event: MeetingStateSignal) => void>();
  const counters = new Set<(others: number) => void>();
  const listeners = new Set<(line: MeetingUtterance) => void>();
  const movers = new Set<(signal: MeetingRoomSignal) => void>();
  const hearingListeners = new Set<(sample: MeetingHearingSample) => void>();
  const captionReaders = new Set<(rows: readonly { speaker?: string; text: string }[]) => void>();
  const cameraListeners = new Set<(sending: boolean) => void>();
  /** Whether the others see its picture, as told last, and since when Meet shows none. */
  let seen = true;
  let unseenSince: number | undefined;
  /** Meet takes the camera a moment after the join, so only a picture that stays away is told (PANT-4774). */
  const lookAtCamera = (sending: boolean) => {
    if (sending) unseenSince = undefined;
    else unseenSince ??= clock.now();
    // Turned off by a hand or never turned on: every few seconds it is turned on again.
    if (!sending && reads % CAPTIONS_EVERY === 0) void page.ensureCamera().catch(() => {});
    const now = sending || (unseenSince !== undefined && clock.now() - unseenSince < UNSEEN_MS);
    if (now === seen || (now && !sending)) return;
    seen = now;
    for (const cb of cameraListeners) cb(seen);
  };
  let read = captionReader();
  const echo = createEchoGuard(clock.now);
  const rooms = roomTracker();
  let missing: MeetingEnd | undefined;
  let misses = 0;
  let reads = 0;
  let roster: Set<string> | undefined;
  let captioning = false;
  let unreadable = false;
  let listening = false;
  /** Somebody else's caption rows as last seen, to tell words still coming through. */
  let theirs = new Map<number, string>();
  let people = initialCount;
  /** Recorders there at the last look, and looks spent waiting for the name of whoever just came. */
  let recordersBefore = 0;
  let unnamed = 0;
  /** How many were counted as people last time although nobody could read their name. */
  let nameless = 0;
  /** Recorders by name that turned out to talk, and for how many looks somebody spoke with only them here. */
  const spoke = new Set<string>();
  const machines: { spoke: ReadonlySet<string>; now: string[]; listed: boolean } = { spoke, now: [], listed: false };
  let voices = 0;
  let reportRoster: Parameters<typeof humanCount>[2];
  let speaking: AbortController | undefined;
  let timer: unknown;
  const emit = (event: MeetingStateSignal) => {
    if (!left.aborted) for (const cb of states) cb(event);
  };
  let mayInterrupt = () => false;
  let report = (_metric: MeetingAudioMetric) => {};
  const ears = meetingEars(
    clock,
    (line) => {
      if (!left.aborted && !echo.isEcho(line.text)) for (const cb of listeners) cb(line);
    },
    (at) => {
      if (stt === 'realtime') {
        mayInterrupt();
        return;
      }
      // A voice can also cancel a pending exit during the silence after playback.
      const may = mayInterrupt();
      if (!speaking || speaking.signal.aborted || !may) return;
      speaking.abort();
      void page
        .stop()
        .then((stopped) => {
          if (!left.aborted && stopped !== undefined && stopped >= at) report({ bargeMs: Math.round(stopped - at) });
        })
        .catch(() => {});
    },
    (metric) => report(metric),
    () => {
      void page.capture().catch(() => {});
    },
  );
  const moved = (signal: MeetingRoomSignal) => {
    if (!left.aborted) for (const cb of movers) cb(signal);
  };
  /** One look for breakout rooms; a room's name stays in the tracker. */
  async function lookForRooms() {
    const step = rooms.step(await page.rooms().catch(() => undefined), clock.now());
    // Stop forwarding before accepting a move. The new session listens after its disclosure.
    if (stt && step.signals.some((signal) => signal.kind === 'moving')) ears.pause();
    if (step.act && !left.aborted) await page.rooms(step.act).catch(() => undefined);
    for (const signal of step.signals) {
      if (signal.kind === 'moved') {
        // Another call: what was on screen belongs to the room it left, and captions are off again.
        read = captionReader();
        theirs.clear();
        people = undefined;
        roster = undefined;
        allow?.clear();
        await page.ensureCaptions().catch(() => {});
      }
      moved(signal);
    }
  }

  /** One look at the page; one that never answers must not end the listening. */
  async function look() {
    let limit: unknown;
    const late = new Promise<'lost'>((resolve) => {
      limit = clock.setTimeout(() => resolve('lost'), LOOK_LIMIT_MS);
    });
    try {
      return await Promise.race([page.read().catch(() => 'lost' as const), late]);
    } finally {
      clock.clearTimeout(limit);
    }
  }

  async function poll() {
    try {
      reads += 1;
      if (movers.size > 0 && (rooms.moving() || reads % ROOMS_EVERY === 0)) await lookForRooms();
      if (left.aborted) return;
      const sample = await look();
      if (left.aborted) return;
      if (typeof sample === 'string') {
        // Require a stable exit heading. Give unrecognised overlays longer to clear.
        if (rooms.moving() || sample === 'overlay') {
          misses = 0;
          // Nothing said reaches it from behind a page it does not know; after a while it says so.
          if (!rooms.moving())
            for (const cb of hearingListeners)
              cb(ears.look({ captionsOn: false, othersSpeaking: false, othersCaptioned: false }));
        } else {
          misses = sample === missing ? misses + 1 : 1;
          missing = sample;
          if (misses >= (sample === 'lost' ? 15 : 3)) return emit(sample);
        }
        timer = clock.setTimeout(poll, 200);
        return;
      }
      misses = 0;
      // Recorders are no people: with only those left the receptionist is alone (D104).
      let recorders = 0;
      machines.now = [];
      let named = true;
      let known = 0;
      const count = await humanCount(
        page,
        sample.count,
        (names, complete, bots) => {
          recorders = bots;
          named = complete;
          known = names.length + bots;
          reportRoster?.(names, complete, bots);
        },
        machines,
      );
      if (left.aborted) return;
      // A departure can mask an arrival. Compare consecutive lists, baseline after a
      // missing panel, and keep the headcount fallback for tabs without a roster.
      const previous = roster;
      // Whoever comes in is named a moment after being counted. Until then it may be a recorder, which is no
      // person: greeting it would leave the first guest without the opening and the notices (PANT-4774).
      // The first look waits too, but only where the page has names to give at all.
      const first = people === undefined;
      const waiting =
        !named &&
        count !== undefined &&
        count > (people ?? 1) &&
        unnamed < UNNAMED_READS &&
        (!first || machines.listed);
      unnamed = waiting ? unnamed + 1 : 0;
      if (!waiting) {
        const came = previous ? (sample.roster ?? []).filter((key) => !previous.has(key)).length : 0;
        // A recorder that was counted as a person before its name showed is no arrival now, and hides nobody else's.
        const arrival = came > Math.max(0, recorders - recordersBefore - nameless);
        recordersBefore = recorders;
        nameless = count ? Math.max(0, (sample.count ?? 1) - 1 - known) : 0;
        // A guest may be called "Sam Recorder". Whoever talks is a person, and hears the opening and the notices.
        for (const { speaker, text } of sample.captions) if (text && machines.now.includes(speaker)) spoke.add(speaker);
        // The mark does not say who speaks: it counts only while one recorder is the only other one here.
        const [only] = machines.now;
        voices =
          only !== undefined && machines.now.length === 1 && count === 1 && sample.othersSpeaking ? voices + 1 : 0;
        if (only !== undefined && voices >= VOICED_READS) spoke.add(only);
        roster = sample.roster && new Set(sample.roster);
        if (count === 1 && people !== 1) emit('alone');
        else if (arrival || (count && people !== undefined && count > people)) emit('participant_joined');
        else if (count && people && count < people) emit('participant_left');
        if (count && count !== people) {
          people = count;
          for (const cb of counters) cb(people - 1);
        }
      }
      // Allowing and stopping are matched in fixed code before anything else reads the captions: a stop
      // acts on the caption still being written, an allow only on a finished line (s20-guest-allow).
      allow?.present(sample.tiles);
      allow?.captionRows(sample.captions);
      if (!left.aborted) for (const cb of captionReaders) cb(sample.captions);
      // Before the first count nobody listens yet: what is said meanwhile stays on the page for the next look.
      const said = waiting && first ? [] : read(sample.captions, clock.now());
      allow?.speech(said);
      ears.captions(said);
      if (pictured && !left.aborted && !rooms.moving()) lookAtCamera(sample.cameraSending);
      if (!left.aborted && !rooms.moving()) {
        const { captionsOn, othersSpeaking } = sample;
        if (listening && sample.unreadable && !unreadable) report({ fallback: 'no_utterance' });
        unreadable = listening && !!sample.unreadable;
        const seen = new Map<number, string>();
        let othersCaptioned = false;
        for (const { id, speaker, text } of sample.captions) {
          if (!text || !speaker || /^you(?:\s*\(.*\))?$/i.test(speaker)) continue;
          seen.set(id, text);
          if (theirs.get(id) !== text && !echo.isEcho(text)) othersCaptioned = true;
        }
        theirs = seen;
        // Who is shown speaking, the captions and the sound together (PANT-4301): with the recogniser at work the
        // captions may be off, and then a voice in the sound is somebody speaking too. With the captions on the page
        // says who speaks; loud music that nobody says a word in is not a meeting it cannot hear.
        const heardNow = ears.look({ captionsOn, othersSpeaking, othersCaptioned });
        for (const cb of hearingListeners) cb(heardNow);
        // Somebody turned the captions off: turned on again now and then, never waited for here.
        if (!captionsOn && !captioning && reads % CAPTIONS_EVERY === 0) {
          captioning = true;
          void page
            .ensureCaptions()
            .catch(() => {})
            .finally(() => {
              captioning = false;
            });
        }
      }
      if (!left.aborted) timer = clock.setTimeout(poll, 200);
    } catch {
      emit('lost');
    }
  }
  timer = clock.setTimeout(poll, 200);
  left.addEventListener(
    'abort',
    () => {
      clock.clearTimeout(timer);
      ears.close();
      speaking?.abort();
    },
    { once: true },
  );
  /** Plays speech as it arrives; false when none of it did. */
  async function stream(speech: NonNullable<TtsAdapter['stream']>, text: string, signal: AbortSignal) {
    let heard = false;
    try {
      for await (const samples of speech({ text, signal, timeoutMs: 30000 })) {
        if (signal.aborted) break;
        await page.pcm(Buffer.from(samples));
        heard = true;
      }
    } catch (error) {
      if (heard || signal.aborted) throw error;
    }
    return heard;
  }
  return {
    kind: 'text',
    guests: () => (people === undefined ? undefined : people - 1),
    ...(stt === 'realtime'
      ? {
          pcm: () => ({
            listen(stream, caption, interrupt, metric) {
              listening = true;
              report = metric;
              mayInterrupt = () => {
                interrupt();
                return false;
              };
              ears.start(stream, caption);
              void page.capture(ears.frame).then((ok) => {
                if (!ok) ears.failed();
              }, ears.failed);
            },
            play: (bytes) => page.pcm(bytes),
            synthesize: async (text, signal) =>
              (await voice.speak({ text, format: 'wav', signal, timeoutMs: 30000 })).audio,
            stop: () => {
              listening = false;
              ears.pause();
            },
          }),
        }
      : {}),
    close,
    onState(cb) {
      states.add(cb);
    },
    onRoster(cb) {
      reportRoster = cb;
    },
    onCaptions(cb) {
      captionReaders.add(cb);
    },
    ...(pictured
      ? {
          onCamera(cb: (sending: boolean) => void) {
            cameraListeners.add(cb);
            if (!seen) cb(false);
          },
        }
      : {}),
    onPeople(cb) {
      counters.add(cb);
      if (people !== undefined) cb(people - 1);
    },
    onUtterance(cb) {
      listeners.add(cb);
    },
    onRoom(cb) {
      movers.add(cb);
    },
    onHearing(cb) {
      hearingListeners.add(cb);
    },
    ...(allow ? { onRoomAllow: (cb: Parameters<RoomAllow['onChange']>[0]) => void allow.onChange(cb) } : {}),
    async sendChat(text) {
      if (left.aborted) throw new Error('Meet chat unavailable');
      await chat(text);
    },
    canEndForAll: () => page.hosts(),
    removePerson: (name) => page.removePerson(name),
    removeRecorders: (onlyIfAlone) => page.clearRoom(onlyIfAlone),
    endRoom: (clear) => page.endRoom(clear),
    interrupt() {
      speaking?.abort();
      void page.stop().catch(() => {});
    },
    listen(allowed, metric) {
      listening = true;
      mayInterrupt = allowed;
      report = metric;
      if (!stt || stt === 'realtime') {
        if (configured) report({ fallback: 'stt_unavailable' });
        return;
      }
      ears.start(stt);
      void page.capture(ears.frame).then((ok) => {
        if (!ok) ears.failed();
      }, ears.failed);
    },
    async speak(text, speechEnd) {
      const format = voice.formats[0];
      if (!format || left.aborted) throw new Error('Meet voice unavailable');
      const task = new AbortController();
      speaking = task;
      const end = echo.begin(text);
      try {
        // Heard while it is still being made. A stream that gives nothing leaves it to the finished audio.
        const streamed = voice.stream ? await stream(voice.stream.bind(voice), text, task.signal) : false;
        const whole = streamed
          ? undefined
          : (await voice.speak({ text, format, signal: task.signal, timeoutMs: 30000 })).audio;
        if (!task.signal.aborted) {
          const started = whole ? await page.play(whole) : await page.drained();
          if (!left.aborted && started !== undefined && speechEnd !== undefined && started >= speechEnd)
            report({ replyMs: Math.round(started - speechEnd) });
        }
      } catch {
        if (!task.signal.aborted) throw new Error('Meet speech failed');
      } finally {
        end();
        if (speaking === task) speaking = undefined;
      }
    },
  };
}

/**
 * The meeting on the voice runtime: the runner's conversation runs in the LiveKit room, while the page's
 * caption loop still tells who is there (alone, somebody joined, removed).
 */
export function liveKitMedia(text: TextMeetingMedia, room: GoogleMeetLiveKitRoom): MeetingMedia {
  return {
    kind: 'runtime',
    welcomeMedia: () => text,
    ...(text.onRoster ? { onRoster: text.onRoster } : {}),
    ...(text.onPeople ? { onPeople: text.onPeople } : {}),
    ...(text.onCamera ? { onCamera: text.onCamera } : {}),
    onState(cb) {
      text.onState(cb);
      room.onState(cb);
    },
    attach: (conversation, contact) => room.attach(conversation, contact),
    speak: (line, opts) => room.speak(line, opts),
    close: text.close,
    canEndForAll: text.canEndForAll,
    removePerson: text.removePerson,
    removeRecorders: text.removeRecorders,
    endRoom: text.endRoom,
  };
}

// The existing meeting runner owns the opening line, turn events, takeover and shorter admission limits.
export function googleMeet(
  dir: string,
  resolveVoice: () => Promise<TtsAdapter | undefined>,
  clock: JoinerClock,
  open: (dir: string) => Promise<MeetBrowser>,
  cameraOpts?: GoogleMeetCameraOptions,
  roomSound?: GoogleMeetRoomSound,
  resolveStt?: () => Promise<StreamingStt | 'realtime' | undefined>,
  authenticated?: (browser: MeetBrowser) => Promise<boolean>,
  onJoinError?: (info: JoinErrorInfo) => void,
  liveKit?: GoogleMeetLiveKit,
) {
  let active:
    | {
        id: string;
        close: (endForAll?: boolean) => Promise<void>;
        sound?: (heard: (samples: Int16Array, atMs: number) => void) => Promise<() => void>;
      }
    | undefined;
  async function enter({
    target,
    meetingId,
    signal,
    onWaiting,
    onKnocks,
    keepSound,
  }: JoinRequest): Promise<JoinResult> {
    if (!target.link || !URL.canParse(target.link)) return { state: 'failed', reason: 'bad_target' };
    const url = new URL(target.link);
    if (
      target.platform !== 'google_meet' ||
      url.origin !== 'https://meet.google.com' ||
      url.username ||
      url.password ||
      !/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(url.pathname)
    )
      return { state: 'failed', reason: 'bad_target' };
    // Asked to stop, or nobody answered at the door in time: neither is a person's no.
    const stopped: JoinResult = { state: 'refused', reason: 'waited_out' };
    if (signal.aborted) return stopped;
    if (active) return { state: 'failed', reason: 'profile_in_use' };
    const left = new AbortController();
    let page: Controls | undefined;
    let browser: MeetBrowser | undefined;
    let unsubscribeState: (() => void) | undefined;
    let cameraCopy: GoogleMeetCameraCopy | undefined;
    let voiceCopy: GoogleMeetVoiceCopy | undefined;
    let heardBy: GoogleMeetLiveKitRoom | undefined;
    let closing: Promise<void> | undefined;
    const close = (endForAll = false) => {
      closing ??= (async () => {
        left.abort();
        unsubscribeState?.();
        unsubscribeState = undefined;
        cameraCopy?.close();
        cameraCopy = undefined;
        voiceCopy?.close();
        voiceCopy = undefined;
        await heardBy?.close().catch(() => {});
        await page?.leave(endForAll).catch(() => {});
        await browser?.close().catch(() => {});
        active = undefined;
      })();
      return closing;
    };
    active = { id: meetingId, close };
    const abort = () => void close();
    signal.addEventListener('abort', abort, { once: true });
    const deadline = clock.setTimeout(abort, 300_000);
    let joined = false;
    try {
      const voice = await resolveVoice();
      if (left.signal.aborted) return stopped;
      if (!voice) return { state: 'failed', reason: 'no_voice' };
      const camera = await cameraOpts?.resolveCamera?.();
      if (left.signal.aborted) return stopped;
      browser = await open(dir);
      if (left.signal.aborted) {
        await browser.close();
        return stopped;
      }
      if (authenticated && !(await authenticated(browser))) return { state: 'refused', reason: 'sign_in_required' };
      let unavailable = false;
      const stt = await resolveStt?.().catch(() => {
        unavailable = true;
        return undefined;
      });
      if (left.signal.aborted) return stopped;
      // The room waits for the page before it joins; without LiveKit the meeting uses captions.
      heardBy = await liveKit?.open().catch(() => undefined);
      if (left.signal.aborted) return stopped;
      const tab = await browser.newPage();
      page = meetPage(tab, !!stt && !heardBy, keepSound === true);
      cameraCopy = camera ? await cameraOpts?.openCameraCopy?.() : undefined;
      if (left.signal.aborted) {
        cameraCopy?.close();
        cameraCopy = undefined;
        return stopped;
      }
      const copies = cameraCopy;
      voiceCopy = cameraOpts?.openVoiceCopy?.();
      const voiceCopies = voiceCopy;
      const pictures = copies?.takesRoom === true ? copies.room?.bind(copies) : undefined;
      // Drop invitation query parameters including account selectors and redirect targets.
      const refusal = await page.enter(
        url.origin + url.pathname,
        target.displayName,
        onWaiting,
        camera && target.asWritten ? { ...camera, asWritten: true } : camera,
        heardBy && liveKit ? { client: liveKit.client } : undefined,
        copies && ((jpeg) => void copies.frame(jpeg)),
        voiceCopies && ((bytes) => void voiceCopies.chunk(bytes)),
        pictures && ((jpeg) => void pictures(jpeg)),
        cameraOpts?.onFace,
      );
      if (left.signal.aborted) return stopped;
      if (refusal) return { state: 'refused', reason: refusal };
      if (onKnocks && !left.signal.aborted) {
        const path = url.pathname;
        const poll = async () => {
          await onKnocks({
            read: async () => (left.signal.aborted ? null : tab.evaluate(knockDialog, { path })),
            act: async (name, deny) =>
              !left.signal.aborted && (await tab.evaluate(knockDialog, { path, action: { name, deny } })) !== null,
          }).catch(() => {});
          if (!left.signal.aborted) timer = clock.setTimeout(poll, 1000);
        };
        let timer = clock.setTimeout(poll, 0);
        left.signal.addEventListener('abort', () => clock.clearTimeout(timer), { once: true });
      }
      // Who may be shown in the room picture: nobody, until each person allows their own video.
      const allow = pictures ? createRoomAllow() : undefined;
      if (allow) {
        const joinedPage = page;
        allow.onList((ids) => {
          if (!left.signal.aborted) void joinedPage.setRoomAllowed(ids);
        });
      }
      const onChat = cameraOpts?.onChat;
      if (onChat || allow) {
        const read = panelReader(
          tab,
          url.pathname.split('/')[1] ?? '',
          async (lines) => {
            allow?.chat(lines);
            await onChat?.(meetingId, lines);
          },
          true,
        );
        // A failed chat read or store must never interrupt the caption loop.
        const poll = async () => {
          await read(left.signal).catch(() => {});
          if (!left.signal.aborted) timer = clock.setTimeout(poll, 1000);
        };
        let timer = clock.setTimeout(poll, 0);
        left.signal.addEventListener('abort', () => clock.clearTimeout(timer), { once: true });
      }
      if (camera && cameraOpts?.subscribeState) {
        const joinedPage = page;
        unsubscribeState = cameraOpts.subscribeState((state) => {
          if (!left.signal.aborted) void joinedPage.setCameraState(state).catch(() => {});
        });
      }
      // Room sound never holds up or fails a join; it stops while a person has the conversation.
      const bed = await Promise.resolve(roomSound?.resolve()).catch(() => undefined);
      const chat = panelWriter(tab, url.pathname.split('/')[1] ?? '');
      const room = heardBy;
      if (room) {
        const joinedPage = page;
        // A room the page cannot join leaves the meeting on captions.
        const inRoom = await joinedPage.joinLiveKit(room.join).then(
          () => true,
          () => false,
        );
        if (left.signal.aborted) return stopped;
        if (!inRoom) {
          heardBy = undefined;
          await room.close().catch(() => {});
          await joinedPage.leaveLiveKit().catch(() => {});
        }
      }
      // A guest present at admission need not send a join event. An exit or overlay
      // gives no count; the caption loop reports the exit on its next read.
      const initial = await page.read().catch(() => undefined);
      let whole = true;
      const list = { spoke: new Set<string>(), now: [], listed: false };
      const counted = await humanCount(
        page,
        typeof initial === 'object' ? initial.count : undefined,
        (_, complete) => {
          whole = complete;
        },
        list,
      );
      // Somebody without a name yet may be a recorder: the first look counts, once the name shows (PANT-4774).
      // Where the page gives no names at all there is nothing to wait for.
      const initialCount = whole || !list.listed ? counted : undefined;
      if (left.signal.aborted) return stopped;
      const text = mediaFor(
        page,
        voice,
        clock,
        () => close(),
        left.signal,
        chat,
        heardBy ? undefined : stt,
        !heardBy && unavailable,
        initialCount,
        allow,
        camera !== undefined,
      );
      const media: MeetingMedia = heardBy ? liveKitMedia(text, heardBy) : text;
      if (bed !== undefined && !left.signal.aborted) {
        const joinedPage = page;
        const play = (on: boolean) => {
          if (left.signal.aborted) return;
          void (on ? joinedPage.roomSound(bed) : joinedPage.stopRoomSound()).catch(() => {});
        };
        play(true);
        media.pauseRoomSound = (paused) => play(!paused);
      }
      if (keepSound && active) {
        const joinedPage = page;
        active.sound = (heard) => joinedPage.sound(pageSoundReader(clock.now, heard));
      }
      joined = true;
      return { state: 'joined', media };
    } catch (error) {
      if (left.signal.aborted) return stopped;
      const reason = joinFailureOf(error);
      // An unknown cause is logged once, by class and cleaned message, never with the link or page text.
      if (reason === 'provider_error') {
        try {
          onJoinError?.(describeJoinError(error));
        } catch {}
      }
      // Admission is irreversible. Report the broken session to the runner as lost
      // so it never sends a second joiner. The finally block closes this tab.
      if (page?.admitted()) {
        return {
          state: 'joined',
          media: {
            kind: 'text',
            close,
            onState: (notify) => notify('lost'),
            onUtterance() {},
            interrupt() {},
            async speak() {
              throw new Error('Meet session lost');
            },
          },
        };
      }
      return { state: 'failed', reason };
    } finally {
      clock.clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      if (!joined) await close();
    }
  }
  return {
    enter,
    async sound(id: string, heard: (samples: Int16Array, atMs: number) => void) {
      if (active?.id !== id || active.sound === undefined) throw new Error('This meeting hands over no sound');
      return active.sound(heard);
    },
    async leave(id: string, reason?: LeaveReason) {
      if (active?.id === id) await active.close(reason === 'asked_to_end');
      // A service that stopped without warning left this one: its Chrome may still be in there (PANT-4311).
      else if (active === undefined && reason === 'lost' && !(await closeOldChrome(dir)))
        throw new Error('the Chrome of an earlier run is still open');
    },
    async dispose() {
      await active?.close();
    },
  };
}
