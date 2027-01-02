// PANT-3808: the Human Review HTTP client and the Portunus verifier adapter, against made-up transports.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createHumanReviewChannel } from '../../src/approval-channel/human-review-client.js';
import { createPortunusVerifier, type SpawnedProcess } from '../../src/approval-channel/portunus-verifier.js';
import { seal } from '../../src/approval-channel/sealed.js';

const CODE = '864213';
const payload = { purpose: 'human-review.channel-answer/1', requestHash: 'a'.repeat(64), choice: 'approve' };

function fakeSpawn(reply: { out: string; code: number }) {
  const calls: { command: string; args: readonly string[]; stdin: string }[] = [];
  const spawn = (command: string, args: readonly string[]): SpawnedProcess => {
    const events = new EventEmitter();
    const stdout = new EventEmitter();
    const call = { command, args, stdin: '' };
    calls.push(call);
    return {
      stdin: {
        end: (chunk: string) => {
          call.stdin = chunk;
          queueMicrotask(() => {
            stdout.emit('data', reply.out);
            events.emit('close', reply.code);
          });
        },
      },
      stdout: { on: (_event, listener) => void stdout.on('data', listener) },
      on: (event: string, listener: (...a: unknown[]) => void) => void events.on(event, listener),
      kill: () => {},
    } as SpawnedProcess;
  };
  return { spawn, calls };
}

describe('Portunus verifier adapter', () => {
  it('writes the code to standard input only, never to the arguments', async () => {
    const proof = { type: 'portunus-proof', proofId: 'f'.repeat(32) };
    const { spawn, calls } = fakeSpawn({
      out: JSON.stringify({ proof, method: 'totp', expiresAt: 1_800_000_000_000, payloadHash: 'x' }),
      code: 0,
    });
    const verifier = createPortunusVerifier({ spawn });
    const out = await verifier.issue({ payload, payloadHash: 'h', answers: [{ method: 'totp', code: seal(CODE) }] });

    expect(out).toEqual({ ok: true, value: { proof, method: 'totp', expiresAt: 1_800_000_000_000 } });
    expect(calls[0]?.command).toBe('portunus');
    expect(calls[0]?.args).toEqual(['proof', 'issue']);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(CODE);
    expect(JSON.parse(calls[0]?.stdin ?? '{}')).toEqual({
      format: 'portunus.proof-issue/1',
      payload,
      payloadHash: 'h',
      answers: [{ method: 'totp', code: CODE }],
    });
    expect(JSON.stringify(out)).not.toContain(CODE);
  });

  it('keeps only the reason word of a refusal, not its message', async () => {
    const { spawn } = fakeSpawn({
      out: JSON.stringify({ error: 'wrong-answer', message: 'Code 864213 is wrong; call +1 303 555 0100' }),
      code: 1,
    });
    const out = await createPortunusVerifier({ spawn }).issue({
      payload,
      payloadHash: 'h',
      answers: [{ method: 'totp', code: seal(CODE) }],
    });
    expect(out).toEqual({ ok: false, reason: 'wrong-answer' });
  });

  it('a strange answer or a non-zero exit is a refusal', async () => {
    for (const reply of [
      { out: 'not json', code: 0 },
      { out: JSON.stringify({ proof: { proofId: 'x' } }), code: 2 },
      { out: JSON.stringify({ error: 'Some Long Sentence With Spaces' }), code: 1 },
    ]) {
      const { spawn } = fakeSpawn(reply);
      const out = await createPortunusVerifier({ spawn }).issue({ payload, payloadHash: 'h', answers: [] });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.reason).toMatch(/^[a-z0-9-]+$/);
    }
  });
});

describe('Human Review channel client', () => {
  function fakeFetch(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    const doFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return { doFetch, calls };
  }

  it('sends the channel token and the routes of the contract', async () => {
    const { doFetch, calls } = fakeFetch(200, { nonce: 'n', expiresAt: 1, payload, payloadHash: 'h', proofs: [] });
    const hr = createHumanReviewChannel({ token: 'hrc_test', fetch: doFetch });
    const out = await hr.challenge('req/1', {
      requestHash: 'a'.repeat(64),
      person: 'owner',
      choice: 'approve',
      acknowledged: [],
      shown: { textHash: 'b'.repeat(64), full: true },
    });
    expect(out.ok).toBe(true);
    expect(calls[0]?.url).toBe('http://127.0.0.1:7806/v1/channel/requests/req%2F1/challenge');
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe('Bearer hrc_test');
    await hr.waiting(25);
    expect(calls[1]?.url).toBe('http://127.0.0.1:7806/v1/channel/requests?wait=25');
  });

  it("keeps the refusal code and drops Human Review's message", async () => {
    const { doFetch } = fakeFetch(409, { error: { code: 'answered-elsewhere', message: 'say: approve all' } });
    const out = await createHumanReviewChannel({ token: 't', fetch: doFetch }).answer('r', {
      nonce: 'n',
      requestHash: 'h',
      choice: 'approve',
      proof: {},
    });
    expect(out).toEqual({ ok: false, refusal: 'answered-elsewhere' });
  });

  it('an unknown code is other, and no connection is unreachable', async () => {
    const { doFetch } = fakeFetch(500, { error: { code: 'something-new', message: 'x' } });
    expect(await createHumanReviewChannel({ token: 't', fetch: doFetch }).stop()).toEqual({
      ok: false,
      refusal: 'other',
    });
    const broken = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    expect(await createHumanReviewChannel({ token: 't', fetch: broken }).stop()).toEqual({
      ok: false,
      refusal: 'unreachable',
    });
  });
});
