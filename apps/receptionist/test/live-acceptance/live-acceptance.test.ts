// The pieces of `scripts/live-acceptance` (PANT-2788) that decide what a live run may do and what it
// records: the refusal when the wizard does not hold a provider, the wizard keys it takes, the ledger
// it writes and the carrier fixtures it keeps. The run itself is scripts/live-acceptance (run.ts).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeSecretKey, secretKey } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { type CallbackKind, callbackParams } from './fake-plivo-net.js';
import { keysIn } from './keys.js';
import { LIVE_ACCEPTANCE_CHECKS, recordCheck } from './ledger.js';
import { modelAnswers, refusal, settingsOf, type WizardFound, wizardNumber } from './ready.js';
import { type CarrierFixture, kindOf, sanitise } from './sanitise.js';

const repoRoot = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
const LEDGER = join(repoRoot, 'docs/live-checks.yaml');

const ready: WizardFound = {
  home: '/data/cardea',
  homeExists: true,
  plivoReceptionists: ['desk'],
  receptionist: {
    slug: 'desk',
    adapters: [
      {
        capability: 'llm',
        adapter: 'llm.openai-compatible',
        settings: 'model=llama3.2, baseUrl=http://127.0.0.1:11434/v1',
      },
      {
        capability: 'numbers',
        adapter: 'numbers.plivo',
        settings: 'country=US, numberId=13035550100, e164=+13035550100',
      },
    ],
  },
  keys: { plivoAuthId: true, plivoAuthToken: true, deepgram: true },
  publicAddress: true,
  missingTools: [],
};

describe('a live run refuses, before spending, when the wizard does not hold a provider', () => {
  it('runs with a Plivo account, a Deepgram key, a model and a number from the wizard', () => {
    expect(refusal(ready)).toEqual([]);
    expect(modelAnswers(ready.receptionist as NonNullable<WizardFound['receptionist']>)).toEqual({
      'adapters.llm': 'llm.openai-compatible',
      'llm.openai-compatible.model': 'llama3.2',
      'llm.openai-compatible.baseUrl': 'http://127.0.0.1:11434/v1',
    });
  });

  it('names each missing item with the wizard command that gives it', () => {
    const lines = refusal({
      ...ready,
      receptionist: { slug: 'desk', adapters: [{ capability: 'numbers', adapter: 'numbers.plivo', settings: '-' }] },
      keys: { plivoAuthId: true, plivoAuthToken: false, deepgram: false },
      publicAddress: false,
      missingTools: ['podman'],
    });
    expect(lines).toEqual([
      'live-acceptance: refused; nothing was called, bought or spent.',
      "The wizard's receptionist desk in /data/cardea does not hold:",
      "  - the Plivo account's auth token: cardea settings wizard desk numbers",
      '  - the Deepgram speech key: cardea settings wizard desk channel',
      '  - a conversation model: cardea settings wizard desk llm',
      '  - a phone number on the Plivo account: cardea settings wizard desk phone',
      '  - a public address for the run: CARDEA_LIVE_PUBLIC_URL, an https address that reaches CARDEA_LIVE_PROXY_PORT on this machine',
      '  - podman on PATH: the move to your own server runs against a local container over SSH',
    ]);
  });

  it('refuses a missing home, and a home with no or several Plivo receptionists', () => {
    expect(refusal({ ...ready, homeExists: false }).join('\n')).toContain('There is no Cardea home at /data/cardea');
    const none = refusal({ ...ready, plivoReceptionists: [], receptionist: undefined } as WizardFound);
    expect(none.join('\n')).toContain('No receptionist in /data/cardea answers calls with Plivo');
    const several = refusal({
      ...ready,
      plivoReceptionists: ['desk', 'sales'],
      receptionist: undefined,
    } as WizardFound);
    expect(several.join('\n')).toContain('(desk, sales); name one with --slug <slug>');
  });

  it('reads adapter settings lines, keeping "=" and commas inside a value', () => {
    expect(settingsOf('model=a, baseUrl=http://h/v1?x=1, note=one, two')).toEqual({
      model: 'a',
      baseUrl: 'http://h/v1?x=1',
      note: 'one, two',
    });
    expect(settingsOf('-')).toEqual({});
    expect(wizardNumber(ready.receptionist as NonNullable<WizardFound['receptionist']>)).toBe('+13035550100');
  });
});

describe('the wizard keys a live run takes', () => {
  const line = (scope: string, adapter: string, name: string) =>
    `${encodeSecretKey(secretKey(scope, adapter, name))}=x`;

  it('takes the carrier, speech and chosen model keys, the receptionist’s own over the install’s', () => {
    const text = [
      line('_install', 'numbers.plivo', 'AUTH_ID'),
      line('desk', 'numbers.plivo', 'AUTH_ID'),
      line('desk', 'numbers.plivo', 'AUTH_TOKEN'),
      line('desk', 'channel.phone-plivo', 'DEEPGRAM_API_KEY'),
      line('desk', 'llm.openai', 'API_KEY'),
      line('desk', 'llm.anthropic', 'API_KEY'),
      line('sales', 'numbers.plivo', 'AUTH_TOKEN'),
      line('desk', 'calendar.cal-com', 'API_KEY'),
      'CARDEA_OPERATOR_TOKEN=x',
    ].join('\n');
    const keys = keysIn(text, { slug: 'desk', llm: 'llm.openai' }).map((k) => `${k.scope}/${k.adapterId}/${k.name}`);
    expect(keys).toEqual([
      'desk/numbers.plivo/AUTH_ID',
      'desk/numbers.plivo/AUTH_TOKEN',
      'desk/channel.phone-plivo/DEEPGRAM_API_KEY',
      'desk/llm.openai/API_KEY',
    ]);
  });
});

