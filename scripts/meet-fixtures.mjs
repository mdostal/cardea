#!/usr/bin/env node
// Meet page fixtures (PANT-2802): check, status and import.
//
//   node scripts/meet-fixtures.mjs check             every fixture file passes the scrub check (run by `npm run scan`)
//   node scripts/meet-fixtures.mjs status            which states have a recorded page, which only a synthetic one
//   node scripts/meet-fixtures.mjs status --require-recorded   the same, and exit 1 unless every state is recorded
//   node scripts/meet-fixtures.mjs import <file>...  check files downloaded by scripts/meet-capture/capture.js and
//                                                    copy them into the recorded directory
//
// Findings print as `path:line rule`, never the matched text.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFixture, FIXTURE_DIR, FIXTURE_IDS, PROVENANCES, STATES } from './meet-capture/rules.mjs';

const top = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// CARDEA_MEET_FIXTURE_ROOT points the commands at another fixture directory (the tool's own test uses it).
const root = process.env.CARDEA_MEET_FIXTURE_ROOT || join(top, FIXTURE_DIR);
const [command = 'check', ...rest] = process.argv.slice(2);

const listed = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).sort() : []);
const has = (dir, id) => existsSync(join(root, dir, `${id}.html`));

function check() {
  let found = 0;
  for (const dir of PROVENANCES) {
    for (const name of listed(dir)) {
      if (name === '.gitkeep') continue;
      const path = `${FIXTURE_DIR}/${dir}/${name}`;
      if (!name.endsWith('.html')) {
        console.log(`${path}:0 not-a-fixture`);
        found++;
        continue;
      }
      for (const { line, rule } of checkFixture(readFileSync(join(root, dir, name), 'utf8'), {
        id: name.slice(0, -5),
        dir,
      })) {
        console.log(`${path}:${line} ${rule}`);
        found++;
      }
    }
  }
  for (const id of FIXTURE_IDS) {
    if (!has('recorded', id) && !has('synthetic', id)) {
      console.log(`${FIXTURE_DIR}:0 missing ${id}`);
      found++;
    }
  }
  return found;
}

function status() {
  let recorded = 0;
  for (const state of STATES) {
    const missing = state.fixtures.filter((id) => !has('recorded', id));
    if (missing.length === 0) recorded++;
    console.log(
      `${missing.length === 0 ? 'recorded ' : 'synthetic'}  ${state.title}${missing.length ? `  (to record: ${missing.join(', ')})` : ''}`,
    );
  }
  console.log(`meet fixtures: ${recorded}/${STATES.length} states recorded from a real Meet page`);
  return rest.includes('--require-recorded') && recorded < STATES.length ? 1 : 0;
}

function importFiles(files) {
  if (files.length === 0) {
    console.error('usage: node scripts/meet-fixtures.mjs import <file.html>...');
    return 1;
  }
  let bad = 0;
  for (const file of files) {
    const id = basename(file).replace(/(?: ?\(\d+\))?\.html$/, '');
    const findings = checkFixture(readFileSync(file, 'utf8'), { id, dir: 'recorded' });
    if (findings.length > 0) {
      for (const { line, rule } of findings) console.log(`${basename(file)}:${line} ${rule}`);
      bad++;
      continue;
    }
    mkdirSync(join(root, 'recorded'), { recursive: true });
    copyFileSync(file, join(root, 'recorded', `${id}.html`));
    console.log(`imported ${FIXTURE_DIR}/recorded/${id}.html`);
  }
  return bad > 0 ? 1 : 0;
}

if (command === 'check') process.exitCode = check() > 0 ? 1 : 0;
else if (command === 'status') process.exitCode = status();
else if (command === 'import') process.exitCode = importFiles(rest);
else {
  console.error('usage: node scripts/meet-fixtures.mjs check | status [--require-recorded] | import <file>...');
  process.exitCode = 2;
}
