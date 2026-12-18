import type { TtsAdapter } from '@cardea/conversation';
import type { Page } from 'playwright-core';
import type { CharacterState } from '../../../character/format.js';
import type {
  JoinRequest,
  JoinResult,
  MeetingStateSignal,
  MeetingUtterance,
  TextMeetingMedia,
} from '../../../contracts/meeting.js';
import type { LiveChatLine } from '../../../meetings/chat/types.js';
import { openAttachedChrome } from './attach.js';
import type { MeetCameraConfig } from './camera.js';
import { panelReader } from './chat.js';
import type { JoinerClock } from './joiner.js';
import { captionReader, meetPage } from './meet-page.js';
import { createEchoGuard } from './speech.js';

/** The browser one meeting runs in: a launched context, or a Chrome attached to (attach.ts). */
export interface MeetBrowser {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}

export interface GoogleMeetCameraOptions {
  onChat?: (meetingId: string, lines: LiveChatLine[]) => Promise<void>;
  resolveCamera?: () => Promise<MeetCameraConfig | undefined> | MeetCameraConfig | undefined;
  subscribeState?: (fn: (state: CharacterState) => void) => () => void;
}

type Controls = ReturnType<typeof meetPage>;

function mediaFor(
  page: Controls,
  voice: TtsAdapter,
  clock: JoinerClock,
  close: () => Promise<void>,
  left: AbortSignal,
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
      for (const line of read(sample.captions, clock.now())) {
        if (!echo.isEcho(line.text)) for (const cb of listeners) cb(line);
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
    async speak(text) {
      const format = voice.formats[0];
      if (!format || left.aborted) throw new Error('Meet voice unavailable');
      const task = new AbortController();
      speaking = task;
      const end = echo.begin(text);
      try {
        const { audio } = await voice.speak({ text, format, signal: task.signal, timeoutMs: 30000 });
        if (!task.signal.aborted) await page.play(audio);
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
      const tab = await browser.newPage();
      page = meetPage(tab);
      // Drop invitation query parameters including account selectors and redirect targets.
      const refusal = await page.enter(url.origin + url.pathname, target.displayName, onWaiting, camera);
      if (left.signal.aborted) return stopped;
      if (refusal) return { state: 'refused', reason: refusal };
      joined = true;
      const onChat = cameraOpts?.onChat;
      if (onChat) {
        const read = panelReader(tab, url.pathname.split('/')[1] ?? '', (lines) => onChat(meetingId, lines), true);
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
      return { state: 'joined', media: mediaFor(page, voice, clock, close, left.signal) };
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
