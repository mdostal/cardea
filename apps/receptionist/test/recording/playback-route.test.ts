// S7.41, S7.42 (s7-recording-playback): the recording playback route is on the operator listener
// only, closed behind the token, and refused without `read_sensitive` or the receptionist; a range
// request answers 206, whether the carrier cut the range or sent the whole recording.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TokenRecord } from '../../src/home/token.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createPublicServer } from '../../src/http/public.js';
import { recordingPlaybackMount } from '../../src/http/recording-playback.js';
import { callsRecordingFetchOperation } from '../../src/operations/ops/calls-recording.js';
import type { OperationContext, OperationServices } from '../../src/operations/types.js';
import type { RecordingAudio } from '../../src/recording/host.js';
import type { PlayOptions, RecordingPlay } from '../../src/recording/playback.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from '../http/support.js';
import { makeHome } from '../store/fixtures.js';

const AUDIO = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
const URL_OF = (slug: string, id: string) => `/api/v1/calls/${slug}/${id}/recording`;

const TOKENS: Record<string, TokenRecord> = {
  'token-read-only-0000000001': { id: 'tok_read', scopes: ['read'], receptionists: 'all' },
  'token-sensitive-annex-0001': { id: 'tok_annex', scopes: ['read', 'read_sensitive'], receptionists: ['annex'] },
  'token-sensitive-studio-001': { id: 'tok_studio', scopes: ['read', 'read_sensitive'], receptionists: ['studio'] },
};

