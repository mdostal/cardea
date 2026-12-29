// Waiting for the disk (fsync). An operator's data must survive a power cut, so every private file and
// every database commit is forced to the disk. A test's home is thrown away seconds later: under
// CARDEA_TEST=1 nothing waits, which is most of what a full test run used to spend its time on
// (PANT-4061). What another process reads after a write, or after a crash of this one, is the same
// either way; only a crash of the machine itself tells them apart.
import { fsyncSync } from 'node:fs';

/** False only under `CARDEA_TEST=1`, which refuses the real data directory (resolve.ts). */
export function waitsForDisk(env: Record<string, string | undefined> = process.env): boolean {
  return env.CARDEA_TEST !== '1';
}

/** Forces what was written to `fd` to the disk, where that is waited for. */
export function syncToDisk(fd: number): void {
  if (waitsForDisk()) fsyncSync(fd);
}
