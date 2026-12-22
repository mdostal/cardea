// Google speech as it is made. The AI SDK (ai 7.1.5, @ai-sdk/google 4.0.139) streams no Google voice, so
// this asks the same Gemini API for server-sent events. The rest of the application sees `TtsAdapter` only.
import { APICallError } from '@ai-sdk/provider';
import type { SpeechRequest } from '@cardea/conversation';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/** Mono 16-bit samples at 24 kHz, in order, always whole samples. Throws what `classifySdkError` reads. */
export async function* googleSpeechSamples(
  opts: { model: string; voice: string; apiKey: string; fetchImpl?: typeof fetch },
  req: Omit<SpeechRequest, 'format'>,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const url = `${BASE_URL}/models/${encodeURIComponent(opts.model)}:streamGenerateContent?alt=sse`;
  // The older voices take a style in front of the text; the newer ones beside it (as the SDK does).
  const older = /^gemini-(?:2\.5|3\.1)-/.test(opts.model);
  const style = req.instructions;
  const part =
    style === undefined
      ? { text: req.text }
      : older
        ? { text: `${style}: ${req.text}` }
        : { text: req.text, speechMetadata: { style } };
  const response = await (opts.fetchImpl ?? fetch)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [part] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voice } } },
      },
    }),
    signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new APICallError({
      message: 'speech stream refused',
      url,
      requestBodyValues: {},
      statusCode: response.status,
    });
  }
  let line = '';
  let odd = Buffer.alloc(0);
  const text = new TextDecoder();
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (line + text.decode(value, { stream: true })).split('\n');
      line = lines.pop() ?? '';
      for (const event of lines) {
        const samples = Buffer.concat([odd, ...audioOf(event)]);
        const whole = samples.length - (samples.length % 2);
        odd = samples.subarray(whole);
        if (whole > 0) yield samples.subarray(0, whole);
      }
    }
  } finally {
    // A caller that stops early (somebody spoke) closes the connection too.
    await reader.cancel().catch(() => {});
  }
}

function audioOf(event: string): Buffer[] {
  if (!event.startsWith('data:')) return [];
  let data: unknown;
  try {
    data = JSON.parse(event.slice(5));
  } catch {
    return [];
  }
  const { candidates } = data as {
    candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[];
  };
  return (candidates?.[0]?.content?.parts ?? []).flatMap(({ inlineData }) =>
    inlineData?.data && /^audio\/(?:l16|pcm)/i.test(inlineData.mimeType ?? '')
      ? [Buffer.from(inlineData.data, 'base64')]
      : [],
  );
}
