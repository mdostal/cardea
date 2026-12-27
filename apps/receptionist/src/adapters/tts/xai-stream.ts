// xAI speech over its own endpoint (PANT-3625): the AI SDK has no xAI voice that streams. One request gives a
// whole file or, asked for raw samples, the sound as it is made. The rest of the application sees `TtsAdapter` only.

const URL_ = 'https://api.x.ai/v1/tts';

export interface XaiSpeechCall {
  voice: string;
  apiKey: string;
  fetchImpl?: typeof fetch | undefined;
  refused: (statusCode: number, url: string) => Error;
}

async function ask(call: XaiSpeechCall, text: string, codec: 'mp3' | 'wav' | 'pcm', signal: AbortSignal) {
  const response = await (call.fetchImpl ?? fetch)(URL_, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${call.apiKey}` },
    body: JSON.stringify({
      text,
      voice_id: call.voice.toLowerCase(),
      // The provider hears the language of the text itself, so every language the receptionist speaks works.
      language: 'auto',
      output_format: { codec, sample_rate: 24_000 },
      ...(codec === 'pcm' ? { optimize_streaming_latency: 1 } : {}),
    }),
    signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw call.refused(response.status, URL_);
  }
  return { body: response.body, whole: async () => new Uint8Array(await response.arrayBuffer()) };
}

/** The whole audio of `text`. */
export async function xaiSpeechFile(call: XaiSpeechCall, text: string, format: 'mp3' | 'wav', signal: AbortSignal) {
  return (await ask(call, text, format, signal)).whole();
}

/** Mono 16-bit samples at 24 kHz, in order, always whole samples. */
export async function* xaiSpeechSamples(
  call: XaiSpeechCall,
  text: string,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const reader = (await ask(call, text, 'pcm', signal)).body.getReader();
  let odd: Uint8Array = new Uint8Array(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const samples = odd.length === 0 ? value : Buffer.concat([odd, value]);
      const whole = samples.length - (samples.length % 2);
      odd = samples.slice(whole);
      if (whole > 0) yield samples.subarray(0, whole);
    }
  } finally {
    // A caller that stops early (somebody spoke) closes the connection too.
    await reader.cancel().catch(() => {});
  }
}
