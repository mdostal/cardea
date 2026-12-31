// @vitest-environment node
// PANT-3649 (D133, D135, D110): no page sends a person to a terminal. Builds the app with the real vite config, reads
// the built page's text and the wizard script the demo replays, and fails on any command that is not on the short
// list below. A sentence on a page names the page and button that does the same thing; a command stays only where
// no page can do it yet, or where the change is decided at a terminal on purpose, closed under "At a terminal".
// `docs/operator-ui.md` states the rule and lists the same cases.
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
let outDir = '';

/** A command of Cardea or of another program, as a person would type it. */
const COMMAND =
  /\bcardea [a-z][a-z-]*(?: [a-z][a-z._-]*)?|\bcardea-server\b|\bclaude mcp [a-z]+|\btailscale (?:login|up)\b|\bnpx [@a-z][\w@/.-]*|\bnpm (?:run|install|ci|i)\b|\bbrew install\b|\bapt(?:-get)? install\b|\bsystemctl [a-z]+|\bsudo [a-z]+|\bcommand -v [a-z]+/g;

/** The kept cases: each command a page may still show, and why. Every one is shown closed under "At a terminal". */
const KEPT: readonly { command: RegExp; why: string }[] = [
  {
    command: /^cardea approve$/,
    why: 'A change decided at a terminal on purpose (docs/browser-approvals.md): ApproveHere and Approvals show its id.',
  },
  {
    command: /^cardea ui pair$/,
    why: 'The first device: before any device is signed in, no page can make a one-time code (Sign in, Add a device).',
  },
  {
    command: /^cardea door code$/,
    why: 'One code for all companies of an address (s51, D254): it is made on the computer itself, never on a page.',
  },
  {
    command: /^(?:cardea mcp|claude mcp add|command -v cardea)$/,
    why: 'With your AI: the AI client runs these itself; no page adds a server to another program.',
  },
  {
    command: /^cardea (?:doctor|status|try|start|talk)$/,
    why: 'Checks and the service at a terminal, beside the page that does the same (Finished, Where it runs, Comparison).',
  },
  {
    command:
      /^(?:cardea where (?:answer|pack|unpack|service)|cardea-server|cardea host (?:quote|rent|release)|cardea receptionist (?:remove|restore)|cardea storage (?:connect|backups)|cardea update mode)$/,
    why: 'Where it runs: moving, renting, removing, backups and updates are decided at a terminal on purpose.',
  },
  {
    command: /^cardea receptionist list$/,
    why: "Not shown: the finished page drops the add answer's `next` when it is this command.",
  },
  {
    command: /^cardea settings (?:wizard|set|rules)$/,
    why: 'Keys typed for an adapter, protected settings (D41), Gmail autonomy and never-say rules a page does not change yet.',
  },
  {
    command: /^cardea (?:meetings joiners|setup chrome|channels connect|trust promote|replies show|assistants set)$/,
    why: 'Meeting joiners, Chrome, channels, trust promotion, held replies and own-words manners: no page does these yet, or they are decided at a terminal on purpose.',
  },
  { command: /^cardea operator$/, why: 'Not a command: the class names of an operator line in the live view.' },
];

/** In the wizard script, `review` is the terminal's wording; the page shows `review_sections`, which is required. */
const TERMINAL_ONLY_KEYS = new Set(['review']);

/** A protected value's `command` is shown closed by SecretHandOff, beside the box that takes the key on the page. */
const KEPT_IN_SCRIPT: readonly RegExp[] = [/^cardea setup model$/];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

function strings(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof value === 'string') out.push({ path, text: value });
  else if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) strings(item, `${path}[${i}]`, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (!TERMINAL_ONLY_KEYS.has(key)) strings(item, `${path}.${key}`, out);
    }
  }
}

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'operator-ui-commands-'));
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    await build({
      root,
      configFile: join(root, 'vite.config.ts'),
      mode: 'production',
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
}, 120_000);

describe('no page sends a person to a terminal (PANT-3649)', () => {
  it('the built page shows only the kept commands, and every kept case is still there', () => {
    const found = new Set<string>();
    const problems: string[] = [];
    for (const file of files(outDir).filter((name) => /\.(?:js|html)$/.test(name))) {
      const text = readFileSync(file, 'utf8');
      for (const [command] of text.matchAll(COMMAND)) {
        found.add(command);
        if (!KEPT.some((kept) => kept.command.test(command))) {
          const at = text.indexOf(command);
          problems.push(`${relative(outDir, file)}: ${command} (…${text.slice(Math.max(0, at - 80), at + 60)}…)`);
        }
      }
    }
    expect(problems).toEqual([]);
    // A kept case no page shows any more comes off the list (and off docs/operator-ui.md).
    const unused = KEPT.filter((kept) => ![...found].some((command) => kept.command.test(command)));
    expect(unused.map((kept) => kept.command.source)).toEqual([]);
  });

  it('the wizard script shows only the kept commands', () => {
    const script = JSON.parse(readFileSync(join(root, 'src/demo/wizard-script.json'), 'utf8')) as unknown;
    const all: { path: string; text: string }[] = [];
    strings(script, '', all);
    const problems = all.flatMap(({ path, text }) =>
      [...text.matchAll(COMMAND)]
        .map(([command]) => command)
        .filter((command) => !(path.endsWith('.command') && KEPT_IN_SCRIPT.some((kept) => kept.test(command))))
        .map((command) => `${path}: ${command}`),
    );
    expect(problems).toEqual([]);
    expect(all.length).toBeGreaterThan(100);
  });

  it('the scan finds the commands it is meant to find', () => {
    const sample = [
      'Run cardea settings wizard studio numbers',
      'or run tailscale login',
      'npx cardea setup',
      'npm run build',
      'sudo reboot',
      'systemctl restart cardea',
      'claude mcp add cardea',
    ].join('\n');
    expect([...sample.matchAll(COMMAND)].map(([command]) => command)).toEqual([
      'cardea settings wizard',
      'tailscale login',
      'npx cardea',
      'npm run',
      'sudo reboot',
      'systemctl restart',
      'claude mcp add',
    ]);
  });
});
