import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const policy = fileURLToPath(new URL('../../src/recording/policy.ts', import.meta.url));
const FIELD = /audio_default|per_call_override|recording\s*\.\s*announce|\brecording\s*:\s*\{|\.recording\s*\.\s*\w+_/;

/** Ignore only the CLI key in the setup instructions. A field access in the same file still counts. */
export function mentionsRecordingField(file: string): boolean {
  const text = readFileSync(file, 'utf8');
  return FIELD.test(file === policy ? text.replace("setting: 'recording.audio_default'", '') : text);
}
