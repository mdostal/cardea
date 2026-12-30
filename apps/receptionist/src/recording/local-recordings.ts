// The recordings kept on this computer (PANT-3736): `<receptionist dir>/recordings/<id>.mp3`, readable by the owner
// only. Beside a file that is not complete yet, or whose copy at the carrier is not deleted yet, stands
// `<id>.pending`: it holds the short name of the receptionist whose carrier account made the recording, and its time is
// when the recording began. Every name starts with the id, so erasing by id takes all of it.
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { type FileHandle, open } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { RecordingAudio } from './host.js';
import { rangeOf } from './range.js';
import { CallRecorderError } from './recorder-error.js';

/** Local recordings live in `<receptionist dir>/recordings/<recording id>[.<extension>]`. */
export const LOCAL_RECORDINGS_DIR = 'recordings';

/** A recording id as it is used in a file name and a request path. */
export const LOCAL_RECORDING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** The largest recording fetched; four hours at the usual rate is far below it. */
export const MAX_RECORDING_BYTES = 512 * 1024 * 1024;

const PENDING = '.pending';

/** MPEG audio starts with an ID3 tag or a frame header. An error page does not. */
const isMp3 = (head: Uint8Array): boolean =>
  (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0);

export interface PendingRecording {
  recordingId: string;
  /** The receptionist whose carrier account made it. */
  account: string;
  beganAtMs: number;
}

export class LocalRecordings {
  readonly dir: string;
  constructor(receptionistDir: string) {
    this.dir = join(receptionistDir, LOCAL_RECORDINGS_DIR);
  }

  /** Where the sound of `id` is kept: for one that is written here as it is heard (recording/meeting-sound.ts). */
  pathOf(id: string): string {
    return this.#path(id, '.mp3');
  }

  #path(id: string, extension: string): string {
    if (!LOCAL_RECORDING_ID.test(id)) throw new CallRecorderError('invalid', 'That is not a recording id.');
    return join(this.dir, `${id}${extension}`);
  }

  /** The folder is there and is a folder, never a link to somewhere else. */
  #isFolder(): boolean {
    try {
      return lstatSync(this.dir).isDirectory();
    } catch {
      return false;
    }
  }

  /** Notes a recording that began at the carrier and has to be brought here. */
  begin(id: string, account: string): void {
    const path = this.#path(id, PENDING);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (!this.#isFolder()) throw new CallRecorderError('unavailable', 'The recordings folder is not a folder.');
    writeFileSync(path, account, { mode: 0o600 });
  }

  pending(id: string): PendingRecording | undefined {
    const path = this.#path(id, PENDING);
    if (!this.#isFolder()) return undefined;
    try {
      const found = lstatSync(path);
      if (!found.isFile()) return undefined;
      return { recordingId: id, account: readFileSync(path, 'utf8').trim(), beganAtMs: found.mtimeMs };
    } catch {
      return undefined;
    }
  }

  allPending(): PendingRecording[] {
    if (!this.#isFolder()) return [];
    return readdirSync(this.dir).flatMap((name) => {
      const id = name.endsWith(PENDING) ? name.slice(0, -PENDING.length) : '';
      return LOCAL_RECORDING_ID.test(id) ? (this.pending(id) ?? []) : [];
    });
  }

  /** The recording is here and the carrier has no copy, or there is nothing left to wait for. */
  settle(id: string): void {
    rmSync(this.#path(id, PENDING), { force: true });
  }

  has(id: string): boolean {
    const path = this.#path(id, '.mp3');
    return this.#isFolder() && existsSync(path) && lstatSync(path).isFile();
  }

  /**
   * Writes a recording as it arrives, and gives it its name only once it is whole. False when the recording was
   * erased meanwhile: then nothing is kept.
   */
  async save(id: string, body: ReadableStream<Uint8Array>, expectedBytes?: number): Promise<boolean> {
    const part = this.#path(id, '.part');
    let file: FileHandle | undefined;
    try {
      file = await open(part, 'w', 0o600);
      let size = 0;
      for await (const chunk of Readable.fromWeb(body as never) as AsyncIterable<Uint8Array>) {
        if (size === 0 && !isMp3(chunk)) throw new CallRecorderError('unavailable', 'The carrier sent no recording.');
        size += chunk.byteLength;
        if (size > MAX_RECORDING_BYTES) throw new CallRecorderError('unavailable', 'The recording is too large.');
        await file.write(chunk);
      }
      if (size === 0 || (expectedBytes !== undefined && size !== expectedBytes)) {
        throw new CallRecorderError('unavailable', 'The recording did not arrive whole.');
      }
      await file.sync();
      await file.close();
      file = undefined;
      // Nothing is awaited between the look and the new name, so an erase in between cannot be undone.
      if (this.pending(id) === undefined) return false;
      renameSync(part, this.#path(id, '.mp3'));
      return true;
    } finally {
      await file?.close().catch(() => {});
      rmSync(part, { force: true });
    }
  }

  read(id: string, range?: string): RecordingAudio {
    const path = this.#path(id, '.mp3');
    const total = lstatSync(path).size;
    const wanted = range === undefined ? undefined : rangeOf(range, total);
    const stream = createReadStream(path, wanted);
    return {
      status: wanted === undefined ? 200 : 206,
      contentType: 'audio/mpeg',
      contentLength: wanted === undefined ? total : wanted.end - wanted.start + 1,
      ...(wanted === undefined ? {} : { contentRange: `bytes ${wanted.start}-${wanted.end}/${total}` }),
      body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
    };
  }

  /** Deletes everything of one recording; true when its sound was here. Never follows a symlink. */
  delete(id: string): boolean {
    if (!this.#isFolder()) return false;
    let deleted = false;
    for (const name of readdirSync(this.dir)) {
      if (name !== id && !name.startsWith(`${id}.`)) continue;
      const path = join(this.dir, name);
      if (!lstatSync(path).isFile()) continue;
      rmSync(path);
      if (!name.endsWith(PENDING) && !name.endsWith('.part')) deleted = true;
    }
    return deleted;
  }

  /** Files older than `beforeMs` whose call was never written down, so nothing else would delete them. */
  deleteStrays(beforeMs: number, known: ReadonlySet<string>): number {
    if (!this.#isFolder()) return 0;
    let deleted = 0;
    for (const name of readdirSync(this.dir)) {
      const id = name.endsWith('.mp3') ? name.slice(0, -4) : '';
      if (id === '' || known.has(id)) continue;
      const path = join(this.dir, name);
      const found = lstatSync(path);
      if (!found.isFile() || found.mtimeMs >= beforeMs) continue;
      rmSync(path);
      deleted += 1;
    }
    return deleted;
  }
}
