// One event stream per receptionist for the whole tab (PANT-3650). Several screens listen to the same receptionist at
// once (the alerts, the meetings, the inbox, the calls), the server allows few streams per sign-in, and a browser
// allows six connections to one address over all its tabs. So the screens of a tab share one.
//
// A screen that starts listening later first gets what the shared connection already brought for the conversations
// still going on, as a connection of its own would. A stream narrowed to one conversation is not shared.
import type { OpenStream } from '../app/services';
import type { EventStreamHandle, StreamEvent } from './events';

/** The most events kept for a screen that starts listening later. */
const KEEP = 2000;

type Options = Parameters<OpenStream>[0];

export function shareStreams(open: OpenStream): OpenStream {
  interface Shared {
    /** Screens that hold the stream; one still catching up is no listener yet. */
    held: number;
    listeners: Set<Options>;
    kept: StreamEvent[];
    handle?: EventStreamHandle;
  }
  const bySlug = new Map<string, Shared>();

  const start = (slug: string, shared: Shared) => {
    if (shared.handle !== undefined) return;
    shared.handle = open({
      slug,
      onEvent(event) {
        if (event.type === 'session.ended') {
          shared.kept = shared.kept.filter((one) => one.sessionId !== event.sessionId);
        } else if (event.sessionId !== '' && !shared.kept.some((one) => one.seq === event.seq)) {
          shared.kept = [...shared.kept, event].slice(-KEEP);
        }
        for (const listener of [...shared.listeners]) listener.onEvent(event);
      },
      onReset() {
        for (const listener of [...shared.listeners]) listener.onReset?.();
      },
      onUnauthorized() {
        for (const listener of [...shared.listeners]) listener.onUnauthorized?.();
      },
    });
  };

  return (options) => {
    if (options.session !== undefined || options.lastSeq !== undefined) return open(options);
    const { slug } = options;
    const shared = bySlug.get(slug) ?? { held: 0, listeners: new Set<Options>(), kept: [] };
    bySlug.set(slug, shared);
    shared.held += 1;
    let closed = false;
    if (shared.kept.length === 0) shared.listeners.add(options);
    else
      queueMicrotask(() => {
        if (closed) return;
        for (const event of shared.kept) options.onEvent(event);
        shared.listeners.add(options);
      });
    start(slug, shared);
    return {
      close() {
        if (closed) return;
        closed = true;
        shared.held -= 1;
        shared.listeners.delete(options);
        // The next screen usually opens in the same moment the last one closes.
        queueMicrotask(() => {
          if (shared.held > 0 || bySlug.get(slug) !== shared) return;
          shared.handle?.close();
          bySlug.delete(slug);
        });
      },
    };
  };
}
