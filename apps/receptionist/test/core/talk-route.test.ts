// PANT-3532: where a voice conversation of the Talk page is held, so the chosen voice is the voice heard.
import { expect, it } from 'vitest';
import type { CharacterVoice } from '../../src/character/format.js';
import { type TalkRouteDeps, talkVoiceRoute } from '../../src/core/talk-route.js';

const at = 'studio' as never;
function deps(over: {
  pair?: { provider: string; ownServer: boolean } | false;
  google?: boolean;
  speaks?: (voice: CharacterVoice) => boolean;
  stored?: CharacterVoice;
}): TalkRouteDeps {
  return {
    pairRuns: () => over.pair !== undefined && over.pair !== false,
    pairSpeech: async () => (over.pair || undefined) as Awaited<ReturnType<TalkRouteDeps['pairSpeech']>>,
    google: {
      ready: async () => over.google ?? false,
      speaks: async (_slug, voice) => (over.speaks ?? (() => true))(voice),
    },
    storedVoice: async () => over.stored,
  };
}
const openai = { provider: 'openai', ownServer: false };
const puck = { provider: 'tts.google', voice: 'Puck' };
const nova = { provider: 'tts.openai', voice: 'nova' };

it('without a local pair everything goes over the Google key, and a tried voice it cannot say is refused', async () => {
  expect(await talkVoiceRoute(deps({ google: true }), at)).toBe('google');
  expect(await talkVoiceRoute(deps({ google: true }), at, puck)).toBe('google');
  expect(await talkVoiceRoute(deps({ google: true, speaks: () => false }), at, nova)).toBeUndefined();
  expect(await talkVoiceRoute(deps({}), at)).toBeUndefined();
});

it('the local pair speaks the voices its provider has', async () => {
  expect(await talkVoiceRoute(deps({ pair: openai, google: true }), at)).toBe('pair');
  expect(await talkVoiceRoute(deps({ pair: openai, google: true, stored: nova }), at)).toBe('pair');
  expect(await talkVoiceRoute(deps({ pair: openai, google: true, stored: puck }), at)).toBe('google');
  expect(await talkVoiceRoute(deps({ pair: openai, google: true }), at, puck)).toBe('google');
});

it('a voice being tried is never swapped for another; a stored one falls back to the pair', async () => {
  expect(await talkVoiceRoute(deps({ pair: openai }), at, puck)).toBeUndefined();
  expect(await talkVoiceRoute(deps({ pair: openai, stored: puck }), at)).toBe('pair');
});

it('never leaves a speech server of your own for a cloud service', async () => {
  const own = { provider: 'openai', ownServer: true };
  expect(await talkVoiceRoute(deps({ pair: own, google: true, stored: puck }), at)).toBe('pair');
  expect(await talkVoiceRoute(deps({ pair: own, google: true, stored: { ...nova, instructions: 'Slow.' } }), at)).toBe(
    'pair',
  );
});
