// A scripted stand-in for Plivo's recording API (PANT-3736), as its documentation describes it: it refuses a start
// without `time_limit`, asks for the account's keys on every request, lists a recording only once its call or the
// recording ended, and forgets one that was deleted. The file is a few bytes that begin like an MP3.
import { randomUUID } from 'node:crypto';

export const PLIVO_ACCOUNT = { id: 'MAEXAMPLE0000000000', token: 'example-token' };
const AUTH = `Basic ${Buffer.from(`${PLIVO_ACCOUNT.id}:${PLIVO_ACCOUNT.token}`).toString('base64')}`;

interface Made {
  call: string;
  running: boolean;
  body: Record<string, unknown>;
}

export function fakePlivoRecordings(auth: string = AUTH) {
  const made = new Map<string, Made>();
  const log: string[] = [];
  const state = {
    /** Answers this status to the next requests whose log line starts with the key. */
    fail: new Map<string, number>(),
    /** What it says of when the sound began. */
    startMs: undefined as unknown,
    /** The file is served only after this many tries. */
    lateBy: 0,
    file: Buffer.concat([Buffer.from('ID3'), Buffer.from('two sides of an invented call')]),
    address: (id: string) => `http://media.plivo.com/v1/Account/any/Recording/${id}.mp3`,
  };
  const answer = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response | undefined> => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const media = /\/Recording\/([^/]+)\.mp3$/.exec(url.pathname);
    const path = url.pathname.split('/').slice(4).join('/');
    const recording = /^Recording\/([^/]+)\/$/.exec(path);
    const call = /^Call\/([^/]+)\/Record\/$/.exec(path);
    if (!media && !recording && !call) return undefined;
    const line = media ? `FILE ${url.protocol}//${url.hostname}` : `${method} ${path.replace(/[^/]*\d[^/]*/, '{id}')}`;
    log.push(line);
    const failing = state.fail.get(line);
    if (failing !== undefined) return new Response('{"error":"scripted"}', { status: failing });
    if (new Headers(init.headers).get('authorization') !== auth) return new Response('', { status: 401 });
    if (call) {
      const id = call[1] as string;
      if (method === 'DELETE') {
        const on = [...made.values()].filter((one) => one.call === id && one.running);
        for (const one of on) one.running = false;
        return new Response(null, { status: on.length > 0 ? 204 : 404 });
      }
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      if (!(Number(body.time_limit) > 60)) return new Response('{"error":"time_limit"}', { status: 400 });
      const recordingId = randomUUID();
      made.set(recordingId, { call: id, running: true, body });
      return Response.json({
        recording_id: recordingId,
        url: state.address(recordingId),
        message: 'call recording started',
      });
    }
    const id = (media ?? recording)?.[1] as string;
    const found = made.get(id);
    if (found === undefined || found.running) return new Response('', { status: 404 });
    if (media) {
      if (state.lateBy > 0) {
        state.lateBy -= 1;
        return new Response('', { status: 404 });
      }
      return new Response(state.file, {
        headers: { 'content-type': 'audio/mpeg', 'content-length': `${state.file.length}` },
      });
    }
    if (method === 'DELETE') {
      made.delete(id);
      return new Response(null, { status: 204 });
    }
    return Response.json({ recording_id: id, recording_url: state.address(id), recording_start_ms: state.startMs });
  };
  return {
    ...state,
    state,
    made,
    log,
    answer,
    /** The caller hung up: Plivo ends what it was recording of the call. */
    hangUp(call: string) {
      for (const one of made.values()) if (one.call === call) one.running = false;
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const response = await answer(input, init);
      if (response === undefined) throw new Error('not a recording request');
      return response;
    }) as typeof fetch,
  };
}
