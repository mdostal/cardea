// Transcript translation for the operator (ui-translation, D48). A bus subscriber: for each
// `turn.heard` and `reply.spoken` of one receptionist it schedules a translation after the event
// has been delivered, off the turn path, and publishes `translation.ready` naming the original
// `seq`. The listener itself only queues work, so it cannot delay a turn; a failure, a timeout or
// a spent budget publishes nothing, is counted, and changes nothing else.
import type { Translator } from '../contracts/index.js';
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import { type ConversationEvent, type SessionRef, untrustedText } from '../events/types.js';

/** The settings the subscriber reads: the operator's language, the switch and the caller's language. */
export interface TranscriptTranslationSettings {
  operatorLanguage: string;
  translateTranscript: boolean;
  callerLanguage: 'auto' | string;
}

export interface TimerPort {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface TranslationSubscriberDeps {
  bus: ConversationEventBus;
  scopeId: string;
  settings: TranscriptTranslationSettings;
  /** A translator for one conversation (its budget is that conversation's). Called once per session. */
  translatorFor(session: { sessionId: string }): Translator;
  /** The subscriber's own deadline per translation, on top of the adapter's. */
  timeoutMs?: number;
  timers?: TimerPort;
}

export interface TranslationStats {
  /** `translation.ready` events published. */
  translated: number;
  /** Translations that failed, timed out or were refused: nothing was published for them. */
  failed: number;
  /** Translations in flight. */
  pending: number;
}

export interface TranslationSubscriber {
  stats(): TranslationStats;
  /** Resolves when every translation scheduled so far has settled. For tests and shutdown. */
  idle(): Promise<void>;
  /** Unsubscribes and cancels the translations in flight. */
  close(): void;
}

export const TRANSLATION_TIMEOUT_MS = 10_000;

const DEFAULT_TIMERS: TimerPort = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Subscribes to one receptionist's events. With `translateTranscript` off it subscribes to nothing. */
export function startTranscriptTranslation(deps: TranslationSubscriberDeps): TranslationSubscriber {
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const timeoutMs = deps.timeoutMs ?? TRANSLATION_TIMEOUT_MS;
  const { operatorLanguage, callerLanguage } = deps.settings;
  const counters = { translated: 0, failed: 0 };
  const inFlight = new Set<Promise<void>>();
  const aborts = new Set<AbortController>();
  const translators = new Map<string, Translator>();
  let closed = false;

  const translatorOf = (sessionId: string): Translator => {
    let translator = translators.get(sessionId);
    if (!translator) {
      translator = deps.translatorFor({ sessionId });
      translators.set(sessionId, translator);
    }
    return translator;
  };

  async function translate(event: ConversationEvent, text: string, from: string | undefined): Promise<void> {
    if (closed) return;
    const ref: SessionRef = { scopeId: event.scopeId, sessionId: event.sessionId, channel: event.channel };
    const controller = new AbortController();
    aborts.add(controller);
    let timer: unknown;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = timers.setTimeout(() => {
          controller.abort();
          reject(new Error('translation timed out'));
        }, timeoutMs);
      });
      const result = await Promise.race([
        translatorOf(event.sessionId).translate({ text, to: operatorLanguage, from, signal: controller.signal }),
        deadline,
      ]);
      // Already in the operator's language: nothing to show under the line.
      if (result.detected === operatorLanguage) return;
      const published = emitSafely(deps.bus, {
        ...ref,
        type: 'translation.ready',
        data: { ofSeq: event.seq, language: operatorLanguage },
        untrusted: { text: untrustedText(result.text, 'translation') },
      });
      if (published) counters.translated += 1;
      else counters.failed += 1;
    } catch {
      counters.failed += 1;
    } finally {
      timers.clearTimeout(timer);
      aborts.delete(controller);
    }
  }

  const schedule = (event: ConversationEvent, text: string, from: string | undefined) => {
    // Deferred to a later task, so the publishing turn has moved on before any translation work starts.
    const work = new Promise<void>((resolve) => timers.setTimeout(resolve, 0)).then(() => translate(event, text, from));
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work));
  };

  const unsubscribe = deps.settings.translateTranscript
    ? deps.bus.subscribe({ scopeId: deps.scopeId }, (event) => {
        if (event.type === 'session.ended') {
          translators.delete(event.sessionId);
          return;
        }
        if (event.type !== 'turn.heard' && event.type !== 'reply.spoken') return;
        const text = event.untrusted?.text?.text ?? '';
        if (text.trim() === '') return;
        const from = event.type === 'turn.heard' && callerLanguage !== 'auto' ? callerLanguage : undefined;
        schedule(event, text, from);
      })
    : () => {};

  return {
    stats: () => ({ ...counters, pending: inFlight.size }),
    async idle() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
    close() {
      closed = true;
      unsubscribe();
      for (const controller of aborts) controller.abort();
      translators.clear();
    },
  };
}
