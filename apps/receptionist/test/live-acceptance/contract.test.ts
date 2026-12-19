// The fakes of `scripts/live-acceptance` held against what the real carrier sent (PANT-2788). A live run
// writes sanitised recordings to test/fixtures/plivo-live/; every field the fake Plivo sends on a callback
// must appear on the same kind of callback there. Until a live run has been recorded, the ledger must not
// claim the Plivo callbacks were checked. The helpers the run leans on are tested here too.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodeSecretKey, INSTALL_SCOPE, secretKey } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { type CallbackKind, callbackParams } from './fake-plivo-net.js';
import { keysIn } from './keys.js';
import { LIVE_ACCEPTANCE_CHECKS, recordCheck } from './ledger.js';
import type { Recorded } from './proxy.js';
import { type CarrierFixture, kindOf, sanitise } from './sanitise.js';
import { encodeSpeech, SpeechDecoder } from './text-audio.js';

const repoRoot = join(import.meta.dirname, '../../../..');
const liveDir = join(import.meta.dirname, '../fixtures/plivo-live');
const ledger = readFileSync(join(repoRoot, 'docs/live-checks.yaml'), 'utf8');

const liveFixtures: CarrierFixture[] = existsSync(liveDir)
  ? readdirSync(liveDir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(readFileSync(join(liveDir, name), 'utf8')) as CarrierFixture)
  : [];

const statusOf = (id: string) => {
  const block = ledger.split(/\n\s*- id: /).find((part) => part.startsWith(`${id}\n`)) ?? '';
  return /\n\s+status: (\S+)/.exec(block)?.[1];
};

const leg = {
  id: 'a',
  requestUuid: 'b',
  aLeg: 'a',
  from: '14155550104',
  to: '14155550103',
  direction: 'inbound',
} as const;

describe('the fake Plivo against the recorded carrier', () => {
  it.runIf(liveFixtures.length === 0)('claims no Plivo callback check while nothing is recorded', () => {
    expect(statusOf('plivo-callbacks')).not.toBe('passed');
    expect(statusOf('live-acceptance')).not.toBe('passed');
  });

  const kinds: CallbackKind[] = ['answer', 'redirect', 'confirm', 'dial-action', 'hangup'];
  for (const kind of kinds) {
    const live = liveFixtures.flatMap((f) => f.callbacks.filter((c) => c.to === 'install' && c.kind === kind));
    it.runIf(live.length > 0)(`sends only fields the carrier sends on ${kind}`, () => {
      const seen = new Set(live.flatMap((c) => Object.keys(c.params)));
      const missing = Object.keys(callbackParams(kind, leg)).filter((name) => !seen.has(name));
      expect(missing).toEqual([]);
    });
  }

  it.runIf(liveFixtures.length > 0)('keeps no real number, id or speech in a recording', () => {
    for (const fixture of liveFixtures) {
      for (const callback of fixture.callbacks) {
        for (const [name, value] of Object.entries(callback.params)) {
          for (const run of value.match(/\d{7,}/g) ?? []) expect(run, name).toMatch(/^1\d{3}555\d{4}$/);
        }
        expect(callback.params.Speech ?? '<dropped>').toBe('<dropped>');
      }
    }
  });
});

