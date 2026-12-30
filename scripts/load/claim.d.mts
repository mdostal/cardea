// Types for the tests of scripts/load/claim.mjs.
import type { ChildProcess } from 'node:child_process';
import type { Server } from 'node:net';
export declare class Refused extends Error {}
export interface Row {
  pid: number;
  start: number;
}
export interface Run {
  folder: string;
  pidsFile: string;
  children?: Set<ChildProcess>;
  note(rows: readonly Row[]): void;
  release(): Promise<void>;
}
export declare function onlyOne(name?: string): Promise<Server | undefined>;
export declare function startOwn(
  run: Pick<Run, 'folder' | 'pidsFile' | 'children'>,
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; log: string; talk?: boolean; cwd?: string },
): { child: ChildProcess; pid: number; exited: Promise<number>; over(): boolean; log: string };
export declare function stillRunning(pidsFile: string): Row[];
export declare function endAll(pidsFile: string, waitMs?: number): Promise<number>;
export declare function workFolder(wanted: string, liveHome?: string): string;
export declare function claim(work: string, log?: (text: string) => void): Promise<Run>;
