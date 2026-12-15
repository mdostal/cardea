// S10.09 (PANT-2685): operator pronunciation hints are applied strictly at the TTS input boundary,
// leaving stored transcripts and LLM context with the normal spelling.
import type { SpeechRequest, TtsAdapter } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { startTextSession } from '../../src/meetings/text-session.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { protectedBlockOf } from '../../src/settings/protected.js';
import { parseSettingsDocument, pronunciationsOf } from '../../src/settings/schema.js';
import { applyPronunciations, wrapTtsWithPronunciations } from '../../src/speech/pronunciation.js';
import { meetingClock, settle } from '../meetings/rig.js';
import { createScriptedConversation } from '../support/scripted-conversation.js';
import { scriptedTextMedia } from '../support/scripted-joiner.js';

describe('speech pronunciation hints (S10.09)', () => {
  it('replaces configured names on word boundaries, longest-first, preserving case', () => {
    const map = {
      AcmeCo: 'Ack-mee Koh',
      'AcmeCo Labs': 'Ack-mee Koh Labz',
    };

    expect(applyPronunciations('Welcome to AcmeCo, how can I help?', map)).toBe(
      'Welcome to Ack-mee Koh, how can I help?',
    );
    expect(applyPronunciations('Visit AcmeCo Labs today.', map)).toBe('Visit Ack-mee Koh Labz today.');
    // Partial words are not corrupted.
    expect(applyPronunciations('SuperAcmeCoCorp and AcmeCorporation stay intact.', map)).toBe(
      'SuperAcmeCoCorp and AcmeCorporation stay intact.',
    );
    // Case preservation.
    expect(applyPronunciations('ACMECO and acmeco and AcmeCo.', map)).toBe(
      'ACK-MEE KOH and ack-mee koh and Ack-mee Koh.',
    );
  });

  it('replaces in a single pass so replacement output is never re-replaced', () => {
    const map = {
      Alpha: 'Beta',
      Beta: 'Gamma',
    };
    expect(applyPronunciations('Alpha and Beta', map)).toBe('Beta and Gamma');
  });

  it('wraps a TtsAdapter so only the TTS input receives the respelling', async () => {
    const received: SpeechRequest[] = [];
    const inner: TtsAdapter = {
      id: 'tts.fake',
      formats: ['mp3'],
      maxChars: 500,
      async speak(req) {
        received.push(req);
        return { audio: new Uint8Array([0xff, 0xfb]), format: 'mp3' };
      },
    };

    const wrapped = wrapTtsWithPronunciations(inner, { AcmeCo: 'Ack-mee Koh' });
    const req: SpeechRequest = {
      text: 'Thanks for calling AcmeCo.',
      format: 'mp3',
      timeoutMs: 5_000,
      signal: new AbortController().signal,
    };

    await wrapped.speak(req);
    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe('Thanks for calling Ack-mee Koh.');
    // Caller's request object is untouched.
    expect(req.text).toBe('Thanks for calling AcmeCo.');
  });

  it('applies hints at media.speak while keeping normal spelling in transcripts and LLM context', async () => {
    const clock = meetingClock();
    const media = scriptedTextMedia();
    const transcript: string[] = [];
    const llmContext: string[] = [];

    const base = createScriptedConversation((history) => {
      const last = history.at(-1);
      if (last) llmContext.push(last.text);
      const reply = 'AcmeCo can help with that right away.';
      transcript.push(reply);
      return { say: reply };
    }, 'sess-pronunciation-1');

    const conversation = { ...base, openingLine: 'Hello from AcmeCo.' };
    const session = startTextSession({
      media,
      conversation,
      contact: { contactId: 'meeting:c1', assurance: 'claimed' },
      timers: clock,
      pronunciations: { AcmeCo: 'Ack-mee Koh' },
    });

    await session.announced;
    media.hear('Hi, is this AcmeCo?');
    await settle();
    await session.end({ by: 'caller_hung_up' });

    expect(media.spoken).toEqual(['Hello from Ack-mee Koh.', 'Ack-mee Koh can help with that right away.']);
    expect(transcript).toEqual(['AcmeCo can help with that right away.']);
    expect(llmContext).toEqual(['Hi, is this AcmeCo?']);
  });

  it('validates speech.pronunciations in the settings schema and marks it protected (D41)', () => {
    const base = defaultSettings();
    const parsed = parseSettingsDocument({
      ...base,
      speech: { pronunciations: { AcmeCo: 'Ack-mee Koh' } },
    });
    expect(pronunciationsOf(parsed)).toEqual({ AcmeCo: 'Ack-mee Koh' });
    expect(protectedBlockOf('speech.pronunciations.set')).toBe('speech');
    expect(protectedBlockOf('speech.pronunciations.remove')).toBe('speech');
  });
});
