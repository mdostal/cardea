import { readFileSync } from 'node:fs';

// src/core/version.ts and dist/core/version.js both sit two levels below the package root.
const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

/** The application version from apps/receptionist/package.json. */
export const version: string = manifest.version;
