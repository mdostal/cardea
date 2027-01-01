// The website (s31-site, PANT-3697): builds one folder from site/ and the browser demo, ready to copy to the
// gh-pages branch. The page gets the costs from the adapters' own price facts (with their dates and sources)
// and the list of what is not proven yet from docs/live-checks.yaml; the demo goes under demo/ with its
// content policy as a meta tag, because GitHub Pages sends no headers. The face script (PANT-3713) goes under
// face/.
//
//   node scripts/site-build.mjs [--out dist-site] [--demo apps/operator-ui/dist-demo]
//     [--face apps/operator-ui/dist-site-face] [--version 0.1.0]

import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARRIER_PRICES,
  DEEPGRAM_PRICE,
  GEMINI_LIVE_PRICE,
  SPEECH_PRICES,
  usd,
  XAI_LIVE_PRICE,
} from '../apps/receptionist/src/adapters/prices.ts';
import { checkClaims, loadLedger, NOT_PROVEN, REQUIRED_CHECK_IDS } from './live-checks.mjs';

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

export const REPO_URL = 'https://github.com/mdostal/cardea';
/** Download the installer to a file, then run it: the form the page and the README give first. */
export const INSTALL_STEPS = [
  'curl -fsSLO https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install',
  'bash install',
].join('\n');
/** The same in one line, without keeping the file. */
export const INSTALL_LINE = 'curl -fsSL https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install | bash';

/** The page's content policy. Nothing from another host, no inline script or style, no form, no fetch. */
export const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; base-uri 'none'; form-action 'none'";

/**
 * The demo's content policy: the one `cardea demo` sends as a header (UI_HEADERS in
 * apps/receptionist/src/control/ui/static.ts) without frame-ancestors, which a meta tag cannot carry.
 */
export const DEMO_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; base-uri 'none'; form-action 'none'";

const escapeHtml = (text) =>
  String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const decode = (text) =>
  text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&rarr;/g, '→')
    .replace(/&rsquo;/g, '’')
    .replace(/&amp;/g, '&');

/**
 * The page's small "not proven live" mark (PANT-3713): a link to the list whose words are its label. It counts
 * as those words, so an item that carries the mark says "not proven live" as plainly as one that spells it out.
 */
export const UNPROVEN_MARK =
  '<a class="unproven" href="#proven" aria-label="not proven live yet, see the list" title="Not proven live yet">◇</a>';
