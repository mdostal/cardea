// The local speech server (PANT-3460): a server on your own computer, or one you run, that speaks the
// OpenAI audio calls (`/v1/audio/transcriptions`, `/v1/audio/speech`). Cardea never falls back to a
// company when it cannot be reached: doctor, start and the Talk page say so and the voice stays off.
import { isPrivateOrLoopbackHost } from '../../calendar/ics-feed/url-guard.js';

/** The provider id of a speech server that speaks the OpenAI audio API. */
export const LOCAL_SPEECH = 'openai-compatible';

/** Where the audio goes, as each choice says it. */
export const AUDIO_TO_OPENAI = 'OpenAI receives the audio.';
export const AUDIO_STAYS = 'The audio stays on your own computer or server.';

/** The wizard's suggestion: Speaches on this computer (MIT; https://speaches.ai). */
export const LOCAL_SPEECH_DEFAULTS = Object.freeze({
  baseUrl: 'http://localhost:8000/v1',
  sttModel: 'Systran/faster-whisper-small',
  ttsModel: 'speaches-ai/Kokoro-82M-v1.0-ONNX',
  ttsVoice: 'af_heart',
});

/** The host of a speech server address, for messages; never its path or query. */
export function speechHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return 'the address in the settings';
  }
}

/**
 * Whether an address is certainly on the operator's own computer or network: loopback or a private address. A
 * public name or address may be the operator's own server or a company's, so nothing is promised about it.
 */
export function onOwnNetwork(baseUrl: string): boolean {
  try {
    return isPrivateOrLoopbackHost(new URL(baseUrl.trim()).hostname);
  } catch {
    return false;
  }
}

/** The plain words when the speech server cannot be reached (point 4 of PANT-3460). */
export function unreachableSpeech(baseUrl: string): string {
  return `The speech server at ${speechHost(baseUrl)} cannot be reached, so the voice is off. Start it, or choose another speech provider in the setup wizard. Cardea does not send the audio anywhere else.`;
}

/** Who hears the audio, as the review and doctor name it. */
export function audioReceiver(speech: { provider: string; baseUrl?: string | undefined }): string {
  return speech.provider === LOCAL_SPEECH
    ? `The audio goes to your speech server at ${speechHost(speech.baseUrl ?? '')}.`
    : AUDIO_TO_OPENAI;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Whether the speech server answers at all: any HTTP response counts (a 401 or 404 still proves a server
 * listens there); a refused connection or no answer within `timeoutMs` does not.
 */
export async function speechServerReachable(
  baseUrl: string,
  fetchImpl: Fetch = fetch,
  timeoutMs = 3000,
): Promise<boolean> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel().catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
