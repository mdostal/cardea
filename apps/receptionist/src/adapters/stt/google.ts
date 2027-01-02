import type { Secret, SttErrorKind } from '@cardea/conversation';
import WebSocket from 'ws';
import { z } from 'zod';
import type { StreamingStt } from '../../contracts/meeting.js';
import { socketUrl } from '../../testing/socket-url.js';
import { unfinishedClause } from '../unfinished-clause.js';

export const googleStt = {
  id: 'stt.google' as const,
  secrets: [{ name: 'API_KEY', required: true, purpose: 'Google API key used to hear callers and meetings' }],
};
const endpoint =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/** A pause this long ends a turn. */
const PAUSE_MS = 400;
/**
 * The pause Google itself waits out before it writes down what it heard (PANT-3627). It sends no words before that,
 * so a short one brings them sooner; whether the turn is over is still decided here, by `pauseMs`. At 200 ms a breath
 * mid-sentence closed the piece and a meeting was cut into (PANT-4924).
 */
const GOOGLE_PAUSE_MS = 400;
/** This many digits in one run are a whole phone number: nothing more is waited for. */
const WHOLE_NUMBER = /(?:\d[\s().,-]*){10}$/;
/**
 * Somebody answering an open question stops to think between sentences: a setup interview and a meeting wait this
 * long (PANT-4924).
 */
export const THINKING_PAUSE_MS = 1200;
/** Extra silence allowed between parts of a number or an unfinished clause. */
const CONTINUATION_MS = 1900;
/**
 * Quiet this long after a voice, by the frames' own count, and the words heard so far are told as `quiet`
 * (PANT-3435): the model can start on them while Google waits out its pause.
 */
const QUIET_MS = 150;
/** A frame this loud (mean square of its samples) is a voice when the frame does not say; as the meeting ears. */
const VOICE_POWER = 520 ** 2;
/** The sample rate of meetings and the Talk page. */
const MEETING_RATE = 24_000;
const READY_MS = 5000;
/**
 * How often the open socket is asked for a sign of life, and how many in a row may go unanswered: a line that died
 * without a word would otherwise leave a caller unheard for minutes (PANT-4160).
 */
const PING_MS = 3000;
const PINGS_LOST = 3;
/** The most audio that may wait to be sent on an open socket. */
const GOOGLE_BEHIND_MS = 10_000;
/** Audio kept while the socket opens; a call that listens again sends what was said meanwhile in one go. */
export const GOOGLE_HELD_MS = 30_000;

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
  /** Samples a second. Google takes a phone line's 8000 as it is. */
  rate = MEETING_RATE,
  pingMs = PING_MS,
): StreamingStt {
  const samplesPerMs = rate / 1000;
  const heldBytes = GOOGLE_HELD_MS * samplesPerMs * 2;
  // What was held goes out at once when the socket is ready, as base64 in JSON, and is no sign of falling behind.
  const behindBytes = heldBytes * 2 + GOOGLE_BEHIND_MS * samplesPerMs * 2;
  return (final, failed, heard, quiet) => {
    const socket = new WebSocket(socketUrl(url), { headers: { 'x-goog-api-key': key.reveal() }, maxPayload: 65536 });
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
    let unanswered = 0;
    let pings: ReturnType<typeof setInterval> | undefined;
    const opening = setTimeout(() => fail('timeout'), READY_MS);
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(opening);
      clearTimeout(continuation);
      clearInterval(pings);
      waiting.length = 0;
      socket.terminate();
    }
    function fail(kind: SttErrorKind) {
      if (closed) return;
      close();
      failed(kind);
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
    const isQuiet = () => spoke && quietSamples >= QUIET_MS * samplesPerMs;
    socket.on('unexpected-response', (_request, response) => fail(kindOfStatus(response.statusCode)));
    socket.on('error', () => fail('unavailable')).on('close', (_code, reason) => fail(kindOfClose(reason.toString())));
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
    socket.on('pong', () => {
      unanswered = 0;
    });
    socket.on('message', (raw) => {
      if (closed) return;
      unanswered = 0;
      let message: z.infer<typeof messageSchema>;
      try {
        message = messageSchema.parse(JSON.parse(raw.toString()));
      } catch {
        return fail('invalid_output');
      }
      // `goAway` only announces that the socket will close: what is being said is still written down.
      if (message.error !== undefined) return fail('unavailable');
      if (message.setupComplete !== undefined) {
        clearTimeout(opening);
        ready = true;
        clearInterval(pings);
        pings = setInterval(() => {
          if (++unanswered > PINGS_LOST) return fail('timeout');
          socket.ping();
        }, pingMs);
        for (const frame of waiting.splice(0)) socket.send(frame);
      }
      const piece = message.serverContent?.inputTranscription?.text ?? '';
      // A sentence of its own after a pause: Google sends no space between the two.
      words += piece !== '' && /[.!?]$/.test(words) && /^\S/.test(piece) ? ` ${piece}` : piece;
      // Words still being guessed at are never kept; they only say that somebody is talking.
      const guess = message.serverContent?.interimInputTranscription?.text ?? '';
      if (piece.trim() || guess.trim()) heard?.(`${words} ${guess}`.trim());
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
      const quietFor = spoke ? quietSamples / samplesPerMs : GOOGLE_PAUSE_MS;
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
        if (frame?.voiced ?? isVoice(samples)) {
          spoke = true;
          quietSamples = 0;
        } else {
          quietSamples += samples.length;
          if (isQuiet()) tellQuiet();
        }
        const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64');
        const sent = JSON.stringify({ realtimeInput: { audio: { mimeType: `audio/pcm;rate=${rate}`, data } } });
        if (ready) {
          if (socket.bufferedAmount + samples.byteLength > behindBytes) return fail('overflow');
          socket.send(sent);
          return;
        }
        waitingBytes += samples.byteLength;
        if (waitingBytes > heldBytes) return fail('overflow');
        waiting.push(sent);
      },
    };
  };
}

function kindOfStatus(status = 0): SttErrorKind {
  return status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limit' : 'unavailable';
}

/** Google opens the socket before it checks the key, and says why in the close reason. Only the kind leaves here. */
function kindOfClose(reason: string): SttErrorKind {
  if (/api key|unauthenticated|permission/i.test(reason)) return 'auth';
  return /quota|exhausted|rate limit/i.test(reason) ? 'rate_limit' : 'unavailable';
}

/** Whether a frame is loud enough to be a voice. */
export const isVoice = (samples: Int16Array): boolean => powerOf(samples) >= VOICE_POWER;

/** The mean square of a frame's samples. */
function powerOf(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return sum / samples.length;
}
