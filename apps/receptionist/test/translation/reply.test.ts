// UI.95: a translated reply is spoken only after the output guard has passed the translated text
// (its second pass); when the guard refuses, the voice cannot speak the language or the translation
// fails, the original reply is spoken and `reply.translated` says why.
import { defaultLimits, type GuardContext, type OutputGuard, type ReplyEvent } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import type { Translator } from '../../src/contracts/index.js';
import { type ReplyTranslationSettings, withReplyTranslation } from '../../src/translation/index.js';
import { BEGIN, callerTurn, eventedHost, scriptedTranslator } from '../support/translation.js';

const ORIGINAL = 'Thanks for calling, I will pass that on.';
const SETTINGS: ReplyTranslationSettings = { translateReplies: true, callerLanguage: 'auto', operatorLanguage: 'en' };

const allow: OutputGuard = () => ({ verdict: 'allow', reason: 'limit_turns' });

function textOf(event: ReplyEvent): string | undefined {
  return event.type === 'reply' ? event.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') : undefined;
}

async function speak(opts: {
  guard?: OutputGuard;
  translator?: Translator;
  voiceSupports?: (language: string) => boolean;
  settings?: Partial<ReplyTranslationSettings>;
  timeoutMs?: number;
}) {
  const { bus, events, host } = eventedHost([ORIGINAL]);
  const guarded: { text: string | undefined; ctx: GuardContext }[] = [];
  const guard: OutputGuard = (event, ctx) => {
    guarded.push({ text: textOf(event), ctx });
    return (opts.guard ?? allow)(event, ctx);
  };
  const wrapped = withReplyTranslation(host, {
    bus,
    settings: { ...SETTINGS, ...opts.settings },
    translatorFor: () =>
      opts.translator ??
      scriptedTranslator((req) => ({ text: `[${req.to}] ${req.text}`, detected: req.to === 'en' ? 'de' : 'en' })),
    guard,
    limits: defaultLimits,
    voiceSupports: opts.voiceSupports ?? (() => true),
    timeoutMs: opts.timeoutMs,
  });
  const conversation = await wrapped.begin(BEGIN);
  const spoken: string[] = [];
  for await (const event of conversation.handler(
    callerTurn(conversation.sessionId, 'Hallo, ist Frau Beispiel zu sprechen?'),
    new AbortController().signal,
  )) {
    const text = textOf(event);
    if (text !== undefined) spoken.push(text);
  }
  const translated = events.filter((e) => e.type === 'reply.translated');
  const heard = events.filter((e) => e.type === 'reply.spoken');
  return { guarded, heard, spoken, translated };
}

