// s31-site (PANT-3697): the website, built by scripts/site-build from site/ and the browser demo. The page
// says what Cardea does and offers Install and Try it; the Mac gets the app, Linux and Windows the line; the
// demo sits under demo/; nothing loads from another host and the content policy is in each page; a claim
// whose live check has not passed is marked; every cost has its date and source; no hosted or paid version.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { UI_HEADERS } from '../../apps/receptionist/src/control/ui/static.js';
import { checkInternalWords, checkSitePageClaims, INTERNAL_WORDS } from '../../scripts/docs-check.mjs';
import { type Ledger, type LiveCheck, loadLedger, NOT_PROVEN, REQUIRED_CHECK_IDS } from '../../scripts/live-checks.mjs';
import {
  buildSite,
  checkSiteClaims,
  costRows,
  DEMO_CSP,
  externalLoads,
  PAGE_CSP,
  pageItems,
  renderProven,
  UNPROVEN_MARK,
} from '../../scripts/site-build.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

/** A stand-in for apps/operator-ui/dist-demo: an index and one script, with relative paths like the real build. */
function fakeDemo(): string {
  const dir = temp('cardea-site-demo-');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n    <title>Cardea demo</title>\n    <script type="module" crossorigin src="./assets/index.js"></script>\n  </head>\n  <body><div id="root"></div></body>\n</html>\n',
  );
  writeFileSync(join(dir, 'assets', 'index.js'), 'document.title = "Cardea demo";\n');
  return dir;
}

/** A stand-in for apps/operator-ui/dist-site-face: the face script and its 3D chunk. */
function fakeFace(): string {
  const dir = temp('cardea-site-face-');
  writeFileSync(join(dir, 'face.js'), 'const load = () => import("./face-three-x.js");\n');
  writeFileSync(join(dir, 'face-three-x.js'), 'export const three = 1;\n');
  return dir;
}

const ledger = loadLedger(repoRoot) as Ledger;

