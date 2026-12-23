import type { TextSessionTimers } from './text-session.js';

export interface Welcome {
  guests(): number | undefined;
  expected: number;
  name: string;
  lines(): { notice: string; purpose: string };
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
export function welcomeRoom(
  welcome: Welcome,
  timers: TextSessionTimers,
  signal: AbortSignal,
  say: (line: string) => Promise<void>,
) {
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
  return {
    waiting: () => waiting,
    request() {
      if (waiting && count() > 0) {
        start = true;
        check();
      }
    },
    async open() {
      while (!signal.aborted) {
        await until(() => count() > 0);
        if (signal.aborted) return;
        if (!count()) continue;
        const present = count();
        const more = welcome.expected - present;
        const hello = welcome.lines();
        if (more <= 0) {
          await say(`${hello.notice} Are we expecting anyone else? ${hello.purpose}`);
          if (!signal.aborted) welcome.started();
          return;
        }
        const missing = more === 1 ? 'one more person' : `${more} more people`;
        await say(
          `${hello.notice} The invitation lists ${missing}. Are we waiting for anyone? I can wait two minutes, or say "start now".`,
        );
        if (signal.aborted) return;
        welcome.greeted();
        waiting = true;
        await until(() => start || !count() || count() >= welcome.expected, 120_000);
        waiting = false;
        if (signal.aborted) return;
        if (!count()) {
          start = false;
          continue;
        }
        // Guests arriving during the wait missed the disclosure. Use the current
        // recording state in case someone has asked to stop in the meantime.
        const { notice, purpose } = welcome.lines();
        const line = count() > present ? `${notice} ${purpose}`.trim() : purpose;
        if (line) await say(line);
        if (!signal.aborted) welcome.started();
        return;
      }
    },
  };
}
