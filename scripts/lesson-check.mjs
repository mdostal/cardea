#!/usr/bin/env node
// Checks lesson files of "improve for others" with the same checker Cardea runs before a share
// (s23-lesson-format, docs/plan.md section 3.3 of cardea-s23-improve-for-others): the record, the shape, the rule
// table of the personal-data scan and capitalized words that are not product words. A refusal prints the file, the
// lesson, the layer, the field and the rule, never the refused text. Nothing overrides a refusal.
// Usage: node scripts/lesson-check.mjs [file ...]   (default: lessons/inbox/*.yaml)
// The checker is the built application (`npm run build` first); CARDEA_LESSON_CHECKER=src runs its TypeScript source
// instead, under `node --import tsx` (the tests do).
// Exit 0 when nothing is refused, 1 on a refusal, 2 when the checker cannot run.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES } from './scan-rules.mjs';

const fromSource = process.env.CARDEA_LESSON_CHECKER === 'src';
const share = new URL(
  fromSource ? '../apps/receptionist/src/share/' : '../apps/receptionist/dist/share/',
  import.meta.url,
);
const extension = fromSource ? 'ts' : 'js';
const checkerFile = new URL(`lesson-check.${extension}`, share);
if (!existsSync(fileURLToPath(checkerFile))) {
  console.error('lesson-check: the lesson checker is not built; run npm run build first');
  process.exit(2);
}
const { checkLessonFile } = await import(checkerFile.href);
const { parseLessonFileText } = await import(new URL(`lesson.${extension}`, share).href);

function inbox() {
  const dir = resolve('lessons', 'inbox');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.yaml'))
    .sort()
    .map((name) => join(dir, name));
}

/** Why a file may not go in: the refusals of its record, then of every lesson in it. */
function refusals(path) {
  const parsed = parseLessonFileText(readFileSync(path, 'utf8'));
  if (!parsed.ok) return parsed.refused;
  const checked = checkLessonFile(parsed.file, { scanRules: RULES });
  return checked.ok ? [] : checked.refused;
}

const args = process.argv.slice(2);
const files = args.length > 0 ? args.map((path) => resolve(path)) : inbox();
if (files.length === 0) {
  console.log('lesson-check: no lesson files to check');
  process.exit(0);
}
let refused = 0;
for (const file of files) {
  const shown = relative(process.cwd(), file).split('\\').join('/');
  const found = refusals(file);
  if (found.length > 0) refused += 1;
  for (const r of found) {
    const lesson = r.lesson === undefined ? '-' : `lesson ${r.lesson}`;
    console.log(`${shown} ${lesson} ${r.layer} ${r.field} ${r.rule}`);
  }
}
console.log(
  `lesson-check: ${files.length} file(s) checked, ${refused > 0 ? `${refused} refused` : 'none refused'}`,
);
process.exit(refused > 0 ? 1 : 0);
