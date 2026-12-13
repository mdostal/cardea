// Where the screening config comes from (s1-screening-policy): a file, for development and tests.
// The receptionist's settings document is the other source; it writes settings, so it lives in
// `settings/screening-source.ts`, out of reach of the conversation (B5.24).
import { readFile } from 'node:fs/promises';
import { parseScreeningConfig, type ScreeningSetup } from './config.js';

export interface ConfigSource {
  load(): Promise<ScreeningSetup>;
}

/** Reads a JSON file of `ScreeningConfig` input; development and tests only. */
export function fileConfigSource(path: string): ConfigSource {
  return {
    async load() {
      return parseScreeningConfig(JSON.parse(await readFile(path, 'utf8')));
    },
  };
}