const markRe = /<a\b[^>]*\bclass="(?:[^"]*\s)?unproven(?:\s[^"]*)?"[^>]*>[\s\S]*?<\/a>/gi;
const withMarksRead = (html) => html.replace(markRe, (mark) => ` ${/\baria-label="([^"]*)"/i.exec(mark)?.[1] ?? ''} `);

const plainText = (html) =>
  decode(withMarksRead(html).replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();

/** The page's readable items in order: headings, paragraphs, list items, table rows, questions and captions. */
export function pageItems(html) {
  const items = [];
  const tag = /<(h[1-6]|p|li|tr|dt|dd|summary|figcaption)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const match of html.matchAll(tag)) {
    const text = plainText(match[2]);
    if (text !== '') items.push(text);
  }
  return items;
}

/**
 * One problem per item of the page that names a behaviour whose live check has not passed without saying
 * "not proven live" in the same item: the rule the README and release notes follow (docs/live-checks.yaml).
 */
export function checkSiteClaims(file, html, ledger) {
  // Each item becomes its own Markdown paragraph, so checkClaims judges it alone and reports its number.
  return checkClaims(file, pageItems(html).join('\n\n'), ledger).map((problem) =>
    problem.replace(/^([^:]+):(\d+):/, (_all, name, line) => `${name}: item ${(Number(line) + 1) / 2}:`),
  );
}

/** Addresses on another host that the page would load (scripts, styles, pictures, frames, fonts, sounds). */
export function externalLoads(html) {
  const found = [];
  const offHost = (url) => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(url.trim());
  for (const element of html.matchAll(/<(script|link|img|iframe|source|audio|video|embed|object|track)\b[^>]*>/gi)) {
    for (const attr of element[0].matchAll(/\s(src|href|srcset|data|poster)\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
      const value = attr[3] ?? attr[4] ?? '';
      for (const url of value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? ''))
        if (url !== '' && offHost(url)) found.push(url);
    }
  }
  for (const css of html.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/gi)) {
    const url = css[1] ?? css[2] ?? '';
    if (offHost(url)) found.push(url);
  }
  return found;
}

const dateOf = (source) => /\d{4}-\d{2}-\d{2}/.exec(source)?.[0] ?? '';
const sourceOf = (source) => source.replace(/,?\s*read \d{4}-\d{2}-\d{2}$/, '').trim();

/** The costs table: every typical price the adapters carry, with the day it was read and where. */
export function costRows() {
  const rows = [];
  for (const [id, carrier] of Object.entries(CARRIER_PRICES)) {
    // A carrier whose calls have their own live check that has not passed carries the page's mark in its own cell.
    rows.push({
      provider: carrier.name,
      what: 'Phone line',
      unproven: id !== 'twilio',
      price: `${usd(carrier.numberMonthly)} a month for a US number, ${usd(carrier.callMinute)} a minute of call${
        carrier.speechIncluded ? ', speech included' : ''
      }`,
      date: dateOf(carrier.source),
      source: sourceOf(carrier.source),
    });
  }
  rows.push({
    provider: DEEPGRAM_PRICE.name,
    what: 'Speech for the phone lines without their own',
    price: `${usd(DEEPGRAM_PRICE.listenMinute)} a minute to listen, about ${usd(DEEPGRAM_PRICE.speakMinute)} a minute more to speak`,
    date: dateOf(DEEPGRAM_PRICE.source),
    source: sourceOf(DEEPGRAM_PRICE.source),
  });
  for (const live of [GEMINI_LIVE_PRICE, XAI_LIVE_PRICE]) {
    rows.push({
      provider: live.name,
      what: 'A model that listens and talks in one',
      price: `about ${usd(live.minute)} a minute of call`,
      date: dateOf(live.source),
      source: sourceOf(live.source),
    });
  }
  for (const speech of Object.values(SPEECH_PRICES)) {
    rows.push({
      provider: speech.name,
      what: `Spoken replies, ${speech.plan}`,
      price: `${usd(speech.perThousandChars)} per 1,000 characters`,
      date: dateOf(speech.source),
      source: sourceOf(speech.source),
    });
  }
  return rows;
}

/** The costs table as HTML: a header row and one row per cost. */
export function renderCosts(rows = costRows()) {
  const body = rows
    .map(
      (row) =>
        `<tr><td>${escapeHtml(row.provider)}</td><td>${escapeHtml(row.what)}${row.unproven ? ` ${UNPROVEN_MARK}` : ''}</td>` +
        `<td>${escapeHtml(row.price)}</td>` +
        `<td>${escapeHtml(row.source)}, <time datetime="${row.date}">${row.date}</time></td></tr>`,
    )
    .join('\n          ');
  return [
    '<div class="table-scroll" tabindex="0" role="region" aria-label="Typical costs">',
    '        <table>',
    '          <tr><th scope="col">Billed by</th><th scope="col">For</th><th scope="col">Typical price</th><th scope="col">Read on</th></tr>',
    `          ${body}`,
    '        </table>',
    '      </div>',
  ].join('\n');
}

/** A check's title without its story reference in brackets. */
const plainTitle = (title) => String(title).replace(/\s*\([^)]*\)\s*$/, '');

/** The first release's live checks and where each stands. */
export function renderProven(ledger) {
  const checks = ledger?.checks ?? [];
  const items = REQUIRED_CHECK_IDS.map((id) => {
    const check = checks.find((one) => one.id === id);
    const title = escapeHtml(plainTitle(check?.title ?? id));
    const state =
      check?.status === 'passed'
        ? `passed on <time datetime="${escapeHtml(check.date ?? '')}">${escapeHtml(check.date ?? '')}</time>`
        : NOT_PROVEN;
    return `<li data-check="${escapeHtml(id)}"><span class="check-title">${title}</span>: <span class="check-state">${state}</span></li>`;
  });
  return `<ul class="proven">\n        ${items.join('\n        ')}\n      </ul>`;
}

