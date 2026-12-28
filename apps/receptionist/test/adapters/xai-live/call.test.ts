// A phone call on xAI's live voice (PANT-3626), through the same session, speech gate and governor as Gemini
// Live: what the caller hears was checked, a sound cuts the model's own speech and never a fixed line, and a
// call is still limited by what it costs. The xAI side is played by the test.
import { describe, expect, it } from 'vitest';
import type { LiveConnect } from '../../../src/adapters/voice-runtime/gemini-live/session.js';
import { XAI } from '../../support/live-provider.js';
import { liveSafetyRig } from '../../support/live-safety-rig.js';

const audio = (ms: number): string => Buffer.alloc(ms * 48).toString('base64');

async function call() {
  const sent: { type: string; item?: { role?: string } }[] = [];
  let toCardea: (text: string) => void = () => {};
  const connect: LiveConnect = () => ({
    onMessage: (cb) => {
      toCardea = cb;
    },
    onClose: () => {},
    send: (text) => void sent.push(JSON.parse(text)),
    close: () => {},
  });
  const rig = await liveSafetyRig({ played: { provider: XAI, connect } });
  await rig.advance(20);
  const server = (frame: object) => toCardea(JSON.stringify(frame));
  server({ type: 'session.updated' });
  await rig.advance(20);
  const heard = (id: string, transcript: string) =>
    server({ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript });
  const reply = (id: string, words: string, ms: number) => {
    server({ type: 'response.output_audio_transcript.delta', response_id: id, delta: words });
    server({ type: 'response.output_audio.delta', response_id: id, delta: audio(ms) });
    server({
      type: 'response.done',
      response_id: id,
      response: { id },
      usage: { output_audio_seconds: ms / 1000, billable_audio_seconds: ms / 1000 },
    });
  };
  const frames = (event: string) => rig.phone.sent.filter(({ frame }) => frame.event === event).length;
  return { rig, sent, server, heard, reply, frames };
}

describe('a call on the xAI live voice (PANT-3626)', () => {
  it('tells the model the opening line was said, and keeps it whole when the caller makes a sound', async () => {
    const c = await call();
    expect(c.sent.some((f) => f.type === 'session.update')).toBe(true);
    expect(c.sent.some((f) => f.item?.role === 'assistant')).toBe(true);
    c.server({ type: 'input_audio_buffer.speech_started', item_id: 'i1' });
    await c.rig.advance(200);
    expect(c.frames('clearAudio')).toBe(0);
    expect(c.rig.events.filter((e) => e.type === 'barge_in')).toEqual([]);
  });

  it('plays a checked reply, and stops it at once when the caller speaks over it', async () => {
    const c = await call();
    await c.rig.advance(8000);
    const before = c.frames('playAudio');
    c.heard('i1', 'What do you do?');
    c.reply('r1', 'I take calls for Example Studio. What is it about?', 4000);
    await c.rig.advance(1000);
    expect(c.frames('playAudio')).toBeGreaterThan(before);
    c.server({ type: 'input_audio_buffer.speech_started', item_id: 'i2' });
    await c.rig.advance(20);
    expect(c.frames('clearAudio')).toBe(1);
    expect(c.rig.events.some((e) => e.type === 'barge_in')).toBe(true);
    const cut = c.frames('playAudio');
    await c.rig.advance(2000);
    expect(c.frames('playAudio')).toBe(cut);
  });

  it('ends a call that used up its spending limit, though xAI counts no tokens', async () => {
    const c = await call();
    await c.rig.advance(8000);
    c.server({
      type: 'response.done',
      response_id: 'r1',
      response: { id: 'r1', usage: { input_tokens: 0, output_tokens: 0 } },
      usage: { output_audio_seconds: 100_000, billable_audio_seconds: 200_000 },
    });
    await c.rig.advance(3000);
    expect(c.rig.events.some((e) => e.type === 'ended')).toBe(true);
  });
});
