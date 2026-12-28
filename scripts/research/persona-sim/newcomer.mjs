// The newcomer check (s31, PANT-3698): the personas of finding f04 go the way a newcomer goes, from the
// website to the setup page, then on through the setup in the browser.
//
// Every screen is made from the files that ship: the website (site/index.html, filled in as
// scripts/site-build.mjs fills it), the Mac app's first window (packaging/mac/intro.txt) and its progress
// steps (packaging/mac/run-install), and the lines of scripts/install. The tests check that each line shown
// here is still in those files.
//
// What happens outside Cardea is written from what Apple and Microsoft show, and where its wording could
// not be checked the stricter case is shown (docs/research/persona-sim.md, PANT-3698):
//   - macOS 15 blocks an app that Apple has not checked; the person opens System Settings, Privacy & Security,
//     presses Open Anyway (support.apple.com, "Open a Mac app from an unknown developer"). The wording of
//     the dialogs is assumed, and so is the password the Mac asks for there.
//   - Ubuntu from the Microsoft Store asks for a new user name and password the first time it opens. That
//     Windows first asks to allow changes and to restart is assumed, and so is that no browser opens by
//     itself from the Ubuntu window.
//
// A persona who will not go on is stopped at that screen; the run keeps where. A persona who reaches the
// setup page goes on in the browser as in the first study. The summary (journey.json) is counted by this
// code, never by the model: at most `allowed` stops of all personas and the finding is fixed.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALL_LINE, pageItems } from '../../site-build.mjs';
import { cleanNotes, endedRuns, notesOf, runAll, Stuck } from './run.mjs';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

/** The version the check judges: the first release, the one the website offers. */
export const CHECK_VERSION = '0.1.0';
/** The address the setup page opens on: the operator listener's default (core/listen-config.ts). */
export const SETUP_ADDRESS = 'http://127.0.0.1:8752/ui/start';
export const COMPUTERS = ['mac', 'windows', 'linux', 'tablet'];

/** The files the screens are made from. */
export function loadTexts(dir = root) {
  const read = (path) => readFileSync(join(dir, path), 'utf8');
  return {
    site: read('site/index.html'),
    intro: read('packaging/mac/intro.txt'),
    runInstall: read('packaging/mac/run-install'),
    install: read('scripts/install'),
  };
}

/**
 * The Mac app's progress steps in their order, as packaging/mac/run-install names them (step_of). An update
 * step is left out: the newcomer has no Cardea yet.
 */
export function macSteps(runInstall, version = CHECK_VERSION) {
  const body = runInstall.split('step_of() {')[1]?.split('\n}')[0] ?? '';
  return [...body.matchAll(/printf '([^']+)'(?: "\$version")?/g)]
    .map((match) => match[1].replace('%s', version))
    .filter((step) => !step.startsWith('Updating'));
}

/** The lines of scripts/install a first install on Linux (or Ubuntu on Windows) prints, and the setup's own. */
export function terminalLines(version = CHECK_VERSION) {
  return [
    'cardea install: looking for the newest Cardea release',
    'cardea install: downloading Node 24 for linux-x64 from nodejs.org',
    `cardea install: downloading Cardea ${version}`,
    `cardea install: Cardea ${version} is signed by a trusted release key`,
    'cardea install: using Node v24.15.0',
    'cardea install: building Cardea (a few minutes the first time)',
    `cardea install: installed: ${version} (signed release ${version})`,
    'cardea install: the cardea command is /home/you/.local/bin/cardea',
    'cardea install: added /home/you/.local/bin to PATH in /home/you/.bashrc (new terminal windows pick it up)',
    'cardea install: starting Cardea and opening it in your browser',
    '',
    'Opening Cardea in your browser. If nothing opens, go to:',
    '',
    `    ${SETUP_ADDRESS}`,
    '',
    'Cardea runs in the background and starts again when you log in. You can close this window.',
    'To stop it for good: cardea where service remove',
  ];
}

const between = (text, start, end) => {
  const from = text.indexOf(start);
  if (from === -1) throw new Error(`site/index.html: "${start}" not found`);
  const to = end === undefined ? -1 : text.indexOf(end, from);
  return to === -1 ? text.slice(from) : text.slice(from, to);
};