describe('translated replies', () => {
  it('translated replies pass the guard twice or fall back', async () => {
    // Allowed: the guard saw the translated text, and that is what was spoken.
    const ok = await speak({});
    expect(ok.guarded.map((g) => g.text)).toEqual([`[de] ${ORIGINAL}`]);
    expect(ok.guarded[0]?.ctx.limits).toBe(defaultLimits);
    expect(ok.spoken).toEqual([`[de] ${ORIGINAL}`]);
    expect(ok.translated.map((e) => e.data)).toEqual([{ turn: 1, language: 'de', spoken: 'translation' }]);
    expect(ok.translated[0]?.untrusted?.text?.text).toBe(`[de] ${ORIGINAL}`);
    // `reply.spoken` keeps the engine's guarded original (the first pass).
    expect(ok.heard.map((e) => e.untrusted?.text?.text)).toEqual([ORIGINAL]);

    // Refused on the second pass: the original is spoken.
    const refused = await speak({ guard: () => ({ verdict: 'refuse', reason: 'limit_turns' }) });
    expect(refused.guarded).toHaveLength(1);
    expect(refused.spoken).toEqual([ORIGINAL]);
    expect(refused.translated.map((e) => e.data)).toEqual([
      { turn: 1, language: 'de', spoken: 'original', fallback: 'guard_refused' },
    ]);
    expect(refused.translated[0]?.untrusted).toBeUndefined();

    // A guard that throws, or answers with something that is not a text reply, refuses too.
    for (const guard of [
      (() => {
        throw new Error('guard failed');
      }) as OutputGuard,
      ((_e, ctx) => ({ type: 'end', sessionId: ctx.sessionId, reason: 'guard' })) as OutputGuard,
    ]) {
      const result = await speak({ guard });
      expect(result.spoken).toEqual([ORIGINAL]);
      expect(result.translated[0]?.data.fallback).toBe('guard_refused');
    }

    // A guard that shortens the translation: the shortened text is spoken.
    const shortened = await speak({
      guard: (_e, ctx) => ({
        type: 'reply',
        reply: { sessionId: ctx.sessionId, parts: [{ type: 'text', text: 'Danke.', origin: 'system_notice' }] },
      }),
    });
    expect(shortened.spoken).toEqual(['Danke.']);
    expect(shortened.translated[0]?.untrusted?.text?.text).toBe('Danke.');

    // The voice cannot speak the language: no translation is asked for and the guard is not run.
    const unsupported = await speak({ voiceSupports: (lang) => lang === 'en' });
    expect(unsupported.guarded).toHaveLength(0);
    expect(unsupported.spoken).toEqual([ORIGINAL]);
    expect(unsupported.translated.map((e) => e.data)).toEqual([
      { turn: 1, language: 'de', spoken: 'original', fallback: 'unsupported_language' },
    ]);

    // The translation fails or never comes back: the original is spoken, unguarded by a second pass.
    let calls = 0;
    const failing = scriptedTranslator((req) => {
      calls += 1;
      if (calls === 1) return { text: `[${req.to}] x`, detected: 'de' };
      return new Promise(() => {});
    });
    const hung = await speak({ translator: failing, timeoutMs: 20 });
    expect(hung.guarded).toHaveLength(0);
    expect(hung.spoken).toEqual([ORIGINAL]);
    expect(hung.translated[0]?.data).toEqual({
      turn: 1,
      language: 'de',
      spoken: 'original',
      fallback: 'translation_failed',
    });

    // The caller's language could not be told: spoken as it is.
    const unknown = await speak({ translator: scriptedTranslator(() => Promise.reject(new Error('down'))) });
    expect(unknown.spoken).toEqual([ORIGINAL]);
    expect(unknown.translated[0]?.data).toEqual({
      turn: 1,
      language: 'und',
      spoken: 'original',
      fallback: 'translation_failed',
    });
  });

  it('a fixed caller language skips detection', async () => {
    const translator = scriptedTranslator((req) => ({ text: `[${req.to}] ${req.text}`, detected: 'en' }));
    const result = await speak({ translator, settings: { callerLanguage: 'fr' } });
    expect(translator.requests.map((r) => r.to)).toEqual(['fr']);
    expect(result.spoken).toEqual([`[fr] ${ORIGINAL}`]);
  });

  it('a caller who speaks the reply language hears the original, with no second guard pass', async () => {
    const translator = scriptedTranslator((req) => ({ text: req.text, detected: 'en' }));
    const result = await speak({ translator });
    expect(result.guarded).toHaveLength(0);
    expect(result.spoken).toEqual([ORIGINAL]);
    expect(result.translated[0]?.data).toEqual({ turn: 1, language: 'en', spoken: 'original' });
  });

  it('off by default: the host is returned as it is', () => {
    const { bus, host } = eventedHost([ORIGINAL]);
    const same = withReplyTranslation(host, {
      bus,
      settings: { ...SETTINGS, translateReplies: false },
      translatorFor: () => scriptedTranslator(),
      guard: allow,
      limits: defaultLimits,
      voiceSupports: () => true,
    });
    expect(same).toBe(host);
  });
});