function built(version?: string) {
  const out = temp('cardea-site-out-');
  buildSite({ root: repoRoot, out, demo: fakeDemo(), face: fakeFace(), version, ledger });
  return { out, page: readFileSync(join(out, 'index.html'), 'utf8') };
}

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('the built page', () => {
  const { out, page } = built('0.1.0');

  it('says what Cardea does and offers Install and Try it in your browser on the first screen', () => {
    const hero = /<section class="hero"[\s\S]*?<\/section>/.exec(page)?.[0] ?? '';
    expect(plain(hero)).toMatch(/answers your phone/i);
    expect(hero).toMatch(/<a[^>]+href="#install"[^>]*>\s*Install\s*<\/a>/);
    expect(hero).toMatch(/<a[^>]+href="demo\/"[^>]*>\s*Try it in your browser\s*<\/a>/);
  });

  it('gives a Mac the app of the named release and Linux and Windows the line with a copy button', () => {
    expect(page).toContain(
      'href="https://github.com/mdostal/cardea/releases/download/v0.1.0/Install-Cardea-0.1.0.zip"',
    );
    // Download, read, run comes first; the one line that does the same follows it.
    const steps = page.indexOf(
      'curl -fsSLO https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install\nbash install',
    );
    const line = page.indexOf(
      'curl -fsSL https://raw.githubusercontent.com/mdostal/cardea/main/scripts/install | bash',
    );
    expect(steps).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(steps);
    expect(page).toMatch(/<button[^>]*data-copy[^>]*>[^<]*Copy/);
    expect(plain(page)).toMatch(/Windows.*Ubuntu.*Microsoft Store/);
  });

  it('without a version sends a Mac to the newest release page', () => {
    expect(built().page).toContain('href="https://github.com/mdostal/cardea/releases/latest"');
  });

  it('shows the face high on the page as a picture first, with the state buttons and 3D for the script to show', () => {
    const hero = /<section class="hero"[\s\S]*?<\/section>/.exec(page)?.[0] ?? '';
    const face = /<figure class="face"[\s\S]*?<\/figure>/.exec(hero)?.[0] ?? '';
    expect(face).toMatch(/<svg[^>]+data-face-picture[^>]+role="img"[^>]+aria-label="[^"]+"/);
    for (const state of ['listening', 'thinking', 'speaking', 'pleased']) {
      expect(face).toMatch(new RegExp(`<button[^>]+data-state="${state}"`));
    }
    // Without the script the buttons stay hidden; the picture reads alone.
    expect(face).toMatch(/<div class="face-controls" data-face-controls hidden>/);
    expect(face).toMatch(/<button[^>]+data-face-3d hidden>/);
    expect(plain(face)).toMatch(/bring your own face and voice/i);
    // The 3D part is not loaded with the page: only the small face script is.
    expect(page).toContain('<script type="module" src="face/face.js"></script>');
    expect(page).not.toMatch(/face-three/);
    expect(readFileSync(join(out, 'face', 'face-three-x.js'), 'utf8')).toContain('three');
  });

  it('lists five differences, each with the page of the docs that shows it, and names no competitor', () => {
    const apart = /<section id="apart"[\s\S]*?<\/section>/.exec(page)?.[0] ?? '';
    const rows = apart.match(/<li class="card">[\s\S]*?<\/li>/g) ?? [];
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row).toMatch(
        /<a href="https:\/\/github\.com\/mdostal\/cardea\/blob\/main\/docs\/[a-z-]+\.md(#[a-z-]+)?">/,
      );
    }
    for (const word of [
      'several assistants',
      'swapped',
      'checked before callers hear',
      'costs',
      'cannot change its rules',
    ]) {
      expect(plain(apart).toLowerCase()).toContain(word);
    }
  });

  it("links the maker's other tools near the end, as plain links", () => {
    const maker = /<section id="maker"[\s\S]*?<\/section>/.exec(page)?.[0] ?? '';
    expect(maker).toContain('<a href="https://github.com/mdostal">');
    expect(maker).toContain('<a href="https://flayr.social">');
    expect(maker).not.toMatch(/target=|<script|<img/);
    expect(page.indexOf('id="maker"')).toBeGreaterThan(page.indexOf('id="questions"'));
  });

  it('says "not proven live" once on the first screen and uses the mark that links to the list elsewhere', () => {
    const text = plain(page.replace(/<section id="proven"[\s\S]*?<\/section>/, ''));
    expect(text.match(/not proven live/gi)).toHaveLength(1);
    const marks = page.split(UNPROVEN_MARK).length - 1;
    expect(marks).toBeGreaterThanOrEqual(5);
    // Each place that uses the mark is the same link, and the source page uses the same markup.
    expect(page.match(/class="unproven"/g)).toHaveLength(marks);
    expect(page).toMatch(/<td>Phone line <a class="unproven"/);
  });

  it('puts the demo under demo/ with its own files', () => {
    expect(readFileSync(join(out, 'demo', 'assets', 'index.js'), 'utf8')).toContain('Cardea demo');
  });

  it('carries the content policy in the page and in the demo, and loads nothing from another host', () => {
    const demo = readFileSync(join(out, 'demo', 'index.html'), 'utf8');
    for (const html of [page, demo]) {
      expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
      expect(externalLoads(html)).toEqual([]);
    }
    expect(page).toContain(`content="${PAGE_CSP}"`);
    // frame-ancestors is ignored in a meta tag and the browser warns about it: it is left out there.
    expect(demo).not.toContain('frame-ancestors');
    expect(demo).toContain("default-src 'self'");
    for (const file of ['site.css', 'site.js']) expect(readFileSync(join(out, file), 'utf8').length).toBeGreaterThan(0);
  });

  it('sets no cookie and keeps nothing in storage', () => {
    const script = readFileSync(join(out, 'site.js'), 'utf8');
    expect(script).not.toMatch(/document\.cookie|localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest/);
  });

  it('gives each cost its date and source and offers no hosted or paid version', () => {
    const costs = /<section[^>]*id="costs"[\s\S]*?<\/section>/.exec(page)?.[0] ?? '';
    const rows = [...costs.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map((row) => plain(row[0])).slice(1);
    expect(rows.length).toBe(costRows().length);
    for (const row of rows) {
      expect(row).toMatch(/\$\d/);
      expect(row).toMatch(/\d{4}-\d{2}-\d{2}/);
    }
    for (const cost of costRows()) {
      expect(cost.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(cost.source.length).toBeGreaterThan(3);
    }
    expect(plain(costs)).toMatch(/billed by/i);
    expect(plain(page)).not.toMatch(
      /\b(sign up|subscribe|pricing plans?|hosted version|our cloud|free trial|per seat)\b/i,
    );
  });

  it('names no internal product and no ticket', () => {
    const text = plain(page);
    for (const word of INTERNAL_WORDS) {
      const pattern = word === 'PANT-<n>' ? /PANT-\d+/ : new RegExp(`(^|[^A-Za-z0-9])${word}(?![A-Za-z0-9])`, 'i');
      expect(text, word).not.toMatch(pattern);
    }
  });

  it('marks every claim whose live check has not passed', () => {
    expect(checkSiteClaims('index.html', page, ledger)).toEqual([]);
  });

  it('has no animation and keeps still under reduced motion', () => {
    const css = readFileSync(join(out, 'site.css'), 'utf8');
    expect(css).not.toMatch(/@keyframes|animation\s*:/);
    expect(css).toMatch(/prefers-reduced-motion: reduce/);
    expect(page).not.toMatch(/<(video|audio)[^>]*autoplay/);
  });
});

