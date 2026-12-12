// UI.94: a translation that throws, times out or runs out of budget publishes nothing, is counted,
// and leaves the turns and every other event exactly as they are without it.
import { describe, expect, it } from 'vitest';
import { createLlmTranslator } from '../../src/adapters/translation/llm/adapter.js';
import { startTranscriptTranslation } from '../../src/translation/index.js';
import { SCOPE_ID } from '../support/record-events.js';
import { BEGIN, callerTurn, capturingLlm, eventedHost, scriptedTranslator } from '../support/translation.js';

const REPLIES = ['Thanks for calling.', 'I will pass that on.'];

async function run(
  translator: Parameters<typeof startTranscriptTranslation>[0]['translatorFor'] | undefined,
  timeoutMs?: number,
) {
  const { bus, events, host } = eventedHost(REPLIES);
  const subscriber = translator
    ? startTranscriptTranslation({
        bus,
        scopeId: SCOPE_ID,
        settings: { operatorLanguage: 'en', translateTranscript: true, callerLanguage: 'auto' },
        translatorFor: translator,
        timeoutMs,
      })
    : undefined;
  const conversation = await host.begin(BEGIN);
  const replies: string[] = [];
  for (const words of ['Hallo, ist Frau Beispiel da?', 'Bitte um Rückruf.']) {
    for await (const event of conversation.handler(
      callerTurn(conversation.sessionId, words),
      new AbortController().signal,
    )) {
      if (event.type === 'reply')
        replies.push(event.reply.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
    }
  }
  await subscriber?.idle();
  // Drop wall-clock fields so runs compare on content.
  const shape = events
    .filter((e) => e.type !== 'translation.ready')
    .map((e) => ({ type: e.type, seq: e.seq, data: e.data, text: e.untrusted?.text?.text }));
  return { events, replies, shape, stats: subscriber?.stats() };
}

describe('translation failures', () => {
  it('a failed translation costs nothing', async () => {
    const baseline = await run(undefined);

    const failures = {
      throws: () => scriptedTranslator(() => Promise.reject(new Error('model down'))),
      hangs: () => scriptedTranslator(() => new Promise(() => {})),
      modelError: () => createLlmTranslator({ llm: capturingLlm(() => ({ nope: true })) }),
      budget: () => createLlmTranslator({ llm: capturingLlm(() => ({ text: 'x' })), limits: { maxCalls: 0 } }),
    };
    for (const [name, make] of Object.entries(failures)) {
      const result = await run(() => make(), 20);
      expect(
        result.events.filter((e) => e.type === 'translation.ready'),
        name,
      ).toHaveLength(0);
      expect(result.stats, name).toEqual({ translated: 0, failed: 4, pending: 0 });
      expect(result.replies, name).toEqual(baseline.replies);
      expect(result.shape, name).toEqual(baseline.shape);
    }
  });

  it('one failure does not stop the next line being translated', async () => {
    let n = 0;
    const result = await run(() =>
      scriptedTranslator((req) => {
        n += 1;
        if (n === 1) throw new Error('first one fails');
        return { text: `[${req.to}] ${req.text}`, detected: 'de' };
      }),
    );
    expect(result.stats).toEqual({ translated: 3, failed: 1, pending: 0 });
  });

  it('close cancels translations in flight and publishes nothing after', async () => {
    const { bus, events, host } = eventedHost(REPLIES);
    const signals: AbortSignal[] = [];
    const subscriber = startTranscriptTranslation({
      bus,
      scopeId: SCOPE_ID,
      settings: { operatorLanguage: 'en', translateTranscript: true, callerLanguage: 'auto' },
      translatorFor: () =>
        scriptedTranslator(
          (req) =>
            new Promise((_, reject) => {
              signals.push(req.signal);
              req.signal.addEventListener('abort', () => reject(new Error('aborted')));
            }),
        ),
    });
    const conversation = await host.begin(BEGIN);
    for await (const _ of conversation.handler(
      callerTurn(conversation.sessionId, 'Hallo'),
      new AbortController().signal,
    )) {
      // drain
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    subscriber.close();
    await subscriber.idle();
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(events.filter((e) => e.type === 'translation.ready')).toHaveLength(0);
  });
});
