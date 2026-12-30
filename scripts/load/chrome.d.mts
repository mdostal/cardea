// Types for the tests of scripts/load/chrome.mjs.
export declare function homesOf(configHome: string): string[];
export declare function findChrome(where: {
  given?: string | undefined;
  homes?: readonly string[];
  path?: string;
}): string | undefined;