describe('claims on the page follow docs/live-checks.yaml', () => {
  const meeting: LiveCheck = {
    id: 'meeting-live-check',
    title: 'Joins a real meeting',
    status: 'not_run',
    claims: ['joins meetings'],
  };
  const open: Ledger = { version: 1, checks: [meeting] };

  it('finds an unmarked claim in a paragraph or a list item', () => {
    expect(checkSiteClaims('x.html', '<p>It joins meetings for you.</p>', open)).toHaveLength(1);
    expect(checkSiteClaims('x.html', '<ul><li>It joins meetings.</li></ul>', open)).toHaveLength(1);
    expect(checkSiteClaims('x.html', `<li>It joins meetings (${NOT_PROVEN} yet).</li>`, open)).toEqual([]);
  });

  it('reads the mark as its label, so an item with the mark says "not proven live"', () => {
    const mark = `<a class="unproven" href="#proven" aria-label="${NOT_PROVEN} yet, see the list">◇</a>`;
    expect(checkSiteClaims('x.html', `<p>It joins meetings ${mark}.</p>`, open)).toEqual([]);
    expect(pageItems(`<p>It joins meetings ${mark}.</p>`)).toEqual([
      `It joins meetings ${NOT_PROVEN} yet, see the list .`,
    ]);
    // Another link, or a mark without the words, does not count.
    expect(checkSiteClaims('x.html', '<p>It joins meetings <a href="#proven">◇</a>.</p>', open)).toHaveLength(1);
    expect(
      checkSiteClaims(
        'x.html',
        '<p>It joins meetings <a class="unproven" href="#proven" aria-label="soon">◇</a>.</p>',
        open,
      ),
    ).toHaveLength(1);
  });

  it('lets a passed check make its claim', () => {
    const passed: Ledger = {
      version: 1,
      checks: [{ ...meeting, status: 'passed', date: '2026-12-27', evidence: 'x' }],
    };
    expect(checkSiteClaims('x.html', '<p>It joins meetings for you.</p>', passed)).toEqual([]);
  });

  it('splits a page into its paragraphs, list items, headings and cells', () => {
    expect(pageItems('<h2>A</h2><p>B <b>c</b></p><ul><li>D</li></ul><table><tr><td>E</td></tr></table>')).toEqual([
      'A',
      'B c',
      'D',
      'E',
    ]);
  });

  it('lists the first release checks with their state', () => {
    const html = renderProven(ledger);
    for (const id of REQUIRED_CHECK_IDS) {
      const check = ledger.checks.find((one) => one.id === id);
      expect(html).toContain(`data-check="${id}"`);
      if (check?.status !== 'passed') expect(html).toMatch(new RegExp(`data-check="${id}"[^]*?${NOT_PROVEN}`));
    }
    const proven = renderProven({
      version: 1,
      checks: REQUIRED_CHECK_IDS.map((id) => ({ id, title: id, status: 'passed', date: '2026-12-27', evidence: 'x' })),
    });
    expect(proven).not.toContain(NOT_PROVEN);
    expect(proven).toContain('2026-12-27');
  });
});

