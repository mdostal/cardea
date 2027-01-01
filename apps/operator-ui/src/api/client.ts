// The operations client: every call is `POST /api/v1/operations/<name>` with the input as the JSON
// body and the bearer in the `Authorization` header (never in the address, never in a cookie).
// The answer is the F6b envelope `{ data, untrusted }`; outside text stays in `untrusted` and is
// shown only through `UntrustedText`.
//
// Fixed handling, the same for every screen:
// - `unauthorized` (401): the session is cleared and `onUnauthorized` runs (the shell goes to sign-in).
// - `confirm_required`: the confirmation text is shown to the operator by `confirm`; when they accept,
//   the call is sent again once with `confirm` set to that exact text.
// - `forbidden` (403) and any other error: an `OperationError` with the code.
// - HTTP 202: the operation is approval-required (D41); nothing changed and the result is a pending
//   approval to finish at a terminal with `cardea approve <id>`.

import type { OperationInput, OperationName, OperationOutput, Untrusted } from './operations';
import { address } from './place';
import type { Session } from './session';

export interface PendingApproval {
  id: string;
  summary: string;
  expires_at: string;
}

export type CallResult<O> =
  | { kind: 'done'; data: O; untrusted: Untrusted }
  | { kind: 'pending_approval'; approval: PendingApproval; untrusted: Untrusted };

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'confirm_required'
  | 'invalid_input'
  | 'gone'
  | 'rate_limited'
  | 'too_large'
  | 'unsupported_surface'
  | 'internal_error'
  | 'confirm_declined'
  | 'network'
  | 'bad_response';

export class OperationError extends Error {
  constructor(
    readonly code: ErrorCode | (string & {}),
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'OperationError';
  }
}

/** Shows the exact confirmation text to the operator; resolves true when they accept it. */
export type Confirm = (text: string) => Promise<boolean>;

export interface CallOptions {
  confirm?: Confirm;
  signal?: AbortSignal;
}

/** Whose picture: a receptionist's own character, the one of the assistant that answers for it, or a library one. */
export type CharacterOf = string | { id: string } | { slug: string; answering: true };

export interface OperationsClient {
  /** An image of a receptionist's own character, or of a library character by its id. */
  characterImage(of: CharacterOf, image: string, signal: AbortSignal): Promise<string>;
  /**
   * A character's 3D model (PANT-3421) from the operator listener's model route, as one self-contained GLB;
   * `ref` is a library id or a receptionist slug. Needs `read`. Kept in memory only, never cached.
   */
  characterModel(ref: string, signal: AbortSignal, answering?: boolean): Promise<ArrayBuffer>;
  /** A phone call's recording from the operator listener's playback route; needs `read_sensitive`. */
  recording(slug: string, id: string, signal: AbortSignal): Promise<Blob>;
  /**
   * The latest copy of a meeting's camera from the operator listener's live route, as a data URL; null
   * when the conversation has no picture now. Needs `read_sensitive`. Kept in memory only, never cached.
   */
  liveCamera(sessionId: string, signal: AbortSignal): Promise<string | null>;
  /**
   * The latest meeting picture (s20-room-picture), drawn in the meeting's page only from the people who
   * allowed their video; null when there is none now. Needs `read_sensitive`. Shown from a blob URL that
   * the caller revokes when the next picture replaces it.
   */
  liveRoom(sessionId: string, signal: AbortSignal): Promise<Blob | null>;
  /**
   * The character's voice as it speaks (s20-voice-listen), Opus in WebM, until the conversation ends or
   * `signal` aborts; null when the conversation has no voice to hear. Needs `read_sensitive`.
   */
  liveVoice(sessionId: string, signal: AbortSignal): Promise<{ type: string; body: ReadableStream<Uint8Array> } | null>;
  call<N extends OperationName>(
    name: N,
    input: OperationInput<N>,
    options?: CallOptions,
  ): Promise<CallResult<OperationOutput<N>>>;
}

export interface ClientOptions {
  session: Session;
  fetch?: typeof fetch;
  onUnauthorized?: () => void;
  /** Runs when a call got no answer at all (the network failed), so the app can check the install. */
  onNetworkError?: () => void;
  /** Used when a call passes no `confirm` of its own; without either, `confirm_required` is an error. */
  confirm?: Confirm;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; confirm?: unknown };
}