function body(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** A carrier that cuts the range itself, or (`whole`) one that always sends the whole recording. */
function carrier(mode: 'ranges' | 'whole') {
  const asked: PlayOptions[] = [];
  const play = async (_home: unknown, _slug: string, callId: string, opts: PlayOptions): Promise<RecordingPlay> => {
    asked.push(opts);
    if (callId === 'call-none') return { kind: 'no_call' };
    if (callId === 'call-text') return { kind: 'no_audio' };
    const match = /^bytes=(\d+)-(\d*)$/.exec(opts.range ?? '');
    if (mode === 'whole' || match === null) {
      const audio: RecordingAudio = {
        status: 200,
        contentType: 'audio/mpeg',
        contentLength: AUDIO.length,
        body: body(AUDIO),
      };
      return { kind: 'audio', audio };
    }
    const start = Number(match[1]);
    const end = match[2] === '' ? AUDIO.length - 1 : Number(match[2]);
    const audio: RecordingAudio = {
      status: 206,
      contentType: 'audio/mpeg',
      contentLength: end - start + 1,
      contentRange: `bytes ${start}-${end}/${AUDIO.length}`,
      body: body(AUDIO.subarray(start, end + 1)),
    };
    return { kind: 'audio', audio };
  };
  return { asked, play };
}

function server(mode: 'ranges' | 'whole' = 'ranges') {
  const fake = carrier(mode);
  const app = createOperatorServer({
    version: '9.9.9-test',
    host: '127.0.0.1',
    port: 0,
    logger: captureLogger().log,
    api: {
      readToken: async () => TOKEN,
      listReceptionists: async () => RECEPTIONISTS,
      resolveBearer: async (presented) =>
        presented === TOKEN
          ? { id: 'tok_operator', scopes: ['read', 'read_sensitive', 'write', 'admin'], receptionists: 'all' }
          : TOKENS[presented],
    },
    recordings: recordingPlaybackMount({ home: makeHome(), play: fake.play as never }),
  });
  return { app: track(app), asked: fake.asked };
}

describe('S7.41: the playback route refuses a caller who may not hear the call', () => {
  it('needs the token, read_sensitive and the receptionist; the carrier is not asked otherwise', async () => {
    const { app, asked } = server();
    const get = (headers: Record<string, string> = {}, url = URL_OF('studio', 'call-1')) =>
      app.inject({ method: 'GET', url, headers });

    expect((await get()).statusCode).toBe(401);
    // A token in the query string is not a token.
    expect((await get({}, `${URL_OF('studio', 'call-1')}?token=${TOKEN}`)).statusCode).toBe(401);
    expect((await get(bearer('token-read-only-0000000001'))).statusCode).toBe(403);
    expect((await get(bearer('token-sensitive-annex-0001'))).statusCode).toBe(403);
    expect(asked).toEqual([]);

    const allowed = await get(bearer('token-sensitive-studio-001'));
    expect(allowed.statusCode).toBe(200);
    expect(allowed.headers['content-type']).toBe('audio/mpeg');
    expect(allowed.headers['accept-ranges']).toBe('bytes');
    expect(allowed.rawPayload.equals(AUDIO)).toBe(true);
    expect((await get(bearer(TOKEN))).statusCode).toBe(200);
  });

  it('answers 404 for no such call and for a call kept as text only', async () => {
    const { app } = server();
    const none = await app.inject({ method: 'GET', url: URL_OF('studio', 'call-none'), headers: bearer(TOKEN) });
    expect(none.statusCode).toBe(404);
    const text = await app.inject({ method: 'GET', url: URL_OF('studio', 'call-text'), headers: bearer(TOKEN) });
    expect([text.statusCode, text.json()]).toEqual([404, { error: 'no_audio' }]);
  });

  it('is not on the public listener', async () => {
    const pub = track(createPublicServer());
    const reply = await pub.inject({ method: 'GET', url: URL_OF('studio', 'call-1'), headers: bearer(TOKEN) });
    expect(reply.statusCode).toBe(404);
    expect(reply.headers['content-type'] ?? '').not.toMatch(/audio/);
  });
});

describe('S7.42: a range request answers 206', () => {
  it('passes on the range the carrier cut', async () => {
    const { app, asked } = server('ranges');
    const reply = await app.inject({
      method: 'GET',
      url: URL_OF('studio', 'call-1'),
      headers: { ...bearer(TOKEN), range: 'bytes=10-19' },
    });
    expect(reply.statusCode).toBe(206);
    expect(reply.headers['content-range']).toBe('bytes 10-19/100');
    expect(reply.rawPayload.equals(AUDIO.subarray(10, 20))).toBe(true);
    expect(asked[0]?.range).toBe('bytes=10-19');
  });

  it('cuts the range itself when the carrier sent the whole recording', async () => {
    const { app } = server('whole');
    const get = (range: string) =>
      app.inject({ method: 'GET', url: URL_OF('studio', 'call-1'), headers: { ...bearer(TOKEN), range } });
    const open = await get('bytes=90-');
    expect(open.statusCode).toBe(206);
    expect(open.headers['content-range']).toBe('bytes 90-99/100');
    expect(open.rawPayload.equals(AUDIO.subarray(90))).toBe(true);
    const suffix = await get('bytes=-5');
    expect([suffix.statusCode, suffix.headers['content-range']]).toEqual([206, 'bytes 95-99/100']);
    const past = await get('bytes=200-');
    expect([past.statusCode, past.headers['content-range']]).toEqual([416, 'bytes */100']);
  });
});

describe('calls.recording.fetch writes the recording to a private file', () => {
  it('streams the audio to --out with mode 0600', async () => {
    const home = makeHome();
    const out = join(home, 'exports', 'call-1.mp3');
    const services = {
      listReceptionists: async () => [{ slug: 'studio' }],
      recordingPlayback: async (_h: unknown, _s: string, id: string) => await carrier('whole').play(_h, _s, id, {}),
    } as unknown as OperationServices;
    const ctx = { home, actor: 'operator', via: 'cli', services } as unknown as OperationContext;
    const result = await callsRecordingFetchOperation.handler(ctx, { id: 'call-1', out });
    expect(result).toEqual({ call_id: 'call-1', file: out, bytes: 100 });
    expect(readFileSync(out).equals(AUDIO)).toBe(true);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    await expect(callsRecordingFetchOperation.handler(ctx, { id: 'call-text', out })).rejects.toThrow(
      /only its transcript/,
    );
  });
});
