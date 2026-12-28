// Translated replies for the caller (ui-translation, D48). A host decorator, applied outside the
// event decorator (`withReplyTranslation(composeEvents(...).host, deps)`), so `reply.spoken` keeps
// the original guarded reply and `reply.translated` records what was actually spoken.
//
// The engine has already guarded the reply. A translation is model output on text the caller
// influenced, so it passes the `OutputGuard` a second time before it is spoken (D38). When the voice
// cannot speak the caller's language, the translation fails or times out, or the guard does not
// allow it, the original reply is spoken. Off by default; when on, it adds one model call per reply.
import type { ContactRef, ConversationLimits, OutputGuard, ReplyEvent, Turn } from '@cardea/conversation';
import type { LiveConversation, Translator } from '../contracts/index.js';
import { type ConversationEventBus, emitSafely } from '../events/bus.js';
import type { EventingHost } from '../events/instrument.js';
import { type EventData, untrustedText } from '../events/types.js';
import { type TimerPort, TRANSLATION_TIMEOUT_MS } from './subscriber.js';

export interface ReplyTranslationSettings {
  translateReplies: boolean;
  /** The caller's language, or `auto` for the one the model detects in the caller's words. */
  callerLanguage: 'auto' | string;
  /** The language detection translates the caller's words into (the operator's). */
  operatorLanguage: string;
}

export interface ReplyTranslationDeps {
  bus: ConversationEventBus;
  settings: ReplyTranslationSettings;
  /** A translator for one conversation (its budget is that conversation's). */
  translatorFor(session: { sessionId: string }): Translator;
  /** The same guard the engine runs on every reply. */
  guard: OutputGuard;
  limits: Readonly<ConversationLimits>;
  /** Whether the voice runtime can speak a language. */
  voiceSupports(language: string): boolean;
  timeoutMs?: number;
  timers?: TimerPort;
}

/** The language code used when the caller's language could not be told. */
export const UNDETERMINED = 'und';

type Fallback = NonNullable<EventData<'reply.translated'>['fallback']>;

const DEFAULT_TIMERS: TimerPort = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const textOf = (event: ReplyEvent & { type: 'reply' }): string | undefined =>
  event.reply.parts.every((part) => part.type === 'text')
    ? event.reply.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
    : undefined;

const replyOf = (sessionId: string, text: string): ReplyEvent & { type: 'reply' } => ({
  type: 'reply',
  reply: { sessionId, parts: [{ type: 'text', text, origin: 'system_notice' }] },
});

/** Returns `host` unchanged when `translateReplies` is off. */
export function withReplyTranslation(host: EventingHost, deps: ReplyTranslationDeps): EventingHost {
  if (!deps.settings.translateReplies) return host;
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const timeoutMs = deps.timeoutMs ?? TRANSLATION_TIMEOUT_MS;

  /** Runs `translate` under the decorator's own deadline and the turn's signal. */
  async function bounded(translator: Translator, text: string, to: string, signal: AbortSignal) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    let timer: unknown;
    try {
      return await Promise.race([
        translator.translate({ text, to, signal: controller.signal }),
        new Promise<never>((_, reject) => {
          timer = timers.setTimeout(() => {
            controller.abort();
            reject(new Error('translation timed out'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      timers.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }

  return {
    async begin(init) {
      const inner = await host.begin(init);
      const contact: ContactRef = init.contact;
      const translator = deps.translatorFor({ sessionId: inner.sessionId });
      const fixed = deps.settings.callerLanguage === 'auto' ? undefined : deps.settings.callerLanguage;
      let detected: string | undefined;
      let turns = 0;

      /** The caller's language: the setting, or the one detected in this turn's words (kept once known). */
      const callerLanguage = async (turn: Turn, signal: AbortSignal): Promise<string | undefined> => {
        if (fixed) return fixed;
        if (detected) return detected;
        const words = turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
        if (words.trim() === '') return undefined;
        try {
          const result = await bounded(translator, words, deps.settings.operatorLanguage, signal);
          detected = result.detected;
        } catch {
          // Unknown: the reply is spoken as it is.
        }
        return detected;
      };

      async function speak(
        event: ReplyEvent & { type: 'reply' },
        turn: number,
        language: string | undefined,
        signal: AbortSignal,
      ): Promise<ReplyEvent> {
        const original = textOf(event);
        const record = (spoken: 'translation' | 'original', lang: string, fallback?: Fallback, text?: string): void => {
          const ref = deps.bus.session(inner.sessionId);
          if (!ref) return;
          emitSafely(deps.bus, {
            ...ref,
            type: 'reply.translated',
            data: { turn, language: lang, spoken, ...(fallback ? { fallback } : {}) },
            untrusted: text === undefined ? undefined : { text: untrustedText(text, 'translation') },
          });
        };
        if (original === undefined || original.trim() === '') return event;
        if (!language) {
          record('original', UNDETERMINED, 'translation_failed');
          return event;
        }
        if (!deps.voiceSupports(language)) {
          record('original', language, 'unsupported_language');
          return event;
        }
        let translated: string;
        try {
          const result = await bounded(translator, original, language, signal);
          // Already in the caller's language: nothing to translate.
          if (result.detected === language) {
            record('original', language);
            return event;
          }
          translated = result.text;
        } catch {
          record('original', language, 'translation_failed');
          return event;
        }
        // The second pass of the guard, on the text that would be spoken.
        try {
          const verdict = deps.guard(replyOf(inner.sessionId, translated), {
            sessionId: inner.sessionId,
            contact,
            limits: deps.limits,
          });
          if ('verdict' in verdict) {
            if (verdict.verdict !== 'allow') {
              record('original', language, 'guard_refused');
              return event;
            }
          } else {
            const replaced = verdict.type === 'reply' ? textOf(verdict) : undefined;
            if (replaced === undefined) {
              record('original', language, 'guard_refused');
              return event;
            }
            translated = replaced;
          }
        } catch {
          record('original', language, 'guard_refused');
          return event;
        }
        record('translation', language, undefined, translated);
        return replyOf(inner.sessionId, translated);
      }

      async function* handler(turn: Turn, signal: AbortSignal): AsyncIterable<ReplyEvent> {
        const index = ++turns;
        // Detection starts with the turn, beside the engine's own model call.
        const language = callerLanguage(turn, signal);
        for await (const event of inner.handler(turn, signal)) {
          // Partial replies are in the original language; the whole reply follows, translated.
          if (event.type === 'partial') continue;
          if (event.type === 'reply') yield await speak(event, index, await language, signal);
          else yield event;
        }
      }

      const conversation: LiveConversation = {
        get sessionId() {
          return inner.sessionId;
        },
        get signal() {
          return inner.signal;
        },
        handler,
        tick: () => inner.tick(),
        outcome: () => inner.outcome(),
        noteInterrupted: (heardText) => inner.noteInterrupted?.(heardText),
        noteActivity: () => inner.noteActivity?.(),
        finish: (how) => inner.finish(how),
      };
      return conversation;
    },
  };
}