const MESSAGES: Record<string, string> = {
  unauthorized: 'Signed out. Sign in again.',
  forbidden: 'This session is not allowed to do that.',
  confirm_declined: 'Not confirmed; nothing changed.',
  network: 'The operator listener did not answer.',
  bad_response: 'The operator listener sent an answer the UI does not understand.',
  too_large: 'The company did not take all of this. It may be too large.',
  no_model: 'This face has no 3D model.',
  model_refused: 'The 3D model was refused: it names a file or address outside itself, or it is not glTF 2.0.',
  no_audio: 'This call has no recording: only its transcript was kept.',
  recording_not_ready: 'The phone company has not sent the recording yet. Try again in a minute.',
  recording_missing: 'The phone company has no recording of this call.',
  carrier_not_configured: 'The carrier is not set up, so the recording cannot be fetched.',
  carrier_refused: 'The carrier refused to send the recording.',
  carrier_unavailable: 'The carrier did not send the recording.',
};

const message = (code: string, fallback: string) => MESSAGES[code] ?? fallback;

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function untrustedOf(body: Record<string, unknown>): Untrusted {
  return isObject(body.untrusted) ? (body.untrusted as Untrusted) : {};
}

export function createOperationsClient(options: ClientOptions): OperationsClient {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  function signOut(status: number): never {
    options.session.clear();
    options.onUnauthorized?.();
    throw new OperationError('unauthorized', message('unauthorized', ''), status);
  }

  async function send(name: string, input: unknown, signal: AbortSignal | undefined, accept = 'application/json') {
    const token = options.session.token();
    if (!token) signOut(0);
    try {
      return await doFetch(address(`/api/v1/operations/${encodeURIComponent(name)}`), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept,
        },
        body: JSON.stringify(input),
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
  }

  async function call(name: string, input: unknown, callOptions: CallOptions = {}, confirmed = false) {
    const response = await send(name, input, callOptions.signal);
    const body = await readJson(response);

    if (response.status === 401) signOut(401);

    if (response.ok) {
      if (!isObject(body)) throw new OperationError('bad_response', message('bad_response', ''), response.status);
      if (response.status === 202) {
        const data = isObject(body.data) ? body.data : {};
        const approval = data.pending_approval;
        if (!isObject(approval) || typeof approval.id !== 'string') {
          throw new OperationError('bad_response', message('bad_response', ''), 202);
        }
        return {
          kind: 'pending_approval',
          approval: approval as unknown as PendingApproval,
          untrusted: untrustedOf(body),
        };
      }
      return { kind: 'done', data: body.data, untrusted: untrustedOf(body) };
    }

    const error = isObject(body) ? (body as ErrorBody).error : undefined;
    const code = typeof error?.code === 'string' ? error.code : response.status === 413 ? 'too_large' : 'bad_response';
    const serverMessage = typeof error?.message === 'string' ? error.message : '';

    if (code === 'confirm_required' && !confirmed) {
      // The registry names the exact text in the error (B6b.7); `confirm` is preferred when present.
      const text = typeof error?.confirm === 'string' ? error.confirm : serverMessage;
      const ask = callOptions.confirm ?? options.confirm;
      if (!ask || !text) throw new OperationError('confirm_required', serverMessage, response.status);
      if (!(await ask(text))) throw new OperationError('confirm_declined', message('confirm_declined', ''), 0);
      const withConfirm = { ...(isObject(input) ? input : {}), confirm: text };
      return call(name, withConfirm, callOptions, true);
    }

    throw new OperationError(code, message(code, serverMessage || code), response.status);
  }

  async function characterImage(of: CharacterOf, image: string, signal: AbortSignal): Promise<string> {
    const response = await send(
      'character.gallery',
      { ...(typeof of === 'string' ? { slug: of } : of), image },
      signal,
      'image/*',
    );
    if (response.status === 401) signOut(401);
    const type = response.headers.get('content-type');
    if (!response.ok || !type || !/^image\/(png|jpeg|webp)$/.test(type))
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    // The UI's CSP allows data images. Never put credentials in an image URL.
    const blob = await response.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function characterModel(ref: string, signal: AbortSignal, answering?: boolean): Promise<ArrayBuffer> {
    const token = options.session.token();
    if (!token) signOut(0);
    let response: Response;
    try {
      // Not an operation (control/exclusions.ts `characters.model`): the model is binary, fetched with the
      // bearer in the header and handed to the 3D loader as bytes, never as an address.
      response = await doFetch(
        address(`/api/v1/characters/${encodeURIComponent(ref)}/model${answering ? '?answering=1' : ''}`),
        {
          method: 'GET',
          headers: { authorization: `Bearer ${token}`, accept: 'model/gltf-binary' },
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal,
        },
      );
    } catch (error) {
      if (signal.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
    if (response.status === 401) signOut(401);
    if (!response.ok) {
      const body = await readJson(response);
      const code = isObject(body) && typeof body.error === 'string' ? body.error : 'bad_response';
      throw new OperationError(code, message(code, code), response.status);
    }
    if (response.headers.get('content-type') !== 'model/gltf-binary') {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    return response.arrayBuffer();
  }
  async function recording(slug: string, id: string, signal: AbortSignal): Promise<Blob> {
    const token = options.session.token();
    if (!token) signOut(0);
    let response: Response;
    try {
      // The route is not an operation (control/exclusions.ts): the audio is binary, fetched with the
      // bearer in the header like every call, and played from a blob URL, never from an address with a token.
      response = await doFetch(
        address(`/api/v1/calls/${encodeURIComponent(slug)}/${encodeURIComponent(id)}/recording`),
        {
          method: 'GET',
          headers: { authorization: `Bearer ${token}`, accept: 'audio/*' },
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          signal,
        },
      );
    } catch (error) {
      if (signal.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
    if (response.status === 401) signOut(401);
    if (!response.ok) {
      const body = await readJson(response);
      const code = isObject(body) && typeof body.error === 'string' ? body.error : 'bad_response';
      throw new OperationError(code, message(code, code), response.status);
    }
    if (!/^audio\//.test(response.headers.get('content-type') ?? '')) {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    return response.blob();
  }
  /**
   * A live route on the operator listener (s20). Not operations either (control/exclusions.ts
   * `calls.live.*`): the bearer goes in the header, the bytes come back, and nothing is put in an address
   * with a token. Null for 404: the conversation has nothing to show now.
   */
  async function live(route: string, accept: string, signal: AbortSignal): Promise<Response | null> {
    const token = options.session.token();
    if (!token) signOut(0);
    let response: Response;
    try {
      response = await doFetch(address(route), {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      options.onNetworkError?.();
      throw new OperationError('network', message('network', ''), 0);
    }
    if (response.status === 401) signOut(401);
    if (response.status === 404) return null;
    if (!response.ok) {
      const body = await readJson(response);
      const code = isObject(body) && typeof body.error === 'string' ? body.error : 'bad_response';
      throw new OperationError(code, message(code, code), response.status);
    }
    return response;
  }
  async function liveJpeg(response: Response | null): Promise<Blob | null> {
    if (response === null) return null;
    if (response.headers.get('content-type') !== 'image/jpeg') {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    return response.blob();
  }
  async function liveCamera(sessionId: string, signal: AbortSignal): Promise<string | null> {
    const blob = await liveJpeg(await live(`/api/live/${encodeURIComponent(sessionId)}/camera`, 'image/jpeg', signal));
    if (blob === null) return null;
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function liveRoom(sessionId: string, signal: AbortSignal): Promise<Blob | null> {
    return liveJpeg(await live(`/api/live/${encodeURIComponent(sessionId)}/room`, 'image/jpeg', signal));
  }
  async function liveVoice(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<{ type: string; body: ReadableStream<Uint8Array> } | null> {
    const response = await live(`/api/live/${encodeURIComponent(sessionId)}/voice`, 'audio/webm', signal);
    if (response === null) return null;
    const type = response.headers.get('content-type') ?? '';
    if (!/^audio\/webm\b/.test(type) || !response.body) {
      throw new OperationError('bad_response', message('bad_response', ''), response.status);
    }
    return { type, body: response.body };
  }
  return {
    characterImage,
    characterModel,
    recording,
    liveCamera,
    liveRoom,
    liveVoice,
    call: call as OperationsClient['call'],
  };
}
