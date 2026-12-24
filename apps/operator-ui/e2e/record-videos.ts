// The set-up videos (PANT-3399), made again from the current build for each release by
// `npm run videos -w @cardea/operator-ui -- [--out <dir>]` (plain Node, which strips the types).
//
// - `setup-browser.webm`: `cardea setup browser` on a new, empty home, signed in with the code it
//   prints, and the real browser wizard walked to the finished screen as `demo.spec.ts` walks the demo.
// - `setup-terminal.webm`: `cardea setup` on a new, empty home in a terminal (a pty through `script`),
//   the same answers typed, and its output played back in a small terminal on a page and recorded.
//   With CARDEA_VIDEO_KEY_FILE naming a file that holds a key for the suggested model, the key is
//   then entered on the finished screen and a short test talk is held (this calls the real model).
//
// Both run the built CLI (`apps/receptionist/dist/cli/main.js`) and UI (`apps/operator-ui/dist`), so
// run `npm run build` first; CARDEA_VIDEO_CLI names another command, such as
// `node_modules/.bin/tsx apps/receptionist/src/cli/main.ts`. With ffmpeg on the PATH each video is
// also written as an .mp4. Nothing is kept of the throwaway homes;
// their paths are shown as `<home>`. Needs Chromium, like `npm run ui:e2e`
// (CARDEA_UI_E2E_CHROMIUM names one), and `script`, which macOS and Linux have.

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, chromium } from 'playwright-core';
import { EXAMPLE, giveKey, tryIt, walkSetup } from './setup-walk.ts';

const UI_ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(UI_ROOT, '..', '..');
const SIZE = { width: 1280, height: 800 };
const COLS = 100;
const ROWS = 34;
/** Where a throwaway home is said to be, in the videos. */
const SHOWN_HOME = '<home>';

function option(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

/** The cardea command to record: CARDEA_VIDEO_CLI, or the built CLI. */
function cardeaCommand(): string[] {
  const named = process.env.CARDEA_VIDEO_CLI?.trim();
  if (named && !existsSync(join(UI_ROOT, 'dist', 'index.html')))
    throw new Error('no built operator UI: run `npm run build` first');
  if (named) return named.split(/\s+/);
  const built = join(REPO, 'apps', 'receptionist', 'dist', 'cli', 'main.js');
  if (!existsSync(join(UI_ROOT, 'dist', 'index.html')))
    throw new Error('no built operator UI: run `npm run build` first');
  if (!existsSync(built))
    throw new Error(`no built CLI at ${built}: run \`npm run build\` first, or set CARDEA_VIDEO_CLI`);
  return [process.execPath, built];
}

/** What the test talk says, one line at a time. */
const TALK = ['Hi, what can you help me with?', 'I would like a quote for a new website. My name is Sam.'];

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Runs a command in a pseudo-terminal of COLS by ROWS through `script`, so it sees a terminal, in a
 * process group of its own for `stop`, with CARDEA_HOME set to `home`. Its input comes through `cat`: `script` on macOS takes a
 * pipe but not the socket Node gives a child.
 */
function inTerminal(command: string[], home: string, port?: number): ChildProcess {
  const line = `stty cols ${COLS} rows ${ROWS} 2>/dev/null; exec ${command.map(quote).join(' ')}`;
  const script =
    process.platform === 'darwin'
      ? `script -q /dev/null sh -c ${quote(line)}`
      : `script -qfec ${quote(`sh -c ${quote(line)}`)} /dev/null`;
  return spawn('sh', ['-c', `cat | ${script}`], {
    cwd: REPO,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    // The home in the environment too: whatever resolves it from there stays in the throwaway home.
    env: {
      ...process.env,
      CARDEA_HOME: home,
      ...(port === undefined ? {} : { CARDEA_PORT: String(port) }),
      TERM: 'xterm-256color',
      FORCE_COLOR: '1',
      COLUMNS: String(COLS),
      LINES: String(ROWS),
    },
  });
}

const plainText = (text: string) =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escapes are what is removed
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007|\u001b./g, '')
    .replaceAll('\r', '');

