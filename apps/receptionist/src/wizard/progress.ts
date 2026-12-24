// Where a terminal setup keeps its answers between runs (PANT-3360): one private file in the home,
// written after every step and removed once setup ends. Protected values never reach it; the runner
// drops their markers, so a key step is asked again. The browser keeps its draft in memory only.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Answers } from '@cardea/conversation';
import { assertHomeSafe, mkdirPrivate } from '../home/guards.js';
import { readPrivateFile, writePrivateFile } from '../home/private-file.js';
import type { HomePath } from '../home/resolve.js';
import type { SetupProgress } from './runner.js';

export const SETUP_PROGRESS_FILE = 'setup-progress.json';

function isAnswers(value: unknown): value is Answers {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return Object.values(value).every((answer) => typeof answer === 'string' || typeof answer === 'boolean');
}

/**
 * The setup progress kept in `<home>/setup-progress.json`. Keeping it is a convenience: a file that
 * cannot be read or written is treated as no progress, and setup goes on.
 */
export function homeProgress(home: HomePath): SetupProgress {
  return {
    read() {
      try {
        const kept = JSON.parse(readPrivateFile(home, SETUP_PROGRESS_FILE) ?? 'null') as unknown;
        if (typeof kept !== 'object' || kept === null) return undefined;
        const { answers, step } = kept as { answers?: unknown; step?: unknown };
        return isAnswers(answers) && typeof step === 'string' ? { answers, step } : undefined;
      } catch {
        return undefined;
      }
    },
    write(answers, step) {
      try {
        assertHomeSafe(home);
        mkdirPrivate(home);
        writePrivateFile(home, SETUP_PROGRESS_FILE, `${JSON.stringify({ step, answers }, null, 2)}\n`);
      } catch {
        // Not kept this time; the next step tries again.
      }
    },
    clear() {
      rmSync(join(home, SETUP_PROGRESS_FILE), { force: true });
    },
  };
}