/** The Mac app's address: the named release's zip, or the newest release's page. */
export function macDownload(version) {
  return version
    ? `${REPO_URL}/releases/download/v${version}/Install-Cardea-${version}.zip`
    : `${REPO_URL}/releases/latest`;
}

/** The demo's index with its content policy as the first thing in its head. */
export function withDemoPolicy(html) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${DEMO_CSP}" />`;
  if (html.includes('http-equiv="Content-Security-Policy"')) return html;
  return html.replace(/<head>/i, (head) => `${head}\n    ${meta}`);
}

/** Builds the folder: the page, its files, the logo, the face script under face/ and the demo under demo/. */
export function buildSite({
  root = defaultRoot,
  out,
  demo,
  face = join(root, 'apps/operator-ui/dist-site-face'),
  version,
  ledger = loadLedger(root),
}) {
  if (!existsSync(join(demo, 'index.html'))) {
    throw new Error(`no demo build at ${demo}: run npm run build first (it builds apps/operator-ui/dist-demo)`);
  }
  if (!existsSync(join(face, 'face.js'))) {
    throw new Error(`no face build at ${face}: run npm run build first (it builds apps/operator-ui/dist-site-face)`);
  }
  const site = join(root, 'site');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const page = readFileSync(join(site, 'index.html'), 'utf8')
    .replaceAll('{{CSP}}', PAGE_CSP)
    .replaceAll('{{REPO}}', REPO_URL)
    .replaceAll('{{MAC_DOWNLOAD}}', macDownload(version))
    .replaceAll('{{MAC_FILE}}', version ? `Install-Cardea-${escapeHtml(version)}.zip` : 'the newest release')
    .replaceAll('{{INSTALL_STEPS}}', escapeHtml(INSTALL_STEPS))
    .replaceAll('{{INSTALL_LINE}}', escapeHtml(INSTALL_LINE))
    .replace('<!-- costs -->', renderCosts())
    .replace('<!-- proven -->', renderProven(ledger));
  const left = /\{\{[A-Z_]+\}\}|<!-- (costs|proven) -->/.exec(page);
  if (left) throw new Error(`site/index.html: ${left[0]} was not filled in`);
  writeFileSync(join(out, 'index.html'), page);
  for (const file of ['site.css', 'site.js']) copyFileSync(join(site, file), join(out, file));
  copyFileSync(join(root, '.pHive/brand/logo/doorway-voice.svg'), join(out, 'logo.svg'));
  copyFileSync(join(root, '.pHive/brand/logo/doorway-voice-on-dark.svg'), join(out, 'logo-on-dark.svg'));
  copyFileSync(join(root, 'apps/operator-ui/public/favicon.svg'), join(out, 'favicon.svg'));
  cpSync(face, join(out, 'face'), { recursive: true });
  cpSync(demo, join(out, 'demo'), { recursive: true });
  const demoIndex = join(out, 'demo', 'index.html');
  writeFileSync(demoIndex, withDemoPolicy(readFileSync(demoIndex, 'utf8')));
  // GitHub Pages would otherwise run Jekyll over the folder and drop files that start with an underscore.
  writeFileSync(join(out, '.nojekyll'), '');
  return out;
}

function parseArgs(argv) {
  const options = {};
  for (let at = 0; at < argv.length; at += 1) {
    const name = argv[at];
    const value = argv[at + 1];
    if (!['--out', '--demo', '--face', '--version'].includes(name ?? '') || value === undefined) {
      throw new Error(
        `usage: scripts/site-build [--out <folder>] [--demo <demo build>] [--face <face build>] [--version <x.y.z>]`,
      );
    }
    options[name.slice(2)] = value;
    at += 1;
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const out = resolve(options.out ?? join(defaultRoot, 'dist-site'));
    const demo = resolve(options.demo ?? join(defaultRoot, 'apps/operator-ui/dist-demo'));
    const face = resolve(options.face ?? join(defaultRoot, 'apps/operator-ui/dist-site-face'));
    buildSite({ root: defaultRoot, out, demo, face, version: options.version });
    process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`site-build: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
