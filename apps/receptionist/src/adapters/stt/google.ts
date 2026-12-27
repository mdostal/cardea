import type { Secret } from '@cardea/conversation';
import WebSocket from 'ws';
import { z } from 'zod';
import type { StreamingStt } from '../../contracts/meeting.js';
import { unfinishedClause } from '../unfinished-clause.js';

export const googleStt = {
  id: 'stt.google' as const,
  secrets: [{ name: 'API_KEY', required: true, purpose: 'Google Meet live transcription' }],
};
const endpoint =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** A pause this long ends a turn. */
const PAUSE_MS = 400;
/**
 * The pause Google itself waits out before it writes down what it heard (PANT-3627). It sends no words before that,
 * so a short one brings them sooner; whether the turn is over is still decided here, by `pauseMs`.
 */
const GOOGLE_PAUSE_MS = 200;
/** This many digits in one run are a whole phone number: nothing more is waited for. */
const WHOLE_NUMBER = /(?:\d[\s().,-]*){10}$/;
/** Somebody answering an open question stops to think between sentences: a setup interview waits this long. */
export const THINKING_PAUSE_MS = 1100;
/** Extra silence allowed between parts of a number or an unfinished clause. */
const CONTINUATION_MS = 1200;
/**
 * Quiet this long after a voice, by the frames' own count, and the words heard so far are told as `quiet`
 * (PANT-3435): the model can start on them while Google waits out its pause.
 */
const QUIET_MS = 150;
/** A frame this loud (mean square of its samples) is a voice when the frame does not say; as the meeting ears. */
const VOICE_POWER = 520 ** 2;
const SAMPLES_PER_MS = 24;
const READY_MS = 5000;
/** Audio kept while the socket opens, and the most that may wait to be sent: ten seconds of 24 kHz samples. */
const HELD_BYTES = 480_000;

const messageSchema = z.object({
  error: z.unknown().optional(),
  setupComplete: z.unknown().optional(),
  voiceActivity: z.object({ type: z.string().optional() }).optional(),
  serverContent: z
    .object({
      inputTranscription: z.object({ text: z.string().optional() }).optional(),
      interimInputTranscription: z.object({ text: z.string().optional() }).optional(),
    })
    .optional(),
});

// One receiver per connection. Only what Google wrote down crosses the meeting boundary, one turn at a
// time: a sentence can arrive in several messages, and it is whole when Google hears the voice stop.
export function googleListening(
  key: Secret,
  url = endpoint,
  pauseMs = PAUSE_MS,
  names: readonly string[] = [],
): StreamingStt {
  return (final, failed, heard, quiet) => {
    const socket = new WebSocket(url, { headers: { 'x-goog-api-key': key.reveal() }, maxPayload: 65536 });
    let ready = false;
    let closed = false;
    let words = '';
    let continuation: ReturnType<typeof setTimeout> | undefined;
    // Whether a voice was heard since the last turn, how many samples have been quiet since, and the words last told.
    let spoke = false;
    let quietSamples = 0;
    let told = '';
    const waiting: string[] = [];
    let waitingBytes = 0;
    const opening = setTimeout(fail, READY_MS);
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(opening);
      clearTimeout(continuation);
      waiting.length = 0;
      socket.terminate();
    }
    function fail() {
      if (closed) return;
      close();
      failed();
    }
    function finish() {
      clearTimeout(continuation);
      const text = words.trim();
      words = '';
      spoke = false;
      told = '';
      if (text) final(text);
    }
    function tellQuiet() {
      const text = words.trim();
      if (quiet === undefined || closed || text === '' || text === told) return;
      told = text;
      quiet(text);
    }
    const isQuiet = () => spoke && quietSamples >= QUIET_MS * SAMPLES_PER_MS;
    socket.on('error', fail).on('close', fail);
    socket.on('open', () => {
      socket.send(
        JSON.stringify({
          setup: {
            model: 'models/gemini-3.5-transcribe-live',
            // A local name can pull a similar caller name toward our own company (PANT-3522), so a call has none. A
            // setup interview is about those names, and is given them.
            inputAudioTranscription: { customVocabulary: [...names] },
            realtimeInputConfig: {
              automaticActivityDetection: { silenceDurationMs: Math.min(pauseMs, GOOGLE_PAUSE_MS) },
            },
          },
        }),
      );
    });
    socket.on('message', (raw) => {
      if (closed) return;
      let message: z.infer<typeof messageSchema>;
      try {
        message = messageSchema.parse(JSON.parse(raw.toString()));
      } catch {
        return fail();
      }
      // `goAway` only announces that the socket will close: what is being said is still written down.
      if (message.error !== undefined) return fail();
      if (message.setupComplete !== undefined) {
        clearTimeout(opening);
        ready = true;
        for (const frame of waiting.splice(0)) socket.send(frame);
      }
      const piece = message.serverContent?.inputTranscription?.text ?? '';
      // A sentence of its own after a pause: Google sends no space between the two.
      words += piece !== '' && /[.!?]$/.test(words) && /^\S/.test(piece) ? ` ${piece}` : piece;
      // Words still being guessed at are never kept; they only say that somebody is talking.
      if (piece.trim() || message.serverContent?.interimInputTranscription?.text?.trim()) heard?.();
      const activity = message.voiceActivity?.type;
      if (activity === 'ACTIVITY_START') clearTimeout(continuation);
      // Words that come in after the voice went quiet are its last ones: the model starts on them instead.
      if (activity !== 'ACTIVITY_END') {
        if (piece.trim() && isQuiet()) tellQuiet();
        return;
      }
      clearTimeout(continuation);
      const more = (/\d\W*$/.test(words) && !WHOLE_NUMBER.test(words)) || unfinishedClause(words);
      // What is left of the pause: a voice already heard again keeps the turn open until Google says so too.
      const quietFor = spoke ? quietSamples / SAMPLES_PER_MS : GOOGLE_PAUSE_MS;
      const rest = more ? CONTINUATION_MS : pauseMs - quietFor;
      if (rest > 0) {
        // They may go on: the model starts on what is there while the rest of the pause is waited out.
        tellQuiet();
        continuation = setTimeout(finish, rest);
      } else finish();
    });
    return {
      close,
      push(samples, frame) {
        if (closed) return;
        if (frame?.voiced ?? powerOf(samples) >= VOICE_POWER) {
          spoke = true;
          quietSamples = 0;
        } else {
          quietSamples += samples.length;
          if (isQuiet()) tellQuiet();
        }
        const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
        const sent = JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=24000', data } } });
        if (ready) {
          if (socket.bufferedAmount > HELD_BYTES) return fail();
          socket.send(sent);
          return;
        }
        waitingBytes += samples.byteLength;
        if (waitingBytes > HELD_BYTES) return fail();
        waiting.push(sent);
      },
    };
  };
}

/** The mean square of a frame's samples. */
function powerOf(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return sum / samples.length;
}