/** The website as the person reads it on `computer`: what Cardea is, then Install with their own steps first. */
export function siteScreen(html, computer, version = CHECK_VERSION) {
  const page = html
    .replaceAll('{{MAC_FILE}}', `Install-Cardea-${version}.zip`)
    .replaceAll('{{INSTALL_LINE}}', INSTALL_LINE)
    .replace(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/g, '<p>$1</p>')
    .replace(/<button[^>]*>([\s\S]*?)<\/button>/g, '<p>[$1 button]</p>');
  const hero = pageItems(between(page, '<section class="hero"', '<figure'));
  const install = between(page, '<section id="install"', '<section id="try"');
  const intro = pageItems(between(install, '<section id="install"', '<div class="installs">'));
  const mac = pageItems(between(install, '<section class="install-card" data-os="mac"', '</section>'));
  const line = pageItems(between(install, '<section class="install-card" data-os="linux windows"', '</section>'));
  const after = pageItems(install.slice(install.lastIndexOf('</div>')));
  const cards = computer === 'mac' ? [mac, line] : computer === 'tablet' ? [mac, line] : [line, mac];
  const device = { mac: 'a Mac', windows: 'a Windows PC', linux: 'a Linux computer', tablet: 'a tablet' }[computer];
  return [
    `The website of Cardea, opened on ${device}. The top of the page:`,
    '',
    ...hero,
    '',
    'You press Install and the page scrolls to:',
    '',
    ...intro,
    '',
    ...cards.flatMap((card) => [...card, '']),
    ...after,
    '',
    'Say whether you would go on to install it on this computer, and note anything that stops you.',
  ].join('\n');
}

/** The screens after the website, for each computer; ids are steps of the run (area "install"). */
export function screensFor(computer, texts, version = CHECK_VERSION) {
  const file = `Install-Cardea-${version}.zip`;
  const site = { id: 'install.site', title: 'The website', text: siteScreen(texts.site, computer, version) };
  if (computer === 'mac') {
    const steps = macSteps(texts.runInstall, version);
    return [
      site,
      {
        id: 'install.mac-blocked',
        title: 'macOS blocks the app',
        text: [
          `You pressed Download for Mac. ${file} is in your Downloads folder. You double-click it and "Install Cardea" appears next to it. You double-click Install Cardea.`,
          '',
          'macOS shows a message in the middle of the screen:',
          '',
          '"Install Cardea" Not Opened',
          'Apple could not verify "Install Cardea" is free of malware that may harm your Mac or compromise your privacy.',
          '[Done] [Move to Trash]',
          '',
          'The website is still open in the browser behind this message.',
          'Say whether you would go on, and note anything that stops you.',
        ].join('\n'),
      },
      {
        id: 'install.mac-open-anyway',
        title: 'Open Anyway in System Settings',
        text: [
          'You open System Settings, then Privacy & Security, and scroll down. Under Security it says:',
          '',
          '"Install Cardea" was blocked to protect your Mac. [Open Anyway]',
          '',
          'You press Open Anyway. macOS asks again:',
          '',
          'Open "Install Cardea"?',
          "Apple is not able to verify that it is free from malware that could harm your Mac or compromise your privacy. Don't open this unless you are certain it is from a trustworthy source.",
          '[Open Anyway] [Done]',
          '',
          'You press Open Anyway. Then:',
          '',
          'Privacy & Security',
          'You are making changes to your Security & Privacy settings. Enter your password to allow this.',
          'User name: (your name)  Password: [        ]',
          '[Cancel] [Modify Settings]',
          '',
          'It is the password you type to log in to this Mac.',
          'Say whether you would go on, and note anything that stops you.',
        ].join('\n'),
      },
      {
        id: 'install.mac-app',
        title: 'The Install Cardea window',
        text: [
          'A window opens: Install Cardea.',
          '',
          texts.intro.replaceAll('@VERSION@', version).trim(),
          '',
          '[Quit] [Install]',
          '',
          'Say whether you would press Install, and note anything that stops you.',
        ].join('\n'),
      },
      {
        id: 'install.mac-progress',
        title: 'Installing',
        text: [
          'You pressed Install. Over the next minutes the window shows one step after the other, each with "Working for 2 minutes. You can use your Mac meanwhile." and a Stop button:',
          '',
          ...steps.map((step) => `- ${step}`),
          '',
          'Then the window says:',
          '',
          'Cardea is installed',
          'Cardea is installed and runs in the background, also after you close this window. The setup is open in your browser. You can close this window.',
          '[Close]',
          '',
          'Your browser has opened a new tab: the Cardea setup page.',
          'Say whether you would go on to the setup page, and note anything that stops you.',
        ].join('\n'),
      },
    ];
  }
  const terminal = (window, opened) => ({
    id: 'install.terminal',
    title: 'The install line',
    text: [
      `Back on the website you press Copy next to the line; the page says: Copied. Paste it into the terminal and press Enter.`,
      `In ${window} you see a line ending in $ and a blinking cursor. You paste the line and press Enter. Over 5 to 10 minutes the window shows (some build lines scroll past in between):`,
      '',
      ...terminalLines(version),
      '',
      opened,
      'Say whether you would go on to the setup page, and note anything that stops you.',
    ].join('\n'),
  });
  if (computer === 'windows') {
    return [
      site,
      {
        id: 'install.windows-ubuntu',
        title: 'Ubuntu from the Microsoft Store',
        text: [
          'You open the Microsoft Store from the Start menu and search for Ubuntu. The first result: Ubuntu, Canonical Group Limited, Free. [Get]',
          'It downloads. Windows asks: "Do you want to allow this app to make changes to your device?" [Yes] [No]. After Yes, it says the computer must restart to finish. You restart and open Ubuntu from the Start menu.',
          '',
          'A black window opens:',
          '',
          'Installing, this may take a few minutes...',
          'Please create a default UNIX user account. The username does not need to match your Windows username.',
          'Enter new UNIX username: _',
          '',
          'After the name it asks: New password: (nothing shows while you type) Retype new password:',
          'Then: passwd: password updated successfully. Installation successful!',
          '',
          'Say whether you would go on, and note anything that stops you.',
        ].join('\n'),
      },
      terminal(
        'the Ubuntu window',
        'No browser window opens by itself. The address above is in the Ubuntu window; you would copy it into your browser.',
      ),
    ];
  }
  if (computer === 'linux') {
    return [
      site,
      terminal(
        'a terminal window (you opened Terminal from the applications menu)',
        'Your browser opens a new tab: the Cardea setup page.',
      ),
    ];
  }
  return [site];
}