describe('the ledger a live run writes', () => {
  const text = readFileSync(LEDGER, 'utf8');

  it('names only checks the ledger has, and none of them has been run by this change', () => {
    const checks = (parse(text) as { checks: { id: string; status: string }[] }).checks;
    for (const id of LIVE_ACCEPTANCE_CHECKS) expect(checks.find((c) => c.id === id)?.status, id).toBe('not_run');
  });

  it('sets status, date and evidence inside the one check, leaving the rest of the file as it is', () => {
    const out = recordCheck(text, 's11-16-one-phone', { status: 'failed', date: '2026-12-19', evidence: 'run x' });
    const checks = (parse(out) as { checks: { id: string; status: string; date: string; evidence: string }[] }).checks;
    expect(checks.find((c) => c.id === 's11-16-one-phone')).toMatchObject({
      status: 'failed',
      date: '2026-12-19',
      evidence: 'run x',
    });
    const before = (parse(text) as { checks: { id: string }[] }).checks;
    expect(checks.filter((c) => c.id !== 's11-16-one-phone')).toEqual(
      before.filter((c) => c.id !== 's11-16-one-phone'),
    );
    expect(out.split('\n').length).toBe(text.split('\n').length);
    expect(out.startsWith(text.slice(0, text.indexOf('checks:')))).toBe(true);
    expect(() => recordCheck(text, 'no-such-check', { status: 'passed', date: '2026-12-19', evidence: '' })).toThrow();
    expect(() => recordCheck(text, 's11-16-one-phone', { status: 'passed', date: '19 Dec', evidence: '' })).toThrow();
  });
});

describe('the carrier fixtures a live run keeps', () => {
  it('keep the field names and drop numbers, ids and what was said', () => {
    const fixture = sanitise(
      [
        {
          to: 'install',
          method: 'POST',
          path: '/hooks/r1a2b3/voice',
          params: {
            From: '14155550171',
            To: '14155550199',
            CallUUID: '1b4e28ba-2fa1-11d2-883f-0016d3cca427',
            Speech: 'my name is somebody',
            Direction: 'inbound',
          },
          headers: ['x-plivo-signature-v3', 'x-plivo-signature-v3-nonce'],
          socket: false,
        },
        { to: 'phones', method: 'POST', path: '/la/caller/hangup', params: {}, headers: [], socket: false },
      ],
      { '14155550171': '14155550104' },
      '2026-12-19',
    );
    expect(fixture.callbacks[0]).toEqual({
      kind: 'answer',
      to: 'install',
      path: '/hooks/<route>/voice',
      params: {
        From: '14155550104',
        To: '13125550100',
        CallUUID: '00000000-0000-0000-0000-000000000000',
        Speech: '<dropped>',
        Direction: 'inbound',
      },
      headers: ['x-plivo-signature-v3', 'x-plivo-signature-v3-nonce'],
    });
    expect(fixture.callbacks[1]?.kind).toBe('hangup');
    expect(kindOf({ to: 'install', path: '/hooks/r1a2b3/ring', socket: false })).toBe('ring');
  });
});

describe('the fake Plivo network against what a live run recorded', () => {
  const dir = join(repoRoot, 'apps/receptionist/test/fixtures/plivo-live');
  const fixtures = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
  const leg = { id: 'a', requestUuid: 'b', aLeg: 'a', from: '1', to: '2', direction: 'inbound' as const };
  const FAKE_KINDS: CallbackKind[] = ['answer', 'redirect', 'getinput', 'conference', 'hangup'];

  it('has no live recordings until the ledger says the callbacks were checked live', () => {
    const checks = (parse(readFileSync(LEDGER, 'utf8')) as { checks: { id: string; status: string }[] }).checks;
    const status = checks.find((c) => c.id === 'plivo-callbacks')?.status;
    if (fixtures.length === 0) expect(status).not.toBe('passed');
    else expect(status).not.toBe('not_run');
  });

  it.each(fixtures.length > 0 ? fixtures : ['(none yet)'])('sends only fields the carrier sent: %s', (name) => {
    if (fixtures.length === 0) return;
    const fixture = JSON.parse(readFileSync(join(dir, name), 'utf8')) as CarrierFixture;
    for (const kind of FAKE_KINDS) {
      const recorded = fixture.callbacks.filter((c) => c.kind === kind && c.to === 'install');
      if (recorded.length === 0) continue;
      const live = new Set(recorded.flatMap((c) => Object.keys(c.params)));
      const fake = Object.keys(callbackParams(kind, leg));
      expect(
        fake.filter((field) => !live.has(field)),
        `${name}: ${kind}`,
      ).toEqual([]);
    }
  });
});