/** Stops the command and everything it started, as Ctrl-C would. */
function stop(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, 'SIGINT');
  } catch {
    // Already gone.
  }
}

async function launch(): Promise<Browser> {
  const executablePath = process.env.CARDEA_UI_E2E_CHROMIUM || undefined;
  return chromium.launch({ headless: true, args: ['--disable-gpu'], executablePath });
}

/** Records the page as `name`.webm in `out` while `work` runs, from a new browser context. */
async function recordPage(
  browser: Browser,
  out: string,
  name: string,
  work: (page: import('playwright-core').Page) => Promise<void>,
) {
  // Keep the recording and its final name on the same filesystem for the atomic rename.
  const dir = mkdtempSync(join(out, '.cardea-video-'));
  const context = await browser.newContext({ viewport: SIZE, recordVideo: { dir, size: SIZE } });
  const page = await context.newPage();
  try {
    await work(page);
  } catch (error) {
    await page.screenshot({ path: join(out, `${name}-failure.png`), fullPage: true }).catch(() => undefined);
    throw error;
  } finally {
    await context.close();
  }
  const video = await page.video()?.path();
  if (!video) throw new Error(`no video was recorded for ${name}`);
  const target = join(out, `${name}.webm`);
  renameSync(video, target);
  rmSync(dir, { recursive: true, force: true });
  if (spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0) {
    const mp4 = join(out, `${name}.mp4`);
    const made = spawnSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-i',
      target,
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      mp4,
    ]);
    if (made.status !== 0) throw new Error(`ffmpeg could not write ${mp4}: ${made.stderr}`);
  }
  return target;
}

/** A port nothing listens on, so that a Cardea already running on this machine is left alone. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** The browser set-up: `cardea setup browser`, the code typed into the sign-in, the wizard walked. */
async function recordBrowser(browser: Browser, cli: string[], out: string): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-home-'));
  const child = inTerminal([...cli, 'setup', 'browser', '--home', home], home, await freePort());
  try {
    const { url, code } = await new Promise<{ url: string; code: string }>((done, failed) => {
      let text = '';
      // Its input stays open when the command stops, so its end is read from what it printed, or from the clock.
      const late = setTimeout(() => failed(new Error(`cardea setup browser gave no code: ${text}`)), 120_000);
      const read = (chunk: Buffer) => {
        text += plainText(chunk.toString());
        const found = /Open (\S+) and sign in with this code:\s+(\S+)/.exec(text);
        if (found?.[1] && found[2]) {
          clearTimeout(late);
          done({ url: found[1], code: found[2] });
        } else if (/^error: /m.test(text)) {
          clearTimeout(late);
          failed(new Error(`cardea setup browser stopped: ${text}`));
        }
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', read);
      child.on('exit', (status) => failed(new Error(`cardea setup browser stopped (${status}): ${text}`)));
    });
    return await recordPage(browser, out, 'setup-browser', async (page) => {
      await page.goto(url);
      await page.waitForTimeout(800);
      await page.getByLabel('Pairing code').pressSequentially(code, { delay: 60 });
      await page.waitForTimeout(400);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('link', { name: /^Step by step/ }).click();
      await walkSetup(page, { pauseMs: 700, onStep: (title) => console.log(`videos: ${title}`) });
      const keyFile = process.env.CARDEA_VIDEO_KEY_FILE?.trim();
      if (keyFile) {
        await giveKey(page, readFileSync(keyFile, 'utf8').trim(), { pauseMs: 700 });
        await tryIt(page, TALK, { pauseMs: 1800 });
      }
      await page.waitForTimeout(2500);
    });
  } finally {
    stop(child);
    rmSync(home, { recursive: true, force: true });
  }
}

interface Frame {
  /** Milliseconds since the start. */
  at: number;
  data: string;
}

