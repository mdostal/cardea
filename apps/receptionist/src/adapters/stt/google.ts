import type { Secret } from '@cardea/conversation';
import WebSocket from 'ws';
import type { StreamingStt } from '../../contracts/meeting.js';
import { resample } from '../../room-sound/pcm.js';

export const googleStt = {
  id: 'stt.google' as const,
  secrets: [{ name: 'API_KEY', required: true, purpose: 'Google Meet live transcription' }],
};
const endpoint =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

// One receiver per connection. Only final input transcription crosses the meeting boundary.
export function googleListening(key: Secret, vocabulary: string[], url = endpoint): StreamingStt {
  return (final, failed) => {
    const socket = new WebSocket(url, { headers: { 'x-goog-api-key': key.reveal() }, maxPayload: 65536 });
    let ready = false;
    let closed = false;
    const waiting: string[] = [];
    const timeout = setTimeout(fail, 3000);
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      waiting.length = 0;
      socket.terminate();
    }
    function fail() {
      if (closed) return;
      close();
      failed();
    }
    socket.on('error', fail).on('close', fail);
    socket.on('open', () => {
      socket.send(
        JSON.stringify({
          setup: {
            model: 'models/gemini-3.5-transcribe-live',
            generationConfig: { responseModalities: ['TEXT'] },
            inputAudioTranscription: { customVocabulary: vocabulary },
          },
        }),
      );
    });
    socket.on('message', (raw) => {
      if (closed) return;
      try {
        const message = JSON.parse(raw.toString());
        if (message.error || message.goAway) return fail();
        if (message.setupComplete) {
          clearTimeout(timeout);
          ready = true;
          for (const frame of waiting.splice(0)) socket.send(frame);
          return;
        }
        // Transcribe Live sends hypotheses separately in interimInputTranscription.
        const text = message.serverContent?.inputTranscription?.text;
        if (ready && typeof text === 'string' && text.trim()) final(text.trim());
      } catch {
        fail();
      }
    });
    return {
      close,
      push(samples) {
        if (closed) return;
        if (waiting.length >= 150 || socket.bufferedAmount > 192000) return fail();
        const data = Buffer.from(resample(samples, 24000, 16000).buffer).toString('base64');
        const frame = JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data } } });
        if (ready) socket.send(frame);
        else waiting.push(frame);
      },
    };
  };
}
