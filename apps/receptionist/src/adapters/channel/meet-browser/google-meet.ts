import type { TtsAdapter } from '@cardea/conversation';
import type { Page } from 'playwright-core';
import type { CharacterState } from '../../../character/format.js';
import type {
  JoinRequest,
  JoinResult,
  MeetingAudioMetric,
  MeetingStateSignal,
  MeetingUtterance,
  StreamingStt,
  TextMeetingMedia,
} from '../../../contracts/meeting.js';
import { openAttachedChrome } from './attach.js';
import type { MeetCameraConfig } from './camera.js';
import { meetingEars } from './ears.js';
import type { JoinerClock } from './joiner.js';
import { captionReader, meetPage } from './meet-page.js';
import { createEchoGuard } from './speech.js';

/** The browser one meeting runs in: a launched context, or a Chrome attached to (attach.ts). */
export interface MeetBrowser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

export interface GoogleMeetCameraOptions {
  resolveCamera?: () => Promise<MeetCameraConfig | undefined> | MeetCameraConfig | undefined;
  subscribeState?: (fn: (state: CharacterState) => void) => () => void;
}

type Controls = ReturnType<typeof meetPage>;

export function mediaFor(
  page: Controls,
  voice: TtsAdapter,
  clock: JoinerClock,
  close: () => Promise<void>,
  left: AbortSignal,
  stt?: StreamingStt,
  configured = false,
): TextMeetingMedia {
  const states = new Set<(event: MeetingStateSignal) => void>();
  const listeners = new Set<(line: MeetingUtterance) => void>();
  const read = captionReader();
  const echo = createEchoGuard(clock.now);
  let people: number | undefined;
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
      if (!speaking || speaking.signal.aborted || !mayInterrupt()) return;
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
  async function poll() {
    try {
      const sample = await page.read();
      if (left.aborted) return;
      if (!sample) return emit('ended');
      if (sample.count && sample.count !== people) {
        if (sample.count === 1) emit('alone');
        else if (people !== undefined && sample.count > people) emit('participant_joined');
        people = sample.count;
      }
      ears.captions(read(sample.captions, clock.now()));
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
  return {
    kind: 'text',
    close,
    onState(cb) {
      states.add(cb);
    },
    onUtterance(cb) {
      listeners.add(cb);
    },
    interrupt() {
      speaking?.abort();
      void page.stop().catch(() => {});
    },
    listen(allowed, metric) {
      mayInterrupt = allowed;
      report = metric;
      if (!stt) {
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
        const { audio } = await voice.speak({ text, format, signal: task.signal, timeoutMs: 30000 });
        if (!task.signal.aborted) {
          const started = await page.play(audio);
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

// The existing meeting runner owns the opening line, turn events, takeover and shorter admission limits.
export function googleMeet(
  dir: string,
  resolveVoice: () => Promise<TtsAdapter | undefined>,
  clock: JoinerClock,
  open: (dir: string) => Promise<MeetBrowser> = openAttachedChrome,
  cameraOpts?: GoogleMeetCameraOptions,
  resolveStt?: () => Promise<StreamingStt | undefined>,
) {
  let active: { id: string; close: () => Promise<void> } | undefined;
  const stopped: JoinResult = { state: 'refused', reason: 'not_admitted' };
  async function enter({ target, meetingId, signal, onWaiting }: JoinRequest): Promise<JoinResult> {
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
    if (signal.aborted || active) return stopped;
    const left = new AbortController();
    let page: Controls | undefined;
    let browser: MeetBrowser | undefined;
    let unsubscribeState: (() => void) | undefined;
    let closing: Promise<void> | undefined;
    const close = () => {
      closing ??= (async () => {
        left.abort();
        unsubscribeState?.();
        unsubscribeState = undefined;
        await page?.leave().catch(() => {});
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
      if (!voice) return { state: 'failed', reason: 'provider_error' };
      const camera = await cameraOpts?.resolveCamera?.();
      if (left.signal.aborted) return stopped;
      browser = await open(dir);
      if (left.signal.aborted) {
        await browser.close();
        return stopped;
      }
      const stt = await resolveStt?.().catch(() => undefined);
      if (left.signal.aborted) return stopped;
      page = meetPage(await browser.newPage(), !!stt);
      // Drop invitation query parameters including account selectors and redirect targets.
      const refusal = await page.enter(url.origin + url.pathname, target.displayName, onWaiting, camera);
      if (left.signal.aborted) return stopped;
      if (refusal) return { state: 'refused', reason: refusal };
      joined = true;
      if (camera && cameraOpts?.subscribeState) {
        const joinedPage = page;
        unsubscribeState = cameraOpts.subscribeState((state) => {
          if (!left.signal.aborted) void joinedPage.setCameraState(state).catch(() => {});
        });
      }
      return { state: 'joined', media: mediaFor(page, voice, clock, close, left.signal, stt, !!resolveStt) };
    } catch {
      return left.signal.aborted ? stopped : { state: 'failed', reason: 'provider_error' };
    } finally {
      clock.clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      if (!joined) await close();
    }
  }
  return {
    enter,
    async leave(id: string) {
      if (active?.id === id) await active.close();
    },
    async dispose() {
      await active?.close();
    },
  };
}
