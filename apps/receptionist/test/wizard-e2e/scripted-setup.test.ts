// S1.120: one scripted run of the setup wizard, against fake providers, builds a whole receptionist:
// its model, its screening rules and forward target, its recording choice, the phone channel with the
// carrier's speech, browser voice held beside it, and a number bought on the fake carrier. `cardea start` then binds that number to
// the fake tunnel's address, and `cardea doctor` reports no failure.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { PHONE_TWILIO_ID } from '../../src/adapters/channel/phone-twilio/adapter.js';
import { createRouteBindings } from '../../src/public/binding.js';
import { ReceptionistStores } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { freePorts } from '../support/fake-livekit.js';
import {
  CARRIER_SID,
  CARRIER_TOKEN,
  type FakeInstall,
  FIT_CRITERIA,
  FORWARD_LABEL,
  FORWARD_NUMBER,
  fakeInstall,
  MODEL_KEY,
  SLUG,
  SPEECH_KEY,
} from '../support/fake-providers.js';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

interface SettingsRow {
  capability: string;
  adapter: string | null;
  settings: string;
}

describe('the setup wizard end to end (S1.120)', () => {
  it('one scripted setup builds everything', async () => {
    install = fakeInstall({ env: { CARDEA_PORT: String(await freePorts(1)) } });
    const h = install;
    const init = await h.run(['init', '--answers', h.answersFile(), '--json']);
    expect(init.err).toBe('');
    expect(init.exitCode).toBe(0);
    const result = JSON.parse(init.out) as { receptionist: string; problems: string[]; phone: string };
    expect(result).toMatchObject({ receptionist: SLUG, problems: [], phone: 'ready' });
    // What setup prints holds no credential and no number.
    expect(init.out).not.toContain(MODEL_KEY);
    expect(init.out).not.toContain(SPEECH_KEY);
    expect(init.out).not.toContain(CARRIER_TOKEN);
    expect(init.out).not.toContain(FORWARD_NUMBER);

    // One number was bought, once, after an account check and a search.
    expect(h.twilio.calls('incoming.create')).toHaveLength(1);
    const bought = String(h.twilio.calls('incoming.create')[0]?.data.PhoneNumber);
    expect(bought).toMatch(/^\+141555501\d\d$/);
    expect(init.out).not.toContain(bought);

    // The model, the runtimes and the number are in the stored settings; no secret is.
    const shown = JSON.parse((await h.run(['settings', 'show', SLUG, '--json'])).out) as { adapters: SettingsRow[] };
    const adapter = (capability: string) => shown.adapters.find((row) => row.capability === capability);
    expect(adapter('llm')?.adapter).toBe('llm.openai');
    expect(adapter('llm')?.settings).toContain('gpt-5.4-mini');
    expect(adapter('channel')?.adapter).toBe(PHONE_TWILIO_ID);
    expect(adapter('channel')?.settings).toContain(bought);
    expect(adapter('voice_runtime')?.adapter).toBe('voice_runtime.carrier_speech');
    expect(adapter('numbers')?.adapter).toBe('numbers.twilio');
    expect(adapter('numbers')?.settings).toContain(bought);
    expect(JSON.stringify(shown)).not.toContain(MODEL_KEY);
    expect(JSON.stringify(shown)).not.toContain(SPEECH_KEY);
    expect(JSON.stringify(shown)).not.toContain(CARRIER_TOKEN);

    // The screening rules and the forward target are in the receptionist's own stored settings, and
    // setup made the webhook route the number will be bound to.
    const system = await openSystemStore(h.home);
    const stores = new ReceptionistStores(h.home, system);
    let routeId: string | undefined;
    try {
      const row = await system.getReceptionist(SLUG as Slug);
      expect(row?.state).toBe('ready');
      const bound = await createRouteBindings(system).bindRoute({ receptionistId: row?.id ?? '' }, PHONE_TWILIO_ID);
      routeId = bound.routeId;
      const stored = await (await stores.get(SLUG as Slug)).get<{ document: string }>(
        'select document from settings where singleton = 1',
      );
      const document = JSON.parse(stored?.document ?? '{}') as {
        response_rules: { screening: unknown; local_voice: unknown };
        adapters: Record<string, { id: string } | null>;
      };
      expect(document.response_rules.screening).toMatchObject({
        fitCriteria: [FIT_CRITERIA],
        forwardTargets: [{ id: 'operator', label: FORWARD_LABEL, e164: FORWARD_NUMBER }],
      });
      // Browser voice and phone together: the phone keeps the carrier's speech as the active runtime,
      // and the local voice settings are held beside it (the documented fallback).
      expect(document.adapters.voice_runtime?.id).toBe('voice_runtime.carrier_speech');
      expect(document.response_rules.local_voice).toEqual({
        version: 1,
        enabled: true,
        adapter: 'voice_runtime.livekit',
        settings: {
          stt: { provider: 'openai', model: 'gpt-4o-mini-transcribe' },
          tts: { provider: 'openai', model: 'gpt-4o-mini-tts', voice: 'alloy' },
          endpointingDelayMs: 500,
          serverBinary: null,
        },
      });
    } finally {
      await stores.closeAll();
      await system.close();
    }
    expect(routeId).toMatch(/^[a-z0-9]{20,}$/);

    // Setup does not let the receptionist respond on its own, and does not turn on anything else.
    const rules = (await h.run(['settings', 'show', SLUG])).out;
    expect(rules).toMatch(/response_rules\.may_respond\s+false/);

    // `cardea start` starts the fake tunnel and binds the number to its address.
    const start = await h.run(['start']);
    expect(start.err).toBe('');
    expect(h.tunnel.starts).toHaveLength(1);
    const updates = h.twilio.calls('incoming.update');
    expect(updates.at(-1)?.data.VoiceUrl).toBe(`${TEST_PUBLIC_URL}/hooks/${routeId}/voice`);
    expect(start.out.trimEnd().split('\n').at(-1)).toBe(`Answering phone calls for: ${SLUG}`);

    // The doctor finds nothing failing, and says the phone number is set up.
    const doctor = await h.run(['doctor', '--json']);
    expect(doctor.exitCode).toBe(0);
    const findings = JSON.parse(doctor.out) as { level: string; message: string }[];
    expect(findings.filter((finding) => finding.level === 'fail')).toEqual([]);
    expect(findings.some((finding) => /phone: the number is set up/.test(finding.message))).toBe(true);
    expect(h.outbound).toEqual([]);
  });

  it('the answers example in the repository is a usable setup', async () => {
    install = fakeInstall();
    const h = install;
    // The example as shipped, with its placeholder key files pointed at files that exist.
    const example = readFileSync(fileURLToPath(new URL('../../../../answers.example.yaml', import.meta.url)), 'utf8');
    expect(example).toMatch(/_FILE: \/run\/secrets\/example-/);
    const keyFile = (name: string): string => {
      const path = join(h.scratch, name);
      // The carrier's client checks the shape of an account id, so that one file holds the sentinel id.
      writeFileSync(path, `${name === 'example-carrier-account-sid' ? CARRIER_SID : 'example-placeholder-value'}\n`, {
        mode: 0o600,
      });
      return path;
    };
    const file = join(h.scratch, 'example.yaml');
    writeFileSync(
      file,
      example.replace(/\/run\/secrets\/(example-[a-z-]+)/g, (_match, name: string) => keyFile(name)),
      { mode: 0o600 },
    );

    const init = await h.run(['init', '--answers', file, '--json']);
    expect(init.err).toBe('');
    expect(JSON.parse(init.out), init.out).toMatchObject({ receptionist: 'example-studio', problems: [] });

    // Only placeholders: example.com, fictional 555-01xx numbers, no address of a real service.
    const numbers = example.match(/\+\d{8,15}/g) ?? [];
    expect(numbers.length).toBeGreaterThan(0);
    for (const number of numbers) expect(number).toMatch(/^\+1\d{3}55501\d\d$/);
    for (const host of example.match(/https?:\/\/[^/\s"]+/g) ?? []) {
      expect(host).toMatch(/^https?:\/\/(127\.0\.0\.1(:\d+)?|[a-z.]*example\.com)$/);
    }
    expect(h.outbound).toEqual([]);
  });
});