const COMPUTER_SCREEN = [
  'You found the website of Cardea and want to install it. Which computer are you at now, and would install it on?',
  'mac: an Apple Mac. windows: a Windows PC. linux: a Linux computer. tablet: you have only a tablet or a phone.',
  'Pick the one this person really has, from the card. Note anything that worries you already.',
].join('\n');

/**
 * The way in for one persona, as `deps.journey` of runPersona: which computer, then each screen to the setup
 * page. Throws Stuck at the screen where the persona stops; `run.journey` keeps where.
 */
export function siteJourney(texts, version = CHECK_VERSION) {
  return async ({ persona, run }) => {
    const pick = await persona('computer', COMPUTER_SCREEN);
    const computer = COMPUTERS.includes(pick.computer) ? pick.computer : 'tablet';
    run.journey = { computer, reached_setup: false, stopped_at: null, screens: [] };
    run.steps.push({
      step: 'install.computer',
      title: 'Which computer',
      given: [computer],
      notes: cleanNotes(pick.notes, 'install.computer'),
    });
    run.trail.push(`Computer: ${computer}`);
    for (const screen of screensFor(computer, texts, version)) {
      const answer = await persona('install', screen.text);
      run.journey.screens.push(screen.id);
      run.steps.push({
        step: screen.id,
        title: screen.title,
        given: [answer.would_go_on ? 'went on' : 'would stop'],
        notes: cleanNotes(answer.notes, screen.id),
      });
      run.trail.push(`${screen.title}: ${answer.would_go_on ? 'went on' : 'would have stopped'}`);
      if (!answer.would_go_on) {
        run.journey.stopped_at = screen.id;
        throw new Stuck(`stopped at ${screen.id}`);
      }
    }
    if (computer === 'tablet') {
      // The website says a tablet cannot install it: going on from there leads nowhere.
      run.journey.stopped_at = 'install.site';
      throw new Stuck('stopped at install.site: no computer to install on');
    }
    run.journey.reached_setup = true;
  };
}

