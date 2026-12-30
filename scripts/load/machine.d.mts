// Types for the tests of scripts/load/machine.mjs.
export interface ProcessRow {
  pid: number;
  ppid: number;
  start: number;
  ticks: number;
  state: string;
}
export declare function parseStat(text: string): ProcessRow | undefined;
export declare function processOf(pid: number, root?: string): ProcessRow | undefined;
export declare function memory(root?: string): { totalMb: number; availableMb: number; swapUsedMb: number };
export declare function temperature(root?: string): number | undefined;
export declare function diskOf(name: string, root?: string): { written: number; busyMs: number } | undefined;
export declare function counter(): { add(rows: readonly { key: string; value: number }[]): void; total(): number };
