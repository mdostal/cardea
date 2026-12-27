// The xAI live wire (PANT-3626): the frames it builds and the events it reads, from frames xAI sent on
// 2026-12-26 with an invented caller.
import { describe, expect, it } from 'vitest';
import type { LiveFrames } from '../../../src/adapters/voice-runtime/gemini-live/wire.js';
import { createXaiLiveWire, xaiUsageOf } from '../../../src/adapters/voice-runtime/xai-live/wire.js';

const wire = () => createXaiLiveWire({ apiKey: 'fake-key-not-real', model: 'grok voice' });
const json = (frames: LiveFrames) =>
  (typeof frames === 'string' ? [frames] : [...(frames ?? [])]).map((frame) => JSON.parse(frame));

describe('the xAI live wire (PANT-3626)', () => {
  it('names the model in the address and the key only in the header', () => {
    expect(wire().url).toBe('wss://api.x.ai/v1/realtime?model=grok%20voice');
    expect(wire().headers).toEqual({ authorization: 'Bearer fake-key-not-real' });
  });

  it('sets a session up with the rules, the voice and Cardea’s own functions only', () => {
    const fn = { name: 'take_message' as const, description: 'Note it', parameters: { type: 'object' } };
    const [frame] = json(wire().setup({ instructions: 'Rules', voice: 'Ara', functions: [fn], textOut: false }));
    expect(frame.type).toBe('session.update');
    expect(frame.session).toMatchObject({ voice: 'Ara', instructions: 'Rules' });
    expect(frame.session.tools).toEqual([{ type: 'function', ...fn }]);
    expect(frame.session.audio.input.format).toEqual({ type: 'audio/pcm', rate: 16000 });
    expect(frame.session.audio.output.format).toEqual({ type: 'audio/pcm', rate: 24000 });
  });

  it('gives a line said outside the model, the history and a notice their own roles, with no answer asked for', () => {
    expect(json(wire().said('Hello.'))[0].item).toEqual({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: 'Hello.' }],
    });
    const history = json(
      wire().history([
        { role: 'model', text: 'Who is calling?' },
        { role: 'user', text: 'Sam.' },
        { role: 'user', text: '  ' },
      ]),
    );
    expect(history.map((frame) => [frame.type, frame.item.role])).toEqual([
      ['conversation.item.create', 'assistant'],
      ['conversation.item.create', 'user'],
    ]);
    expect(wire().history([])).toBeUndefined();
    const [notice] = json(wire().notice('name: answered'));
    expect(notice.item.role).toBe('system');
    expect(notice.item.content[0].text).toBe('[notice]\n"name: answered"\n[end notice]');
  });

  it('asks for the answer once, after the last function result of a reply', async () => {
    const w = wire();
    const parse = w.parser();
    const call = (id: string) =>
      parse(
        JSON.stringify({
          type: 'response.function_call_arguments.done',
          response_id: 'r1',
          call_id: id,
          name: 'note_answer',
          arguments: '{}',
        }),
      );
    expect(call('a')).toEqual([
      { type: 'function_call', responseId: 'r1', callId: 'a', name: 'note_answer', arguments: '{}' },
    ]);
    call('b');
    expect(json(await w.functionResult('a', 'note_answer', { code: 'ok' })).map((f) => f.type)).toEqual([
      'conversation.item.create',
    ]);
    const last = json(await w.functionResult('b', 'note_answer', { code: 'ok' }));
    expect(last.map((f) => f.type)).toEqual(['conversation.item.create', 'response.create']);
    expect(last[0].item).toEqual({ type: 'function_call_output', call_id: 'b', output: '{"code":"ok"}' });
  });

  it('reads a turn: ready once, the caller’s words, the reply with its words, and its end', () => {
    const parse = wire().parser();
    const read = (frame: object) => parse(JSON.stringify(frame));
    expect(read({ type: 'session.created' })).toEqual([]);
    expect(read({ type: 'session.updated' })).toEqual([{ type: 'ready' }]);
    expect(read({ type: 'session.updated' })).toEqual([]);
    expect(read({ type: 'input_audio_buffer.speech_started', item_id: 'i1' })).toEqual([{ type: 'speech_started' }]);
    expect(
      read({
        type: 'conversation.item.input_audio_transcription.updated',
        item_id: 'i1',
        transcript: 'How much is',
      }),
    ).toEqual([{ type: 'heard', itemId: 'i1', text: 'How much is' }]);
    expect(read({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'Forty' })).toEqual([
      { type: 'transcript', responseId: 'r1', text: 'Forty' },
    ]);
    expect(read({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AAAA' })).toEqual([
      { type: 'audio', responseId: 'r1', data: 'AAAA' },
    ]);
    expect(
      read({
        type: 'response.done',
        response_id: 'r1',
        response: { id: 'r1', usage: { input_tokens: 0, output_tokens: 0 } },
        usage: { output_audio_seconds: 4, billable_audio_seconds: 10 },
      }),
    ).toEqual([
      {
        type: 'usage',
        usage: { inputTextTokens: 0, inputAudioTokens: 192, outputTextTokens: 0, outputAudioTokens: 100 },
      },
      { type: 'turn_complete', responseId: 'r1' },
    ]);
    expect(parse('not json')).toEqual([]);
    expect(parse('[]')).toEqual([]);
    expect(read({ type: 'ping' })).toEqual([]);
  });

  it('gives no usage when xAI reports none', () => {
    expect(xaiUsageOf(undefined)).toBeUndefined();
    expect(xaiUsageOf({ billable_audio_seconds: 'many' })).toBeUndefined();
  });
});