describe('sanitise', () => {
  const recorded: Recorded[] = [
    {
      to: 'install',
      method: 'POST',
      path: '/hooks/abc123/voice',
      params: {
        From: '+14085550000',
        CallUUID: '1f0e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b',
        AuthID: 'MAREALAUTH',
        Note: 'some words, spoken',
        Other: '4085551234567',
      },
      headers: ['x-plivo-signature-v3'],
      socket: false,
    },
    { to: 'phones', method: 'POST', path: '/la/caller/heard', params: { Speech: 'hello' }, headers: [], socket: false },
  ];
  const fixture = sanitise(recorded, { '14085550000': '14155550104' }, '2026-12-19');

  it('replaces numbers, ids and routes and drops speech', () => {
    const [voice, heard] = fixture.callbacks;
    expect(voice?.kind).toBe('answer');
    expect(voice?.path).toBe('/hooks/<route>/voice');
    expect(voice?.params).toEqual({
      From: '+14155550104',
      CallUUID: '00000000-0000-0000-0000-000000000000',
      AuthID: '<dropped>',
      Note: '<text>',
      Other: '15555550100',
    });
    expect(voice?.headers).toEqual(['x-plivo-signature-v3']);
    expect(heard).toMatchObject({ kind: 'getinput', params: { Speech: '<dropped>' } });
  });

  it('names each callback by its path', () => {
    const kind = (to: Recorded['to'], path: string, socket = false) => kindOf({ to, path, socket });
    expect(kind('install', '/hooks/r/action')).toBe('redirect');
    expect(kind('install', '/hooks/r/confirm')).toBe('confirm');
    expect(kind('install', '/hooks/r/result')).toBe('dial-action');
    expect(kind('install', '/hooks/r/hangup')).toBe('hangup');
    expect(kind('install', '/ws/r/media', true)).toBe('stream');
    expect(kind('phones', '/la/caller/quiet')).toBe('phones-quiet');
    expect(kind('phones', '/la/caller/hangup')).toBe('hangup');
    expect(kind('phones', '/la/operator/answer')).toBe('answer');
  });
});

describe('recordCheck', () => {
  const text = [
    'checks:',
    '  - id: one',
    '    status: not_run',
    '    date: null',
    '    evidence: null',
    '  - id: two',
    '    status: not_run',
    '    date: null',
    '    evidence: null',
    '',
  ].join('\n');

  it('sets one check and leaves the rest as they are', () => {
    const out = recordCheck(text, 'two', { status: 'passed', date: '2026-12-19', evidence: 'a run' });
    expect(out.split('\n').slice(1, 5)).toEqual(text.split('\n').slice(1, 5));
    expect(out.split('\n').slice(6, 9)).toEqual([
      '    status: passed',
      '    date: "2026-12-19"',
      '    evidence: "a run"',
    ]);
  });

  it('refuses an unknown check or a bad date', () => {
    expect(() => recordCheck(text, 'three', { status: 'passed', date: '2026-12-19', evidence: '' })).toThrow();
    expect(() => recordCheck(text, 'one', { status: 'passed', date: 'today', evidence: '' })).toThrow();
  });

  it('knows every check the run records', () => {
    for (const id of LIVE_ACCEPTANCE_CHECKS) expect(statusOf(id), id).toBeDefined();
  });
});

describe('keysIn', () => {
  it('takes only the carrier, speech and model keys', () => {
    const line = (adapterId: string, name: string) => `${encodeSecretKey(secretKey(INSTALL_SCOPE, adapterId, name))}=x`;
    const text = [
      line('numbers.plivo', 'AUTH_ID'),
      line('numbers.plivo', 'AUTH_TOKEN'),
      line('channel.phone-plivo', 'DEEPGRAM_API_KEY'),
      line('calendar.cal-com', 'API_KEY'),
      line('numbers.plivo', 'AUTH_ID'),
      '# a comment',
    ].join('\n');
    const names = keysIn(text).map((key) => `${key.adapterId}/${key.name}`);
    expect(names).toEqual([
      'numbers.plivo/AUTH_ID',
      'numbers.plivo/AUTH_TOKEN',
      'channel.phone-plivo/DEEPGRAM_API_KEY',
    ]);
  });
});

describe('SpeechDecoder', () => {
  it('joins a line split across chunks and ignores bytes outside a line', () => {
    const bytes = Buffer.concat([Buffer.from([0x7f]), encodeSpeech('hello there'), encodeSpeech('again')]);
    const decoder = new SpeechDecoder();
    expect(decoder.push(bytes.subarray(0, 5))).toEqual([]);
    expect(decoder.push(bytes.subarray(5))).toEqual(['hello there', 'again']);
  });
});
