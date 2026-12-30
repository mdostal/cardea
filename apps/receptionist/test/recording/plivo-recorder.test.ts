// PANT-3736: a Plivo call is recorded at Plivo with both sides apart, brought to this computer and deleted there,
// against a scripted stand-in of Plivo's API. No network, no real call, invented ids only.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eraseRecording } from '../../src/data-handling/recordings.js';
import { LocalRecordings } from '../../src/recording/local-recordings.js';
import { createPlivoRecorder, PLIVO_TIME_LIMIT_SECONDS } from '../../src/recording/plivo-recorder.js';
import { fakePlivoRecordings, PLIVO_ACCOUNT } from '../support/fake-plivo-recordings.js';

const root = mkdtempSync(join(tmpdir(), 'cardea-plivo-rec-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const CALL = '11111111-2222-4333-8444-555555555555';
const DAY = 86_400_000;

let n = 0;
let dir: string;
let fake: ReturnType<typeof fakePlivoRecordings>;
let waiting: { fn: () => void; ms: number }[];
let now: number;
beforeEach(() => {
  dir = join(root, `r${++n}`);
  mkdirSync(dir);
  fake = fakePlivoRecordings();
  waiting = [];
  now = Date.now();
});

function recorder(keys = true) {
  const asked: string[] = [];
  const earlier: number[] = [];
  const made = createPlivoRecorder({
    credentials: async (account) => {
      asked.push(account);
      return keys ? { authId: Secret.of(PLIVO_ACCOUNT.id), authToken: Secret.of(PLIVO_ACCOUNT.token) } : undefined;
    },
    account: 'front-desk',
    local: new LocalRecordings(dir),
    fetch: fake.fetch,
    now: () => now,
    later: (fn, ms) => void waiting.push({ fn, ms }),
    beganEarlier: async (_id, byMs) => void earlier.push(byMs),
  });
  return { ...made, asked, earlier };
}
const files = () => (existsSync(join(dir, 'recordings')) ? readdirSync(join(dir, 'recordings')).sort() : []);
const text = async (body: ReadableStream<Uint8Array>) => Buffer.from(await new Response(body).arrayBuffer());

describe('a recording on a Plivo line', () => {
  it('asks for both sides apart and longer than a minute, brings the file here and deletes the copy there', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    expect(fake.made.get(recordingId)?.body).toEqual({
      time_limit: PLIVO_TIME_LIMIT_SECONDS,
      file_format: 'mp3',
      record_channel_type: 'stereo',
    });
    expect(files()).toEqual([`${recordingId}.pending`]);
    // Still running: nothing is asked for.
    expect(await r.collect(recordingId)).toBe('waiting');
    expect(fake.log).toHaveLength(1);

    await r.stop(CALL, recordingId);
    expect(waiting.map(({ ms }) => ms)).toEqual([3_000]);
    expect(await r.collect(recordingId)).toBe('here');
    expect(files()).toEqual([`${recordingId}.mp3`]);
    expect(fake.made.size).toBe(0);
    const path = join(dir, 'recordings', `${recordingId}.mp3`);
    expect(readFileSync(path)).toEqual(fake.state.file);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    // The address came as http; the keys never travel in the clear.
    expect(fake.log).toContain('FILE https://media.plivo.com');
  });

  it('says once how long before its answer Plivo had begun, and believes no other clock', async () => {
    const r = recorder();
    for (const [startMs, told] of [
      [(began: number) => String(began - 2_400), [2_400]],
      [(began: number) => began + 900, []],
      [(began: number) => began - 60_000, []],
      [() => 'soon', []],
    ] as const) {
      r.earlier.length = 0;
      const { recordingId } = await r.start(CALL);
      const began = new LocalRecordings(dir).pending(recordingId)?.beganAtMs ?? 0;
      fake.state.startMs = startMs(Math.round(began));
      await r.stop(CALL, recordingId);
      expect(await r.collect(recordingId)).toBe('here');
      expect(await r.collect(recordingId)).toBe('here');
      expect(r.earlier.map((ms) => Math.round(ms / 10) * 10)).toEqual(told);
    }
  });

  it('plays from this computer without the keys, whole or in part', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    await r.stop(CALL, recordingId);
    await r.collect(recordingId);
    const later = recorder(false);
    const whole = await later.fetch?.(recordingId);
    expect(whole).toMatchObject({ status: 200, contentType: 'audio/mpeg', contentLength: fake.state.file.length });
    expect(await text(whole?.body as ReadableStream<Uint8Array>)).toEqual(fake.state.file);
    const part = await later.fetch?.(recordingId, { range: 'bytes=3-6' });
    expect(part).toMatchObject({ status: 206, contentRange: `bytes 3-6/${fake.state.file.length}`, contentLength: 4 });
    expect((await text(part?.body as ReadableStream<Uint8Array>)).toString()).toBe('two ');
    expect(later.asked).toEqual([]);
  });

  it('a stop after the caller hung up is a stop; asked twice, it is collected once', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    fake.hangUp(CALL);
    await r.stop(CALL, recordingId);
    await r.stop(CALL, recordingId);
    expect(waiting).toHaveLength(1);
  });

  it('says that it is not ready, tries again later, and gives up on one Plivo never had', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    await r.stop(CALL, recordingId);
    fake.state.lateBy = 1;
    waiting.shift()?.fn();
    await expect.poll(() => waiting.map(({ ms }) => ms)).toEqual([10_000]);
    fake.state.lateBy = 1;
    await expect(r.fetch?.(recordingId)).rejects.toMatchObject({ kind: 'not_ready' });
    fake.made.clear();
    await expect(r.fetch?.(recordingId)).rejects.toMatchObject({ kind: 'not_ready' });
    now += 2 * DAY;
    await expect(r.fetch?.(recordingId)).rejects.toMatchObject({ kind: 'missing' });
    expect(files()).toEqual([]);
  });

  it('an error page is not taken for a recording, and the copy there stays', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    await r.stop(CALL, recordingId);
    fake.state.file = Buffer.from('<html>try later</html>');
    await expect(r.collect(recordingId)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(files()).toEqual([`${recordingId}.pending`]);
    expect(fake.made.size).toBe(1);
  });

  it('a copy that could not be deleted is remembered until it is', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    await r.stop(CALL, recordingId);
    fake.state.fail.set('DELETE Recording/{id}/', 500);
    await expect(r.collect(recordingId)).rejects.toMatchObject({ kind: 'unavailable' });
    expect(files()).toEqual([`${recordingId}.mp3`, `${recordingId}.pending`]);
    fake.state.fail.clear();
    expect(await r.collect(recordingId)).toBe('here');
    expect(fake.log.filter((line) => line.startsWith('FILE'))).toHaveLength(1);
  });

  it('the keys go to Plivo only, whatever address it names', async () => {
    const r = recorder();
    const { recordingId } = await r.start(CALL);
    await r.stop(CALL, recordingId);
    fake.state.address = () => 'https://recordings.example.com/a.mp3';
    expect(await r.collect(recordingId)).toBe('here');
    expect(fake.log).toContain('FILE https://media.plivo.com');
    expect(fake.log.join()).not.toContain('example.com');
  });

  it('a refused start quotes nothing, and an id that is no id is stopped again', async () => {
    const r = recorder();
    fake.state.fail.set('POST Call/{id}/Record/', 403);
    const refused = await r.start(CALL).catch((error: Error) => error);
    expect(refused).toMatchObject({ kind: 'refused' });
    expect(String(refused)).not.toContain('scripted');
    expect(files()).toEqual([]);
    await expect(r.start('../Recording')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(r.fetch?.('../../x')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(recorder(false).start(CALL)).rejects.toMatchObject({ kind: 'not_configured' });
  });

  it('erasing deletes the file here; while the carrier has a copy, that one first', async () => {
    const r = recorder();
    const erase = (id: string) => eraseRecording({ dir, erasers: () => r }, { channelId: 'channel.phone-plivo' }, id);
    const one = await r.start(CALL);
    await r.stop(CALL, one.recordingId);
    await r.collect(one.recordingId);
    const before = fake.log.length;
    expect(await erase(one.recordingId)).toBe('deleted');
    expect(files()).toEqual([]);
    expect(fake.log).toHaveLength(before);

    const two = await r.start(CALL);
    await r.stop(CALL, two.recordingId);
    fake.state.fail.set('DELETE Recording/{id}/', 500);
    await expect(erase(two.recordingId)).rejects.toThrow('could not be reached');
    expect(files()).toEqual([`${two.recordingId}.pending`]);
    fake.state.fail.clear();
    expect(await erase(two.recordingId)).toBe('deleted');
    expect(files()).toEqual([]);
    expect(fake.made.size).toBe(0);
  });

  it('a recording erased while it arrives is not kept', async () => {
    const local = new LocalRecordings(dir);
    local.begin('rec-1', 'front-desk');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.from('ID3 first half'));
        local.delete('rec-1');
        controller.enqueue(Buffer.from('second half'));
        controller.close();
      },
    });
    expect(await local.save('rec-1', body)).toBe(false);
    expect(files()).toEqual([]);
  });

  it('a recordings folder that is a link is left alone', () => {
    const elsewhere = join(root, `elsewhere${n}`);
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, 'rec-1.mp3'), 'ID3');
    symlinkSync(elsewhere, join(dir, 'recordings'));
    const local = new LocalRecordings(dir);
    expect(local.has('rec-1')).toBe(false);
    expect(local.delete('rec-1')).toBe(false);
    expect(() => local.begin('rec-2', 'front-desk')).toThrow();
    expect(readdirSync(elsewhere)).toEqual(['rec-1.mp3']);
  });
});
