// PANT-3224: `cardea check live meeting <slug>` runs scripts/live/meet-e2e.mjs at a terminal only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { afterAll, describe, expect, it } from 'vitest';
import { registerCommands } from '../../src/cli/commands/check.js';
import { COMMAND_EXCLUSIONS } from '../../src/operations/exclusions.js';
import {
  LIVE_MEETING_SCRIPT,
  liveMeetingScript,
  runLiveMeetingCheck,
} from '../../src/operations/interactive/live-meeting.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'cardea-live-meeting-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const opts = { home: join(scratch, 'home'), attendee: 'desk@example.test', testerProfile: join(scratch, 'tester') };

describe('cardea check live meeting', () => {
  it('finds the check script of the checkout it sits in', () => {
    expect(liveMeetingScript()).toBe(resolve(repoRoot, LIVE_MEETING_SCRIPT));
    expect(liveMeetingScript(join(scratch, 'a', 'b', 'c.js'))).toBeUndefined();
  });

  it('runs the script with the resolved home, the attendee and the tester profile, and returns its exit code', async () => {
    const checkout = join(scratch, 'checkout');
    mkdirSync(join(checkout, 'scripts', 'live'), { recursive: true });
    mkdirSync(join(checkout, 'dist'), { recursive: true });
    writeFileSync(join(checkout, LIVE_MEETING_SCRIPT), '');
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const code = await runLiveMeetingCheck(
      'desk',
      { ...opts, record: false },
      {
        env: {},
        interactive: true,
        from: join(checkout, 'dist', 'x.js'),
        run: async (command, args) => {
          calls.push({ command, args });
          return 1;
        },
      },
    );
    expect(code).toBe(1);
    expect(calls).toEqual([
      {
        command: process.execPath,
        args: [
          join(checkout, LIVE_MEETING_SCRIPT),
          'desk',
          '--home',
          opts.home,
          '--attendee',
          opts.attendee,
          '--tester-profile',
          opts.testerProfile,
          '--no-record',
        ],
      },
    ]);
  });

  it('refuses without a terminal and outside a checkout, before anything runs', async () => {
    const run = async () => {
      throw new Error('ran');
    };
    await expect(runLiveMeetingCheck('desk', opts, { env: {}, interactive: false, run })).rejects.toThrow(
      /at a terminal/,
    );
    await expect(
      runLiveMeetingCheck('desk', opts, { env: {}, interactive: true, from: join(scratch, 'x.js'), run }),
    ).rejects.toThrow(/Cardea checkout/);
  });

  it('is a terminal-only command with a written exclusion', () => {
    const program = new Command();
    registerCommands(program);
    const meeting = program.commands
      .find((c) => c.name() === 'check')
      ?.commands.find((c) => c.name() === 'live')
      ?.commands.find((c) => c.name() === 'meeting');
    expect(meeting?.options.map((o) => o.long)).toEqual(['--attendee', '--tester-profile', '--no-record', '--home']);
    expect(COMMAND_EXCLUSIONS.find((e) => e.command === 'check live meeting')?.reason).toMatch(/never exposed/);
  });
});