describe('scripts/site-build', () => {
  it('refuses a missing demo build with a plain message', () => {
    const out = temp('cardea-site-cli-');
    const run = spawnSync(
      process.execPath,
      [join(repoRoot, 'scripts', 'site-build.mjs'), '--out', out, '--demo', join(out, 'nothing')],
      { encoding: 'utf8' },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/npm run build/);
  });

  it('refuses a missing face build with a plain message', () => {
    const out = temp('cardea-site-cli-');
    const run = spawnSync(
      process.execPath,
      [join(repoRoot, 'scripts', 'site-build.mjs'), '--out', out, '--demo', fakeDemo(), '--face', join(out, 'nothing')],
      { encoding: 'utf8' },
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/no face build.*npm run build/);
  });

  it('builds the folder from the command line', () => {
    const out = join(temp('cardea-site-cli-'), 'site');
    const run = spawnSync(
      'bash',
      [
        join(repoRoot, 'scripts', 'site-build'),
        '--out',
        out,
        '--demo',
        fakeDemo(),
        '--face',
        fakeFace(),
        '--version',
        '0.1.0',
      ],
      { encoding: 'utf8' },
    );
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(out);
    expect(readFileSync(join(out, 'demo', 'index.html'), 'utf8')).toContain('Content-Security-Policy');
    expect(readFileSync(join(out, '.nojekyll'), 'utf8')).toBe('');
    expect(readFileSync(join(out, 'face', 'face.js'), 'utf8')).toContain('import(');
  });
});

describe('docs-check on the website', () => {
  it('passes the page as it is and checks its claims and internal words', () => {
    expect(checkSitePageClaims(repoRoot)).toEqual([]);
    expect(checkInternalWords(repoRoot).filter((problem) => problem.includes('site/index.html'))).toEqual([]);
  });

  it('fails a page that makes an unproven claim or names an internal word', () => {
    const root = temp('cardea-site-docs-');
    mkdirSync(join(root, 'site'));
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs', 'live-checks.yaml'), readFileSync(join(repoRoot, 'docs', 'live-checks.yaml')));
    writeFileSync(
      join(root, 'site', 'index.html'),
      '<main><p>Cardea joins your Google Meet calls.</p><p>Built on Pantheon.</p></main>\n',
    );
    expect(checkSitePageClaims(root).join('\n')).toMatch(/website: site\/index.html: item 1:/);
    expect(checkInternalWords(root).join('\n')).toMatch(/site\/index.html:1: "Pantheon"/);
  });
});

describe('the demo policy on the website', () => {
  it('is the policy cardea demo sends, without frame-ancestors, which a meta tag cannot carry', () => {
    const sent = (UI_HEADERS['content-security-policy'] ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part !== '' && !part.startsWith('frame-ancestors'));
    expect(DEMO_CSP.split(';').map((part) => part.trim())).toEqual(sent);
  });
});
