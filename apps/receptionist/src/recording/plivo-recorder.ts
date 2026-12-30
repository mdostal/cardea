// Audio recording on a Plivo line (PANT-3736): Plivo records the call, and Cardea brings the file to this computer and
// deletes Plivo's copy, because the address of a Plivo recording is open to anyone who has it unless the account's
// "HTTP Auth on recordings" is on. That address is never shown, stored or logged.
//
// The API, read on 28 December 2026 at https://www.plivo.com/docs/voice/api/calls (Record a Call) and
// https://www.plivo.com/docs/voice/api/recordings:
//   start  POST   /v1/Account/{auth_id}/Call/{call_uuid}/Record/   time_limit (default 60 seconds), file_format,
//          record_channel_type `stereo` (default mono); the answer's `recording_id`.
//   stop   DELETE /v1/Account/{auth_id}/Call/{call_uuid}/Record/   204; ends every recording of the call.
//   read   GET    /v1/Account/{auth_id}/Recording/{recording_id}/  `recording_url`, where the file is, and
//          `recording_start_ms`, when the sound began (milliseconds since 1970).
//   delete DELETE /v1/Account/{auth_id}/Recording/{recording_id}/  204, or 404 when it does not exist.
// NOT VERIFIED ON A LIVE CALL: that a recording can be started while the call is inside <Stream>; which side is left and
// which is right; how soon after the end the file is there; the host `recording_url` names; the status of a stop after
// the call has ended (404 is taken as stopped). `docs/live-checks.yaml` (`plivo-recording`) settles them.
//
// What Plivo sends is data: only an id of the right shape and an address on a known host are used, and no error quotes it.
import type { Secret } from '@cardea/conversation';
import { z } from 'zod';
import type { CallRecorder } from './host.js';
import { LOCAL_RECORDING_ID, type LocalRecordings } from './local-recordings.js';
import { CallRecorderError } from './recorder-error.js';

/** Four hours, the longest a call is held. Without a limit of our own Plivo stops after a minute. */
export const PLIVO_TIME_LIMIT_SECONDS = 14_400;

/** When a recording is asked for after it ended; later ones are for `core/recordings.ts`. */
export const COLLECT_AFTER_MS: readonly number[] = Object.freeze([3_000, 10_000, 30_000, 120_000]);

/** A recording Plivo still does not know after this long never was one. */
const GIVE_UP_MS = 24 * 3_600_000 + PLIVO_TIME_LIMIT_SECONDS * 1000;

const REQUEST_MS = 12_000;
const DOWNLOAD_MS = 300_000;

export interface PlivoAccount {
  authId: Secret;
  authToken: Secret;
}

export interface PlivoRecorderDeps {
  /** The Plivo keys of a receptionist, read at the moment of each request; undefined when it has none. */
  credentials(account: string): Promise<PlivoAccount | undefined>;
  /** The receptionist whose Plivo account the calls are on. */
  account: string;
  local: LocalRecordings;
  /** Test seams. */
  fetch?: typeof fetch;
  now?(): number;
  later?(fn: () => void, ms: number): void;
  /** The sound began this much before Plivo confirmed it, by Plivo's own clock; told once, when the file is here. */
  beganEarlier?(recordingId: string, byMs: number): Promise<void>;
  /** Receives failures, never anything the carrier sent. */
  warn?(error: unknown, message: string): void;
}

export interface PlivoRecorder extends CallRecorder {
  /** Brings a finished recording here and deletes Plivo's copy. `waiting`: not ready, or not deleted there yet. */
  collect(recordingId: string): Promise<'here' | 'waiting' | 'missing'>;
}

const later = (fn: () => void, ms: number): void => {
  setTimeout(fn, ms).unref();
};

const known = (host: string): boolean => /(?:^|\.)(?:plivo\.com|amazonaws\.com)$/.test(host);

/** Recordings running in this process, and since when: none is collected, even if Plivo lists it already. */
const running = new Map<string, number>();
/** One collection at a time for each recording. */
const collecting = new Map<string, Promise<'here' | 'waiting' | 'missing'>>();

