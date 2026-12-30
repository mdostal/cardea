import type { ContactRef } from '@cardea/conversation';
import type { LiveConversation } from '../contracts/channel.js';
import type { TextMeetingMedia } from '../contracts/meeting.js';
import { detectStopRequest } from '../recording/stop-detector.js';
import { asksToLeave } from './behaviour/leave-phrase.js';
import type { TextSessionTimers } from './text-session.js';
import { LineRefused, type LineRight } from './voice-gate.js';

export interface Welcome {
  guests(): number | undefined;
  expected: number;
  name: string;
  lines(): { notice: string; purpose: string };
  /** It may ask who else is coming; only listening, it says what it is and nothing more (PANT-4301). */
  asks?(): boolean;
  greeted(): void;
  started(): void;
}

export function asksToStart(text: string, name: string): boolean {
  const words = text
    .toLowerCase()
    .trim()
    .replace(/[.!?]+$/, '');
  const prefix = name.toLowerCase();
  const request =
    words.startsWith(`${prefix} `) || words.startsWith(`${prefix},`)
      ? words.slice(prefix.length).replace(/^[, ]+/, '')
      : words;
  return /^(?:please |let['’]s |we can |you can |can we |go ahead and )?(?:start|begin|get started|go ahead)(?: now| the meeting| please)?$|^(?:everyone(?:'s| is) here|that['’]s everyone|no one else|nobody else|just us|just me)$/.test(
    request,
  );
}

/** Poll the current count, including people already present at admission. Never infer a count from joins. */
export async function welcomeRoom(
  welcome: Welcome,
  timers: TextSessionTimers,
  stop: AbortSignal,
  media: Pick<TextMeetingMedia, 'onUtterance'>,
  conversation: LiveConversation,
  contact: ContactRef,
  say: (line: string, right?: LineRight) => Promise<void>,
) {
  const ended = new AbortController();
  const signal = AbortSignal.any([stop, conversation.signal, ended.signal]);
  let start = false;
  let check = () => {};
  let waiting = false;
  function until(ready: () => boolean, timeout?: number) {
    return new Promise<void>((resolve) => {
      const done = () => {
        timers.clearInterval(poll);
        if (deadline !== undefined) timers.clearInterval(deadline);
        signal.removeEventListener('abort', done);
        check = () => {};
        resolve();
      };
      check = () => {
        if (ready()) done();
      };
      const poll = timers.setInterval(check, 200);
      const deadline = timeout === undefined ? undefined : timers.setInterval(done, timeout);
      signal.addEventListener('abort', done, { once: true });
      if (signal.aborted) done();
      else check();
    });
  }
  const count = () => welcome.guests() ?? 0;
  // During the wait only a start request or a safety control has an effect.
  // Run stop and leave through the same recording and leave policies as a turn.
  let controls = Promise.resolve();
  media.onUtterance(({ kind, text, speaker }) => {
    if (!waiting || signal.aborted || kind === 'chat' || !count()) return;
    if (asksToStart(text, welcome.name)) {
      start = true;
      check();
      return;
    }
    if (!detectStopRequest(text) && !asksToLeave(text, { receptionistName: welcome.name, group: true })) return;
    controls = controls
      .then(async () => {
        if (signal.aborted) return;
        if (speaker !== undefined) conversation.noteSpeaker?.(speaker);
        for await (const event of conversation.handler(
          {
            sessionId: conversation.sessionId,
            contact,
            modality: 'text',
            parts: [{ type: 'text', text, origin: 'party' }],
          },
          signal,
        )) {
          if (event.type === 'reply')
            await say(event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''), 'required');
          if (event.type === 'end') ended.abort();
        }
      })
      .catch(() => ended.abort());
  });
  while (!signal.aborted) {
    await until(() => count() > 0);
    if (signal.aborted) return false;
    if (!count()) continue;
    const present = count();
    const more = welcome.expected - present;
    const hello = welcome.lines();
    if (welcome.asks?.() === false) {
      await say(`${hello.notice} ${hello.purpose}`.trim(), 'required');
      if (!signal.aborted) welcome.started();
      return !signal.aborted;
    }
    if (more <= 0) {
      await say(`${hello.notice} Are we expecting anyone else? ${hello.purpose}`, 'required');
      if (!signal.aborted) welcome.started();
      return !signal.aborted;
    }
    const missing = more === 1 ? 'one more person' : `${more} more people`;
    await say(
      `${hello.notice} The invitation lists ${missing}. Are we waiting for anyone? I can wait two minutes, or say "start now".`,
      'required',
    );
    if (signal.aborted) return false;
    welcome.greeted();
    waiting = true;
    // Told to only listen, it waits for nobody: what is said from now on is written down.
    const listens = () => welcome.asks?.() === false;
    await until(() => start || !count() || count() >= welcome.expected || listens(), 120_000);
    waiting = false;
    await controls;
    if (signal.aborted) return false;
    if (!count()) {
      start = false;
      continue;
    }
    // Guests arriving during the wait missed the disclosure. Use the current
    // recording state in case someone has asked to stop in the meantime.
    const { notice, purpose } = welcome.lines();
    if (count() > present) await say(`${notice} ${purpose}`.trim(), 'required');
    else if (purpose && !listens())
      await say(purpose).catch((error: unknown) => {
        if (!(error instanceof LineRefused)) throw error;
      });
    if (!signal.aborted) welcome.started();
    return !signal.aborted;
  }
  return false;
}
