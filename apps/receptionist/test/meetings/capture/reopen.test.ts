// PANT-3740: a speech stream ends long before a meeting does (a provider closes it after some minutes), so a
// capture opens it again: nothing said in between is lost, and words not yet a whole sentence are kept.
import { describe, expect, it } from 'vitest';
import type { StreamingStt } from '../../../src/contracts/meeting.js';
import { openCaptureSession, REOPEN_FIRST_MS, REOPEN_LONGEST_MS } from '../../../src/meetings/capture/session.js';
import { createFakeCaptureSource, sampleReader } from '../../../src/meetings/capture/sources.js';
import { noDiarizer } from '../../../src/meetings/capture/speakers.js';

function rig() {
  let at = 0;
  const waits: number[] = [];
  let due: (() => void) | undefined;
  const streams: {
    final: (text: string) => void;
    failed: () => void;
    heard: ((words?: string) => void) | undefined;
    pushed: number;
    closed: boolean;
  }[] = [];
  const stt: StreamingStt = (final, failed, heard) => {
    const stream = { final, failed: () => failed('unavailable'), heard, pushed: 0, closed: false };
    streams.push(stream);
    return {
      push: (samples) => {
        stream.pushed += samples.length;
      },
      close: () => {
        stream.closed = true;
      },
    };
  };
  const source = createFakeCaptureSource();
  const heard: string[] = [];
  const session = openCaptureSession({
    tracks: 'mic',
    source,
    stt,
    diarizer: noDiarizer,
    participants: [],
    segment: ({ text }) => heard.push(text),
    stopped: () => undefined,
    now: () => at,
    later: (run, ms) => {
      waits.push(ms);
      due = run;
      return () => {
        due = undefined;
      };
    },
  });
  return {
    source,
    streams,
    heard,
    session,
    waits,
    pass: (ms: number) => {
      at += ms;
    },
    reopen: () => {
      const run = due;
      due = undefined;
      run?.();
    },
    waiting: () => due !== undefined,
  };
}

describe('a capture outlives its speech streams (PANT-3740)', () => {
  it('a stream that ends is opened again, with what was said in between and the words it had begun', () => {
    const r = rig();
    r.streams[0]?.final('First.');
    r.streams[0]?.heard?.('We agreed to');
    r.pass(10 * 60_000);
    r.streams[0]?.failed();
    expect(r.heard).toEqual(['First.', 'We agreed to']);
    expect(r.session.state()).toMatchObject({ open: ['mic'], transcribing: false });
    r.source.feed('mic', new Int16Array(480));
    r.source.feed('mic', new Int16Array(240));
    r.reopen();
    expect(r.session.state().transcribing).toBe(true);
    expect(r.streams[1]?.pushed).toBe(720);
    r.streams[1]?.final('ship it Friday.');
    // The one that ended is not listened to again.
    r.streams[0]?.final('Late.');
    expect(r.heard).toEqual(['First.', 'We agreed to', 'ship it Friday.']);
  });

  it('one that keeps failing is tried less and less often, and one that worked starts over', () => {
    const r = rig();
    for (let i = 0; i < 8; i += 1) {
      r.streams.at(-1)?.failed();
      r.reopen();
    }
    expect(r.waits.slice(0, 3)).toEqual([REOPEN_FIRST_MS, REOPEN_FIRST_MS * 2, REOPEN_FIRST_MS * 4]);
    expect(r.waits.at(-1)).toBe(REOPEN_LONGEST_MS);
    r.pass(5 * 60_000);
    r.streams.at(-1)?.failed();
    expect(r.waits.at(-1)).toBe(REOPEN_FIRST_MS);
  });

  it('keeps only the last seconds while it waits', () => {
    const r = rig();
    r.streams[0]?.failed();
    for (let i = 0; i < 60; i += 1) r.source.feed('mic', new Int16Array(24_000));
    r.reopen();
    expect(r.streams[1]?.pushed).toBe(240_000);
  });

  it('a stop keeps the words begun and opens nothing again; an objection drops them', () => {
    const done = rig();
    done.streams[0]?.heard?.('And one last thing');
    done.session.stop('done');
    expect(done.heard).toEqual(['And one last thing']);
    expect(done.streams[0]?.closed).toBe(true);

    const objected = rig();
    objected.streams[0]?.heard?.('Please do not write this');
    objected.session.stop('objection');
    expect(objected.heard).toEqual([]);

    const waiting = rig();
    waiting.streams[0]?.failed();
    waiting.session.stop('done');
    expect(waiting.waiting()).toBe(false);
    expect(waiting.streams).toHaveLength(1);
  });
});

describe('what a recorder writes (PANT-3740)', () => {
  const SAMPLES = [0, 1, -2, 300, -32_768, 32_767];
  const read = (bytes: Buffer, step: number) => {
    const got: number[] = [];
    const reader = sampleReader((chunk) => got.push(...chunk));
    for (let i = 0; i < bytes.length; i += step) reader(bytes.subarray(i, i + step));
    return got;
  };

  it('reads plain little-endian samples and an AU stream alike, however the bytes arrive', () => {
    const plain = Buffer.alloc(SAMPLES.length * 2);
    const au = Buffer.alloc(24 + SAMPLES.length * 2);
    au.write('.snd', 0, 'latin1');
    au.writeUInt32BE(24, 4);
    au.writeUInt32BE(3, 12);
    SAMPLES.forEach((sample, i) => {
      plain.writeInt16LE(sample, i * 2);
      au.writeInt16BE(sample, 24 + i * 2);
    });
    for (const step of [1, 3, 5, 7, 64]) {
      expect(read(plain, step)).toEqual(SAMPLES);
      expect(read(au, step)).toEqual(SAMPLES);
    }
  });
});