export function createPlivoRecorder(deps: PlivoRecorderDeps): PlivoRecorder {
  const { local } = deps;
  const send = deps.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const now = deps.now ?? (() => Date.now());

  async function keysOf(account: string) {
    const keys = await deps.credentials(account);
    const id = keys?.authId.reveal() ?? '';
    if (keys === undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new CallRecorderError(
        'not_configured',
        'The Plivo account is not set up, so its recordings are not reached.',
      );
    }
    return { id, authorization: `Basic ${Buffer.from(`${id}:${keys.authToken.reveal()}`).toString('base64')}` };
  }

  /** One request to Plivo; `gone` for a 404. */
  async function ask(
    account: string,
    what: 'start' | 'stop' | 'delete' | 'fetch',
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, string | number>,
  ): Promise<{ gone: boolean; data: unknown }> {
    const { id, authorization } = await keysOf(account);
    let response: Response;
    try {
      response = await send(`https://api.plivo.com/v1/Account/${id}/${path}`, {
        method,
        headers: { authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_MS),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new CallRecorderError('unavailable', `The carrier could not be reached to ${what} the call recording.`);
    }
    if (response.ok) {
      const data: unknown = response.status === 204 ? undefined : await response.json().catch(() => undefined);
      return { gone: false, data };
    }
    await response.body?.cancel().catch(() => {});
    if (response.status === 404) return { gone: true, data: undefined };
    const refused = response.status < 500 && response.status !== 429;
    throw new CallRecorderError(
      refused ? 'refused' : 'unavailable',
      `The carrier did not ${what} the call recording (HTTP ${response.status}).`,
    );
  }

  const idOf = (id: string): string => {
    if (!LOCAL_RECORDING_ID.test(id)) throw new CallRecorderError('invalid', 'That is not a recording id.');
    return id;
  };

  /** Fetches the file itself. The keys go to Plivo's own hosts only. */
  async function download(account: string, id: string, address: unknown): Promise<boolean> {
    const keys = await keysOf(account);
    let url = new URL(`https://media.plivo.com/v1/Account/${keys.id}/Recording/${id}.mp3`);
    if (typeof address === 'string' && URL.canParse(address)) {
      const given = new URL(address);
      if (known(given.hostname) && !given.port && !given.username) {
        given.protocol = 'https:';
        url = given;
      }
    }
    let response: Response;
    try {
      response = await send(url, {
        headers: /(?:^|\.)plivo\.com$/.test(url.hostname) ? { authorization: keys.authorization } : {},
        redirect: 'follow',
        signal: AbortSignal.timeout(DOWNLOAD_MS),
      });
    } catch {
      throw new CallRecorderError('unavailable', 'The carrier could not be reached to fetch the call recording.');
    }
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel().catch(() => {});
      // The file can come a moment after its entry.
      if (response.status === 403 || response.status === 404) return false;
      throw new CallRecorderError('unavailable', `The carrier did not send the recording (HTTP ${response.status}).`);
    }
    const length = Number(response.headers.get('content-length') ?? Number.NaN);
    const whole =
      response.headers.get('content-encoding') === null && Number.isSafeInteger(length) ? length : undefined;
    return local.save(id, response.body as ReadableStream<Uint8Array>, whole);
  }

  async function collectOnce(id: string): Promise<'here' | 'waiting' | 'missing'> {
    const pending = local.pending(id);
    if (pending === undefined) return local.has(id) ? 'here' : 'missing';
    // One whose stop was never confirmed ends by Plivo's own limit.
    if (now() - (running.get(id) ?? Number.NEGATIVE_INFINITY) < PLIVO_TIME_LIMIT_SECONDS * 1000) return 'waiting';
    running.delete(id);
    const path = `Recording/${id}/`;
    if (!local.has(id)) {
      const entry = await ask(pending.account, 'fetch', 'GET', path);
      if (entry.gone) {
        if (now() - pending.beganAtMs < GIVE_UP_MS) return 'waiting';
        local.settle(id);
        return 'missing';
      }
      const said = entry.data as { recording_url?: unknown; recording_start_ms?: unknown } | null | undefined;
      if (!(await download(pending.account, id, said?.recording_url))) return local.pending(id) ? 'waiting' : 'missing';
      // Longer than a request may take is two clocks that differ, not a slow answer.
      const byMs = Math.round(pending.beganAtMs - Number(said?.recording_start_ms ?? Number.NaN));
      if (byMs > 0 && byMs <= REQUEST_MS) {
        await deps.beganEarlier?.(id, byMs).catch((error: unknown) => {
          deps.warn?.(error, 'the start of a recording could not be corrected');
        });
      }
    }
    await ask(pending.account, 'delete', 'DELETE', path);
    local.settle(id);
    return 'here';
  }

  function collect(id: string): Promise<'here' | 'waiting' | 'missing'> {
    const key = `${local.dir}/${idOf(id)}`;
    const going = collecting.get(key);
    if (going !== undefined) return going;
    const one = collectOnce(id).finally(() => collecting.delete(key));
    collecting.set(key, one);
    return one;
  }

  function collectSoon(id: string, attempt = 0): void {
    const ms = COLLECT_AFTER_MS[attempt];
    if (ms === undefined) return;
    (deps.later ?? later)(() => {
      void collect(id).then(
        (state) => {
          if (state === 'waiting') collectSoon(id, attempt + 1);
        },
        (error: unknown) => {
          deps.warn?.(error, 'a call recording could not be brought here yet');
          collectSoon(id, attempt + 1);
        },
      );
    }, ms);
  }

  return {
    fromAnnouncement: true,
    async start(callUuid) {
      const { data, gone } = await ask(deps.account, 'start', 'POST', `Call/${idOf(callUuid)}/Record/`, {
        time_limit: PLIVO_TIME_LIMIT_SECONDS,
        file_format: 'mp3',
        record_channel_type: 'stereo',
      });
      const id = z.object({ recording_id: z.string().regex(LOCAL_RECORDING_ID) }).safeParse(data);
      if (gone || !id.success) {
        // Something may be running that Cardea could never find again.
        if (!gone) await ask(deps.account, 'stop', 'DELETE', `Call/${callUuid}/Record/`).catch(() => {});
        throw new CallRecorderError('unavailable', 'The carrier started no recording with a usable id.');
      }
      const recordingId = id.data.recording_id;
      try {
        local.begin(recordingId, deps.account);
      } catch (error) {
        await ask(deps.account, 'stop', 'DELETE', `Call/${callUuid}/Record/`).catch(() => {});
        await ask(deps.account, 'delete', 'DELETE', `Recording/${recordingId}/`).catch(() => {});
        throw error;
      }
      running.set(recordingId, now());
      return { recordingId };
    },
    async stop(callUuid, recordingId) {
      idOf(recordingId);
      // Gone already: the call ended, and its recording with it.
      await ask(deps.account, 'stop', 'DELETE', `Call/${idOf(callUuid)}/Record/`);
      if (running.delete(recordingId)) collectSoon(recordingId);
    },
    async delete(recordingId) {
      const account = local.pending(idOf(recordingId))?.account ?? deps.account;
      await ask(account, 'delete', 'DELETE', `Recording/${recordingId}/`);
    },
    async fetch(recordingId, opts = {}) {
      idOf(recordingId);
      if (!local.has(recordingId)) {
        const state = await collect(recordingId);
        if (state === 'waiting') {
          throw new CallRecorderError('not_ready', 'The phone company has not handed the recording over yet.');
        }
        if (state === 'missing' || !local.has(recordingId)) {
          throw new CallRecorderError('missing', 'The phone company has no recording of this call.');
        }
      }
      return local.read(recordingId, opts.range);
    },
    collect,
  };
}