/** What is typed at a prompt, by its label; Enter takes what every other prompt offers. */
const TYPED: [RegExp, string][] = [
  [/Assistant's name/, EXAMPLE.assistant],
  [/Business or personal name/, EXAMPLE.brand],
];

/**
 * Runs `cardea setup` in a terminal and answers it as a person would: when the output goes quiet,
 * the answer for the prompt shown is typed a key at a time, then Enter, until it is set up and the
 * offer to try it is passed by. Returns what it printed, when.
 */
async function captureTerminal(cli: string[]): Promise<Frame[]> {
  const home = mkdtempSync(join(tmpdir(), 'cardea-home-'));
  const child = inTerminal([...cli, 'setup', '--home', home], home);
  const started = Date.now();
  const frames: Frame[] = [];
  const shown = (data: string) => data.replaceAll(home, SHOWN_HOME).replaceAll(resolve(home), SHOWN_HOME);
  try {
    await new Promise<void>((done, failed) => {
      let sinceAnswer = '';
      let all = '';
      let quiet: NodeJS.Timeout | undefined;
      let answers = 0;
      let typing = false;
      const answer = async () => {
        answers += 1;
        if (answers > 80) return failed(new Error(`cardea setup kept asking: ${plainText(sinceAnswer)}`));
        // The open prompt is the last one marked ◆; those answered are redrawn with ◇.
        const text = plainText(sinceAnswer);
        const prompt = text.slice(Math.max(0, text.lastIndexOf('◆')));
        const typed = TYPED.find(([label]) => label.test(prompt))?.[1] ?? '';
        sinceAnswer = '';
        typing = true;
        for (const key of typed) {
          child.stdin?.write(key);
          await new Promise((wait) => setTimeout(wait, 55));
        }
        child.stdin?.write('\r');
        typing = false;
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        const data = chunk.toString();
        frames.push({ at: Date.now() - started, data: shown(data) });
        sinceAnswer += data;
        all += data;
        clearTimeout(quiet);
        quiet = setTimeout(() => {
          if (!typing) void answer();
        }, 700);
      });
      child.on('exit', (status) => {
        clearTimeout(quiet);
        if (status === 0 && /Next: /.test(plainText(all))) done();
        else failed(new Error(`cardea setup stopped (${status}): ${plainText(all).slice(-2000)}`));
      });
    });
    return frames;
  } finally {
    stop(child);
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Plays terminal output back in a <pre> on the page, at the pace it came, with the few escapes the
 * prompts use: cursor moves, line and screen erases, colours and hiding the cursor. Runs in the page.
 */
function playTerminal({
  frames,
  cols,
  rows,
  maxGap,
  showCursor,
}: {
  frames: Frame[];
  cols: number;
  rows: number;
  maxGap: number;
  showCursor: boolean;
}) {
  type Cell = { ch: string; style: string };
  const blank = (): Cell => ({ ch: ' ', style: '' });
  const line = () => Array.from({ length: cols }, blank);
  const screen: Cell[][] = Array.from({ length: rows }, line);
  let row = 0;
  let col = 0;
  let cursorShown = true;
  let sgr = { bold: false, dim: false, italic: false, underline: false, inverse: false, fg: '', bg: '' };
  const palette = ['#2e3436', '#ef6b6b', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#d3d7cf'];
  const bright = ['#555753', '#ff8f8f', '#a6f26a', '#fff68f', '#9ec3ef', '#d4a8d0', '#7ff2f2', '#eeeeec'];
  const cube = (n: number) => {
    if (n < 8) return palette[n] ?? '';
    if (n < 16) return bright[n - 8] ?? '';
    if (n >= 232) {
      const v = 8 + (n - 232) * 10;
      return `rgb(${v},${v},${v})`;
    }
    const c = n - 16;
    const level = (x: number) => (x === 0 ? 0 : 55 + x * 40);
    return `rgb(${level(Math.floor(c / 36))},${level(Math.floor(c / 6) % 6)},${level(c % 6)})`;
  };
  const styleOf = () => {
    const fg = sgr.inverse ? sgr.bg || '#1d1f21' : sgr.fg;
    const bg = sgr.inverse ? sgr.fg || '#e6e6e6' : sgr.bg;
    return [
      fg && `color:${fg}`,
      bg && `background:${bg}`,
      sgr.bold && 'font-weight:bold',
      sgr.dim && 'opacity:0.6',
      sgr.italic && 'font-style:italic',
      sgr.underline && 'text-decoration:underline',
    ]
      .filter(Boolean)
      .join(';');
  };
  const scroll = () => {
    while (row >= rows) {
      screen.shift();
      screen.push(line());
      row -= 1;
    }
  };
  const setCell = (r: number, c: number, cell: Cell) => {
    const cells = screen[r];
    if (cells) cells[c] = cell;
  };
  const put = (ch: string) => {
    if (col >= cols) {
      col = 0;
      row += 1;
      scroll();
    }
    setCell(row, col, { ch, style: styleOf() });
    col += 1;
  };
  const setSgr = (params: number[]) => {
    for (let i = 0; i < params.length; i += 1) {
      const p = params[i] ?? 0;
      if (p === 0) sgr = { bold: false, dim: false, italic: false, underline: false, inverse: false, fg: '', bg: '' };
      else if (p === 1) sgr.bold = true;
      else if (p === 2) sgr.dim = true;
      else if (p === 3) sgr.italic = true;
      else if (p === 4) sgr.underline = true;
      else if (p === 7) sgr.inverse = true;
      else if (p === 22) sgr = { ...sgr, bold: false, dim: false };
      else if (p === 23) sgr.italic = false;
      else if (p === 24) sgr.underline = false;
      else if (p === 27) sgr.inverse = false;
      else if (p >= 30 && p <= 37) sgr.fg = palette[p - 30] ?? '';
      else if (p >= 90 && p <= 97) sgr.fg = bright[p - 90] ?? '';
      else if (p === 39) sgr.fg = '';
      else if (p >= 40 && p <= 47) sgr.bg = palette[p - 40] ?? '';
      else if (p >= 100 && p <= 107) sgr.bg = bright[p - 100] ?? '';
      else if (p === 49) sgr.bg = '';
      else if (p === 38 || p === 48) {
        const colour =
          params[i + 1] === 5 ? cube(params[i + 2] ?? 0) : `rgb(${params[i + 2]},${params[i + 3]},${params[i + 4]})`;
        i += params[i + 1] === 5 ? 2 : 4;
        if (p === 38) sgr.fg = colour;
        else sgr.bg = colour;
      }
    }
  };
  const csi = (params: string, final: string) => {
    if (params.startsWith('?')) {
      if (params === '?25l') cursorShown = false;
      if (params === '?25h') cursorShown = true;
      return;
    }
    const nums = params.split(';').map((n) => (n === '' ? Number.NaN : Number(n)));
    const first = nums[0] ?? Number.NaN;
    const n = Number.isNaN(first) ? 1 : first;
    const clamp = () => {
      row = Math.max(0, Math.min(rows - 1, row));
      col = Math.max(0, Math.min(cols - 1, col));
    };
    if (final === 'A') row -= n;
    else if (final === 'B') row += n;
    else if (final === 'C') col += n;
    else if (final === 'D') col -= n;
    else if (final === 'E') {
      row += n;
      col = 0;
    } else if (final === 'F') {
      row -= n;
      col = 0;
    } else if (final === 'G') col = n - 1;
    else if (final === 'H' || final === 'f') {
      row = n - 1;
      col = (Number.isNaN(nums[1]) || nums[1] === undefined ? 1 : nums[1]) - 1;
    } else if (final === 'K') {
      const mode = Number.isNaN(first) ? 0 : first;
      for (let c = mode === 0 ? col : 0; c < (mode === 1 ? col + 1 : cols); c += 1) setCell(row, c, blank());
    } else if (final === 'J') {
      const mode = Number.isNaN(first) ? 0 : first;
      if (mode === 0) {
        for (let c = col; c < cols; c += 1) setCell(row, c, blank());
        for (let r = row + 1; r < rows; r += 1) screen[r] = line();
      } else if (mode >= 2) for (let r = 0; r < rows; r += 1) screen[r] = line();
    } else if (final === 'm') setSgr(nums.map((v) => (Number.isNaN(v) ? 0 : v)));
    clamp();
  };
  const feed = (data: string) => {
    for (let i = 0; i < data.length; i += 1) {
      const ch = data[i] ?? '';
      if (ch === '\u001b') {
        const next = data[i + 1];
        if (next === '[') {
          let j = i + 2;
          while (j < data.length && !/[@-~]/.test(data[j] ?? '')) j += 1;
          csi(data.slice(i + 2, j), data[j] ?? '');
          i = j;
        } else if (next === ']') {
          const end = data.indexOf('\u0007', i);
          i = end === -1 ? data.length : end;
        } else i += 1;
      } else if (ch === '\r') col = 0;
      else if (ch === '\n') {
        row += 1;
        scroll();
      } else if (ch === '\b') col = Math.max(0, col - 1);
      else if (ch >= ' ') put(ch);
    }
  };
  const pre = document.createElement('pre');
  document.body.append(pre);
  const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const render = () => {
    pre.innerHTML = screen
      .map((cells, r) => {
        let html = '';
        let run = '';
        let style: string | null = null;
        const flush = () => {
          if (run) html += style ? `<span style="${style}">${escapeHtml(run)}</span>` : escapeHtml(run);
          run = '';
        };
        cells.forEach((cell, c) => {
          const cellStyle =
            showCursor && cursorShown && r === row && c === col ? 'background:#e6e6e6;color:#1d1f21' : cell.style;
          if (cellStyle !== style) {
            flush();
            style = cellStyle;
          }
          run += cell.ch;
        });
        flush();
        return html;
      })
      .join('\n');
  };
  render();
  return new Promise<void>((done) => {
    let index = 0;
    let last = 0;
    const step = () => {
      if (index >= frames.length) return done();
      const frame = frames[index];
      index += 1;
      if (frame === undefined) return done();
      setTimeout(
        () => {
          feed(frame.data);
          render();
          step();
        },
        Math.min(frame.at - last, maxGap),
      );
      last = frame.at;
    };
    step();
  });
}

const TERMINAL_PAGE = `<!doctype html><html><head><style>
  body { margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center; background: #111315; }
  pre { margin: 0; padding: 18px 22px; background: #1d1f21; color: #e6e6e6; border-radius: 10px;
        font: 14px/1.35 Menlo, "DejaVu Sans Mono", Consolas, monospace; box-shadow: 0 10px 40px rgba(0,0,0,.5); }
</style></head><body></body></html>`;

/** The terminal set-up: `cardea setup`, typed into, played back on a page and recorded. */
async function recordTerminal(browser: Browser, frames: Frame[], out: string): Promise<string> {
  // The command line, typed at a prompt, before what it printed.
  const typed = `cardea setup --home ${SHOWN_HOME}`;
  const intro: Frame[] = [
    { at: 0, data: '$ ' },
    ...[...typed].map((ch, i) => ({ at: 600 + i * 60, data: ch })),
    { at: 600 + typed.length * 60 + 400, data: '\r\n' },
  ];
  const offset = intro.at(-1)?.at ?? 0;
  const all = [
    ...intro,
    ...frames.map((frame) => ({ at: frame.at + offset, data: frame.data })),
    { at: (frames.at(-1)?.at ?? 0) + offset + 3000, data: '' },
  ];
  return recordPage(browser, out, 'setup-terminal', async (page) => {
    await page.setContent(TERMINAL_PAGE);
    await page.evaluate(playTerminal, { frames: all, cols: COLS, rows: ROWS, maxGap: 1200, showCursor: false });
  });
}

const out = resolve(option('--out') ?? join(UI_ROOT, 'dist-videos'));
mkdirSync(out, { recursive: true });
const cli = cardeaCommand();
// The terminal is answered before the browser starts, so the two runs never share the machine.
const frames = await captureTerminal(cli);
console.log(`videos: the terminal set-up printed ${frames.length} times`);
// A browser of its own for each video: one recording is never left with another's state.
for (const record of [
  (browser: Browser) => recordBrowser(browser, cli, out),
  (browser: Browser) => recordTerminal(browser, frames, out),
]) {
  const browser = await launch();
  try {
    console.log(`videos: ${await record(browser)}`);
  } finally {
    await browser.close();
  }
}
