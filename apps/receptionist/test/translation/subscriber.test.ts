// UI.92: transcript translation runs after the turn, off the turn path, and publishes one
// `translation.ready` per caller turn and reply, naming the original `seq`.
import { describe, expect, it } from 'vitest';
import { startTranscriptTranslation } from '../../src/translation/index.js';
import { SCOPE_ID } from '../support/record-events.js';
import { BEGIN, callerTurn, eventedHost, gate, scriptedTranslator } from '../support/translation.js';

const SETTINGS = { operatorLanguage: 'en', translateTranscript: true, callerLanguage: 'auto' } as const;
const MODEL_MS = 400;

/** Runs `turns` caller turns; returns the fake-clock time from each turn to its reply. */
async function replyTimes(turns: number, translate: boolean) {
  const replies = Array.from({ length: turns }, (_, i) => `Reply ${i + 1}, how can I help?`);
  const { bus, clock, events, host } = eventedHost(replies);
  // A model that takes MODEL_MS of clock time per translation.
  const translator = scriptedTranslator((req) => {
    clock.advance(MODEL_MS);
    return { text: `EN: ${req.text}`, detected: 'de' };
  });
  const subscriber = startTranscriptTranslation({
    bus,
    scopeId: SCOPE_ID,
    settings: { ...SETTINGS, translateTranscript: translate },
    translatorFor: () => translator,
  });
  const conversation = await host.begin(BEGIN);
  const times: number[] = [];
  for (let i = 0; i < turns; i++) {
    clock.advance(1000);
    const start = clock.now();
    for await (const event of conversation.handler(
      callerTurn(conversation.sessionId, `Guten Tag ${i}`),
      new AbortController().signal,
    )) {
      if (event.type === 'reply') times.push(clock.now() - start);
    }
    // Let any translation of this turn finish before the next, as a slow model would between turns.
    await subscriber.idle();
  }
  await conversation.finish({ by: 'caller_hung_up' });
  return { times, events, subscriber, translator };
}

describe('transcript translation', () => {
  it('translations follow turns and never delay them', async () => {
    const { bus, events, host } = eventedHost(['Hello, who would you like to reach?']);
    const held = gate();
    const translator = scriptedTranslator(async (req) => {
      await held.promise;
      return { text: `EN: ${req.text}`, detected: 'de' };
    });
    const subscriber = startTranscriptTranslation({
      bus,
      scopeId: SCOPE_ID,
      settings: SETTINGS,
      translatorFor: () => translator,
    });
    const conversation = await host.begin(BEGIN);
    const out = [];
    for await (const event of conversation.handler(
      callerTurn(conversation.sessionId, 'Guten Tag'),
      new AbortController().signal,
    )) {
      out.push(event);
    }
    // The turn finished while both translations were still held.
    expect(out.map((e) => e.type)).toEqual(['reply']);
    expect(events.filter((e) => e.type === 'translation.ready')).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(subscriber.stats().pending).toBe(2);

    held.open();
    await subscriber.idle();
    const heard = events.find((e) => e.type === 'turn.heard');
    const spoken = events.find((e) => e.type === 'reply.spoken');
    const ready = events.filter((e) => e.type === 'translation.ready');
    expect(ready).toHaveLength(2);
    expect(ready.map((e) => e.data)).toEqual([
      { ofSeq: heard?.seq, language: 'en' },
      { ofSeq: spoken?.seq, language: 'en' },
    ]);
    expect(ready.map((e) => e.untrusted)).toEqual([
      { text: { text: 'EN: Guten Tag', source: 'translation', truncated: false } },
      { text: { text: 'EN: Hello, who would you like to reach?', source: 'translation', truncated: false } },
    ]);
    // The text is only under `untrusted`; `data` is ids and numbers.
    for (const event of ready) expect(JSON.stringify(event.data)).not.toMatch(/Guten|Hello/);
    for (const event of ready) expect(event.seq).toBeGreaterThan(event.data.ofSeq);
    expect(subscriber.stats()).toEqual({ translated: 2, failed: 0, pending: 0 });
    // The caller's language is detected, the operator's is the target.
    expect(translator.requests.map((r) => [r.to, r.from])).toEqual([
      ['en', undefined],
      ['en', undefined],
    ]);
    subscriber.close();
  });

  it('adds no time to a reply over twenty turns (translation.added_turn_latency_ms)', async () => {
    const off = await replyTimes(20, false);
    const on = await replyTimes(20, true);
    expect(on.times).toHaveLength(20);
    const added = Math.max(...on.times.map((t, i) => t - (off.times[i] ?? 0)));
    // Each reply took as long as with translation off; the translations came after.
    expect(added).toBe(0);
    expect(on.events.filter((e) => e.type === 'translation.ready')).toHaveLength(40);
    expect(off.events.filter((e) => e.type === 'translation.ready')).toHaveLength(0);
    expect(off.translator.requests).toHaveLength(0);
    console.info(`translation.added_turn_latency_ms=${added} over ${on.times.length} turns`);
  });

  it('a fixed caller language is passed as the source of caller turns only', async () => {
    const { bus, events, host } = eventedHost(['Hello']);
    const translator = scriptedTranslator();
    const subscriber = startTranscriptTranslation({
      bus,
      scopeId: SCOPE_ID,
      settings: { ...SETTINGS, callerLanguage: 'de' },
      translatorFor: () => translator,
    });
    const conversation = await host.begin(BEGIN);
    for await (const _ of conversation.handler(
      callerTurn(conversation.sessionId, 'Hallo'),
      new AbortController().signal,
    )) {
      // drain
    }
    await subscriber.idle();
    expect(translator.requests.map((r) => r.from)).toEqual(['de', undefined]);
    expect(events.filter((e) => e.type === 'translation.ready')).toHaveLength(2);
  });

  it('a line already in the operator language gets no translation', async () => {
    const { bus, events, host } = eventedHost(['Hello']);
    const subscriber = startTranscriptTranslation({
      bus,
      scopeId: SCOPE_ID,
      settings: SETTINGS,
      translatorFor: () => scriptedTranslator((req) => ({ text: req.text, detected: 'en' })),
    });
    const conversation = await host.begin(BEGIN);
    for await (const _ of conversation.handler(
      callerTurn(conversation.sessionId, 'Hi there'),
      new AbortController().signal,
    )) {
      // drain
    }
    await subscriber.idle();
    expect(events.filter((e) => e.type === 'translation.ready')).toHaveLength(0);
    expect(subscriber.stats()).toEqual({ translated: 0, failed: 0, pending: 0 });
  });
});
