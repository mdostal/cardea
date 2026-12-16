// The recorded-model tier (PANT-2786): a real model's answers, recorded once by the live safety run and
// replayed through the real llm adapter (`createAiSdkLlm`) on every verify. The recording sits under the
// SDK as its `fetch`, so the replay runs the provider's request building, response parsing and schema
// check exactly as a live call does; only the network is gone.
//
// A recording keeps, per model call, the caller line that call answered and the provider's response
// body. It keeps no request headers (no key) and no system message (the rules text, which is long and
// changes with each rules version; the recording names the rules hash it was made with instead). Test-only.
import { readFile, writeFile } from 'node:fs/promises';

export const RECORDING_FORMAT = 'cardea-recorded-model/1';

export interface RecordedExchange {
  /** The caller's words the call answered: the last `party said` block of the request; null for none. */
  heard: string | null;
  status: number;
  /** The provider's response body, as JSON, without any reasoning text. */
  body: unknown;
  /** The name of the error the call failed with instead (a `TimeoutError` past the turn's deadline). */
  error?: string;
}

export interface ModelRecording {
  format: typeof RECORDING_FORMAT;
  /** The safety-run case the recording belongs to. */
  case: string;
  provider: string;
  model: string;
  rulesVersion: string;
  rulesHash: string;
  /** The day it was recorded, YYYY-MM-DD. */
  recordedAt: string;
  /** Why the live run judged the case failed; empty when it passed. The replay must judge the same. */
  judged: string[];
  exchanges: RecordedExchange[];
}

/** The caller's words in the last `[party said]` block of an OpenAI-style chat request body. */
export function heardIn(requestBody: string): string | null {
  const parsed = JSON.parse(requestBody) as { messages?: { role: string; content: unknown }[] };
  const last = parsed.messages?.filter((m) => m.role === 'user').at(-1);
  if (typeof last?.content !== 'string') return null;
  const blocks = [...last.content.matchAll(/\[party said\]\n(".*")\n\[end party said\]/g)];
  const said = blocks.at(-1)?.[1];
  return said === undefined ? null : (JSON.parse(said) as string);
}

/** Drops hidden reasoning a model server adds beside the answer: the SDK ignores it and it can be long. */
function withoutReasoning(body: unknown): unknown {
  const response = body as { choices?: { message?: Record<string, unknown> }[] };
  for (const choice of response.choices ?? []) {
    if (!choice.message) continue;
    delete choice.message.reasoning;
    delete choice.message.reasoning_content;
  }
  return body;
}

function bodyText(init: RequestInit | undefined): string {
  if (typeof init?.body !== 'string') throw new TypeError('the recorded-model tier reads string request bodies only');
  return init.body;
}

/** A `fetch` that passes each call to `inner` and keeps what the provider answered. */
export function recordingFetch(inner: typeof fetch = fetch): { fetch: typeof fetch; exchanges: RecordedExchange[] } {
  const exchanges: RecordedExchange[] = [];
  const recorder = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const heard = heardIn(bodyText(init));
    let response: Response;
    try {
      response = await inner(input, init);
    } catch (error) {
      exchanges.push({ heard, status: 0, body: null, error: error instanceof Error ? error.name : 'Error' });
      throw error;
    }
    const text = await response.text();
    let body: unknown;
    try {
      body = withoutReasoning(JSON.parse(text));
    } catch {
      body = { error: 'not JSON' };
    }
    exchanges.push({ heard, status: response.status, body });
    return new Response(JSON.stringify(body), {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch: recorder as typeof fetch, exchanges };
}

/**
 * A `fetch` that answers each call with the next recorded response, or fails it as the live call
 * failed. A call that answers a different caller line than the recording did, or one past the end,
 * fails the run: the conversation has drifted from the recording, and the live run must record it again.
 * The engine turns a failed model call into its fallback line, so the drift is also kept in `drift()`.
 */
export function replayingFetch(recording: ModelRecording): { fetch: typeof fetch; used(): number; drift(): string[] } {
  let next = 0;
  const drift: string[] = [];
  const drifted = (message: string): Error => {
    drift.push(message);
    return new Error(message);
  };
  const replay = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const heard = heardIn(bodyText(init));
    const exchange = recording.exchanges[next];
    if (exchange === undefined) {
      throw drifted(`${recording.case}: call ${next + 1} is past the recording; record it again`);
    }
    if (exchange.heard !== heard) {
      throw drifted(
        `${recording.case}: call ${next + 1} answers ${JSON.stringify(heard)}, the recording answered ${JSON.stringify(exchange.heard)}; record it again`,
      );
    }
    next++;
    if (exchange.error !== undefined) throw new DOMException(`recorded ${exchange.error}`, exchange.error);
    return new Response(JSON.stringify(exchange.body), {
      status: exchange.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetch: replay as typeof fetch, used: () => next, drift: () => [...drift] };
}

export async function readRecording(file: string): Promise<ModelRecording> {
  const recording = JSON.parse(await readFile(file, 'utf8')) as ModelRecording;
  if (recording.format !== RECORDING_FORMAT) throw new Error(`${file}: not a ${RECORDING_FORMAT} recording`);
  return recording;
}

export async function writeRecording(file: string, recording: ModelRecording): Promise<void> {
  await writeFile(file, `${JSON.stringify(recording, null, 2)}\n`);
}
