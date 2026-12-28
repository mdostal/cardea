// The capture source adapters (PANT-2762): where the two tracks come from on Linux. PipeWire first
// (`pw-record`), PulseAudio as the fallback (`parec`); both are run as a child process that writes raw
// 24 kHz mono 16-bit samples to its standard output. The room track is the monitor of the default output
// (what the meeting app plays), the mic track the default input.
//
// macOS (ScreenCaptureKit) is a later story. Nothing here is run under CARDEA_TEST; tests pass a fake.
import { type ChildProcess, spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  CAPTURE_SAMPLE_RATE,
  type CaptureSource,
  type CaptureSourceId,
  type CaptureStream,
  type CaptureTrack,
} from './types.js';

/** The program and arguments that write one track to standard output. */
export const CAPTURE_COMMANDS: Readonly<Record<CaptureSourceId, Readonly<Record<CaptureTrack, readonly string[]>>>> =
  Object.freeze({
    pipewire: {
      room: [
        'pw-record',
        '--rate',
        String(CAPTURE_SAMPLE_RATE),
        '--channels',
        '1',
        '--format',
        's16',
        '-P',
        '{ stream.capture.sink = true }',
        '-',
      ],
      mic: ['pw-record', '--rate', String(CAPTURE_SAMPLE_RATE), '--channels', '1', '--format', 's16', '-'],
    },
    pulse: {
      room: [
        'parec',
        '--raw',
        `--rate=${CAPTURE_SAMPLE_RATE}`,
        '--channels=1',
        '--format=s16le',
        '--device=@DEFAULT_MONITOR@',
      ],
      mic: [
        'parec',
        '--raw',
        `--rate=${CAPTURE_SAMPLE_RATE}`,
        '--channels=1',
        '--format=s16le',
        '--device=@DEFAULT_SOURCE@',
      ],
    },
  });

/** True when `program` is an executable file on `PATH`. */
export function onPath(program: string, path: string | undefined = process.env.PATH): boolean {
  for (const dir of (path ?? '').split(delimiter)) {
    if (!dir) continue;
    try {
      accessSync(join(dir, program), constants.X_OK);
      return true;
    } catch {
      // not in this directory
    }
  }
  return false;
}

/**
 * The source to use: the one asked for when its program is here, else PipeWire, else PulseAudio.
 * Undefined when this machine has neither, or is not Linux.
 */
export function pickCaptureSource(
  wanted: CaptureSourceId | 'auto',
  machine: { platform: NodeJS.Platform; has: (program: string) => boolean } = {
    platform: process.platform,
    has: (program) => onPath(program),
  },
): CaptureSourceId | undefined {
  if (machine.platform !== 'linux') return undefined;
  const order: readonly CaptureSourceId[] = wanted === 'auto' ? ['pipewire', 'pulse'] : [wanted];
  return order.find((id) => machine.has(CAPTURE_COMMANDS[id].room[0] as string));
}

/** The start of a Sun AU stream, which newer PipeWire writes before the samples, themselves then big-endian. */
const AU_MAGIC = Buffer.from('.snd');
const AU_HEADER_BYTES = 24;

/**
 * Reads 16-bit samples from what a recorder writes (PANT-3740). `pw-record -` gives plain little-endian samples on
 * older PipeWire and an AU stream on newer (seen on 1.6): read as plain ones, those are noise nobody can transcribe.
 */
export function sampleReader(samples: (chunk: Int16Array) => void): (data: Buffer) => void {
  let held: Buffer = Buffer.alloc(0);
  /** Undefined until the first bytes said which of the two it is. */
  let big: boolean | undefined;
  let skip = 0;
  return (data) => {
    held = held.length > 0 ? Buffer.concat([held, data]) : data;
    if (big === undefined) {
      if (held.length < AU_MAGIC.length) return;
      big = held.subarray(0, AU_MAGIC.length).equals(AU_MAGIC);
      if (big && held.length < AU_HEADER_BYTES) {
        big = undefined;
        return;
      }
      if (big) skip = Math.max(AU_HEADER_BYTES, held.readUInt32BE(4));
    }
    if (skip > 0) {
      const dropped = Math.min(skip, held.length);
      held = held.subarray(dropped);
      skip -= dropped;
    }
    const count = held.length >> 1;
    if (count === 0) return;
    const chunk = new Int16Array(count);
    for (let i = 0; i < count; i += 1) chunk[i] = big ? held.readInt16BE(i * 2) : held.readInt16LE(i * 2);
    held = held.subarray(count * 2);
    samples(chunk);
  };
}

/** A track read from a child process; `close` kills it and drops whatever it still writes. */
function processTrack(
  argv: readonly string[],
  samples: (chunk: Int16Array) => void,
  ended: () => void,
  run: typeof spawn,
): CaptureStream {
  const [program, ...args] = argv as [string, ...string[]];
  let open = true;
  const read = sampleReader(samples);
  const child: ChildProcess = run(program, args, { stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout?.on('data', (data: Buffer) => {
    if (open) read(data);
  });
  const finish = () => {
    if (!open) return;
    open = false;
    ended();
  };
  child.on('exit', finish);
  child.on('error', finish);
  return {
    close() {
      open = false;
      child.stdout?.removeAllListeners('data');
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    },
  };
}

export function createProcessCaptureSource(id: CaptureSourceId, run: typeof spawn = spawn): CaptureSource {
  return {
    id,
    open: (track, samples, ended) => processTrack(CAPTURE_COMMANDS[id][track], samples, ended, run),
  };
}

/**
 * A capture source for tests: `feed` pushes samples on an open track, `end` ends one by itself, and
 * `opened` lists the tracks open now. A closed track drops what is fed to it.
 */
export interface FakeCaptureSource extends CaptureSource {
  feed(track: CaptureTrack, chunk: Int16Array): boolean;
  end(track: CaptureTrack): void;
  opened(): CaptureTrack[];
  /** Every open, in order, with the time it happened. */
  readonly opens: { track: CaptureTrack; atMs: number }[];
}

export function createFakeCaptureSource(now: () => number = Date.now): FakeCaptureSource {
  const live = new Map<CaptureTrack, { samples: (chunk: Int16Array) => void; ended: () => void }>();
  const opens: { track: CaptureTrack; atMs: number }[] = [];
  return {
    id: 'fake',
    opens,
    open(track, samples, ended) {
      opens.push({ track, atMs: now() });
      const entry = { samples, ended };
      live.set(track, entry);
      return {
        close() {
          if (live.get(track) === entry) live.delete(track);
        },
      };
    },
    feed(track, chunk) {
      const entry = live.get(track);
      entry?.samples(chunk);
      return entry !== undefined;
    },
    end(track) {
      const entry = live.get(track);
      live.delete(track);
      entry?.ended();
    },
    opened: () => [...live.keys()],
  };
}
