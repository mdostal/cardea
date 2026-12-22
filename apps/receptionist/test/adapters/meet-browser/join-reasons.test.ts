// PANT-3268: a Google Meet join that fails for a cause Cardea knows says which, with its one-line fix;
// any other error is told once, by class and cleaned message, never with the link or page text.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TtsAdapter } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openAttachedChrome, ProfileInUseError } from '../../../src/adapters/channel/meet-browser/attach.js';
import { ChromeMissingError, openChrome } from '../../../src/adapters/channel/meet-browser/chrome.js';
import { type DisplayHold, NoDisplayError } from '../../../src/adapters/channel/meet-browser/display.js';
import { googleMeet, type MeetBrowser } from '../../../src/adapters/channel/meet-browser/google-meet.js';
import { chromeFile } from '../../../src/adapters/channel/meet-browser/install.js';
import type { JoinErrorInfo } from '../../../src/adapters/channel/meet-browser/join-error.js';
import { JoinResultSchema } from '../../../src/contracts/meeting.js';
import { joinFixOf } from '../../../src/meetings/join-fixes.js';
import { meetingClock } from '../../meetings/rig.js';

const LINK = 'https://meet.google.com/abc-defg-hij?authuser=1';
const voice = { id: 'fake', formats: ['wav'], maxChars: 4000 } as unknown as TtsAdapter;

function join_(open: (dir: string) => Promise<MeetBrowser>, hasVoice = true) {
  const told: JoinErrorInfo[] = [];
  const meet = googleMeet(
    '/desk',
    async () => (hasVoice ? voice : undefined),
    meetingClock(),
    open,
    undefined,
    undefined,
    undefined,
    undefined,
    (info) => told.push(info),
  );
  const result = meet.enter({
    meetingId: 'meeting-0001',
    target: { platform: 'google_meet', link: LINK, displayName: 'Example Desk (AI assistant)' },
    signal: new AbortController().signal,
    onWaiting: () => {},
  });
  return { result, told };
}

const throwing = (error: unknown) => async (): Promise<MeetBrowser> => {
  throw error;
};

describe('PANT-3268 a Google Meet join that fails for a known cause', () => {
  const known = [
    [
      'chrome_missing',
      throwing(new ChromeMissingError()),
      'Run cardea setup chrome, or put google-chrome-stable on the PATH of the shell that starts Cardea, then restart it.',
    ],
    [
      'no_display',
      throwing(new NoDisplayError('no Xvfb.', 'Install Xvfb.')),
      'Set display to auto and install Xvfb or gamescope, then run cardea doctor.',
    ],
    [
      'profile_in_use',
      throwing(new ProfileInUseError()),
      "Close the other Chrome window open on the receptionist's profile, then try again.",
    ],
  ] as const;

  it.each(known)('%s says its reason and its fix', async (reason, open, fix) => {
    const { result, told } = join_(open);
    const settled = await result;
    expect(settled).toEqual({ state: 'failed', reason });
    expect(JoinResultSchema.safeParse(settled).success).toBe(true);
    expect(joinFixOf(reason, 'front-desk')).toBe(fix);
    // A known cause is a reason, not a log line.
    expect(told).toEqual([]);
  });

  it('no_voice says its reason and its fix, without opening Chrome', async () => {
    const open = vi.fn(throwing(new Error('never opened')));
    const { result, told } = join_(open, false);
    expect(await result).toEqual({ state: 'failed', reason: 'no_voice' });
    expect(open).not.toHaveBeenCalled();
    expect(joinFixOf('no_voice', 'front-desk')).toBe(
      'Choose a voice for the receptionist: run cardea settings wizard front-desk tts.',
    );
    expect(told).toEqual([]);
  });

  it('any other error is logged once, by class and message, without the link or page text', async () => {
    class TimeoutError extends Error {
      override name = 'TimeoutError';
    }
    const error = new TimeoutError(
      `page.goto: Timeout 30000ms exceeded navigating to ${LINK} from host@example.com on 192.0.2.7 near "Ask to join"\nCall log:\n  - waiting for getByRole('button', { name: 'Join now' })`,
    );
    const { result, told } = join_(throwing(error));
    expect(await result).toEqual({ state: 'failed', reason: 'provider_error' });
    expect(joinFixOf('provider_error', 'front-desk')).toBeNull();
    expect(told).toHaveLength(1);
    const [line] = told;
    expect(line?.errorClass).toBe('TimeoutError');
    expect(line?.message).toContain('Timeout 30000ms exceeded navigating to');
    const said = JSON.stringify(told);
    for (const secret of [
      'meet.google.com',
      'abc-defg-hij',
      'authuser',
      'host@example.com',
      'example.com',
      '192.0.2.7',
      'Ask to join',
      'Join now',
      'Call log',
    ]) {
      expect(said).not.toContain(secret);
    }
  });
});

describe('PANT-3268 opening the Meet Chrome names what is missing', () => {
  let home: string | undefined;
  afterEach(() => {
    vi.unstubAllEnvs();
    if (home) rmSync(home, { recursive: true, force: true });
    home = undefined;
  });
  const scopeDir = () => {
    home = mkdtempSync(join(tmpdir(), 'cardea-chrome-'));
    const dir = join(home, 'receptionists', 'front-desk', 'adapters', 'channel.meet-browser');
    mkdirSync(dir, { recursive: true });
    return { home, dir };
  };
  const display = (adapter: string) =>
    ({ acquire: async () => ({ adapter, display: ':0', env: {} }) }) as unknown as DisplayHold;

  it('with no Chrome found, launch and attach mode both throw ChromeMissingError', async () => {
    vi.stubEnv('CARDEA_TEST', '');
    vi.stubEnv('PATH', '');
    const { dir } = scopeDir();
    await expect(openChrome(dir)).rejects.toBeInstanceOf(ChromeMissingError);
    await expect(openAttachedChrome(dir, display('xvfb'))).rejects.toBeInstanceOf(ChromeMissingError);
  });

  it('account sign-in on the desktop display throws NoDisplayError', async () => {
    vi.stubEnv('CARDEA_TEST', '');
    vi.stubEnv('PATH', '');
    const { home, dir } = scopeDir();
    const binary = join(home, 'chrome-stable', chromeFile);
    mkdirSync(dirname(binary), { recursive: true });
    writeFileSync(binary, '#!/bin/sh\nexit 1\n');
    chmodSync(binary, 0o755);
    await expect(openAttachedChrome(dir, display('desktop'))).rejects.toBeInstanceOf(NoDisplayError);
  });
});