/** The summary of a check: counted from the runs, never by the model. */
export function journeySummary(runs, { finding, allowed, date }) {
  const rows = runs.map((run) => ({
    persona: run.id,
    computer: run.journey?.computer ?? null,
    reached_setup: run.journey?.reached_setup === true,
    stopped_at: run.journey?.stopped_at ?? (run.journey?.reached_setup ? null : 'install.computer'),
    created: run.final?.create ?? null,
    ended: run.ended ?? null,
  }));
  const stopped = rows.filter((row) => !row.reached_setup);
  const byComputer = {};
  for (const row of rows) {
    const key = row.computer ?? 'none';
    byComputer[key] ??= { personas: 0, stopped: 0 };
    byComputer[key].personas += 1;
    if (!row.reached_setup) byComputer[key].stopped += 1;
  }
  const byScreen = {};
  for (const row of stopped) byScreen[row.stopped_at] = (byScreen[row.stopped_at] ?? 0) + 1;
  return {
    finding,
    date,
    version: CHECK_VERSION,
    simulated: true,
    model: runs.find((run) => run.model)?.model ?? '',
    personas: runs.length,
    reached_setup: rows.length - stopped.length,
    stopped: stopped.length,
    allowed,
    verdict: stopped.length <= allowed ? 'fixed' : 'open',
    calls: runs.reduce((sum, run) => sum + run.calls, 0),
    tokens: runs.reduce((sum, run) => sum + run.tokens, 0),
    by_computer: byComputer,
    stopped_at: byScreen,
    rows,
    ended: endedRuns(runs),
  };
}

const json = (value) => `${JSON.stringify(value, null, 1)}\n`;

/** Runs the check on `cards` and writes runs/, notes.json and journey.json to `out`. */
export async function newcomerCheck({ cards, ask, deps, out, workers, log, date, finding = 'f04', allowed = 1 }) {
  const runs = await runAll({ cards, ask, deps, workers, log });
  const notes = notesOf(runs);
  const summary = journeySummary(runs, { finding, allowed, date });
  mkdirSync(join(out, 'runs'), { recursive: true });
  for (const run of runs) writeFileSync(join(out, 'runs', `${run.id}.json`), json(run));
  writeFileSync(join(out, 'notes.json'), json(notes));
  writeFileSync(join(out, 'journey.json'), json(summary));
  return { runs, notes, summary };
}

/**
 * Sets a finding's status in the register text (blockers.yaml) and nothing else: `status`, `fixed_by` and
 * `run` of that entry change; `accepted`, the operator's field, and every other line stay as they are.
 */
export function markFinding(text, id, { status, fixed_by, run }) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === `  - id: ${id}`);
  if (start === -1) throw new Error(`blockers: no entry ${id}`);
  let end = lines.findIndex((line, at) => at > start && /^ {2}- /.test(line));
  if (end === -1) end = lines.length;
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;
  const entry = lines.slice(start, end);
  const kept = [];
  for (let at = 0; at < entry.length; at += 1) {
    const line = entry[at];
    if (/^ {4}(status|run):/.test(line)) continue;
    if (/^ {4}fixed_by:/.test(line)) {
      while (at + 1 < entry.length && /^ {6}/.test(entry[at + 1])) at += 1;
      continue;
    }
    kept.push(line);
  }
  const added = [`    status: ${status}`];
  if (status === 'fixed') {
    if (!fixed_by?.ticket || !fixed_by?.test) throw new Error('fixed needs fixed_by with a ticket and a test');
    added.push('    fixed_by:', `      ticket: ${fixed_by.ticket}`, `      test: ${fixed_by.test}`);
  }
  if (run !== undefined) added.push(`    run: ${run}`);
  const acceptedAt = kept.findIndex((line) => /^ {4}accepted:/.test(line));
  const at = acceptedAt === -1 ? kept.length : acceptedAt;
  kept.splice(at, 0, ...added);
  return [...lines.slice(0, start), ...kept, ...lines.slice(end)].join('\n');
}

// `node newcomer.mjs mark <journey.json>`: writes the run's verdict for its finding into the register.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, path] = process.argv.slice(2);
  if (command !== 'mark' || path === undefined) {
    console.error('usage: node scripts/research/persona-sim/newcomer.mjs mark <journey.json>');
    process.exit(2);
  }
  const summary = JSON.parse(readFileSync(resolve(path), 'utf8'));
  const register = join(root, 'docs/research/persona-sim/blockers.yaml');
  const run = resolve(path).slice(root.length + 1);
  const status = summary.verdict === 'fixed' ? 'fixed' : 'open';
  const fixed_by = { ticket: 'PANT-3698', test: 'apps/receptionist/test/research/newcomer-check.test.ts' };
  writeFileSync(register, markFinding(readFileSync(register, 'utf8'), summary.finding, { status, fixed_by, run }));
  console.log(`${summary.finding}: ${status} (${summary.stopped} of ${summary.personas} stopped)`);
}
