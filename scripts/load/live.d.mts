// Types for the tests of scripts/load/live.mjs.
export declare function sessionsIn(text: string): number | undefined;
export declare function askLive(
  home: string,
  askMs?: number,
): Promise<{ state: 'quiet' | 'busy' | 'unknown'; why?: string }>;
