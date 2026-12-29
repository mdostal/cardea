// PANT-3622: Plivo's STIR/SHAKEN answer is read only from a callback whose signature holds. `Verified` makes
// the caller `carrier_attested`; `Not Verified`, `Not Applicable`, a missing field and a value Cardea does not
// know stay `claimed`, and the conversation is told which of the three checks it was. A forged request is
// refused and opens nothing. Fictional numbers only.
import { createHmac, randomUUID } from 'node:crypto';
import type { ContactRef } from '@cardea/conversation';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unknownNumberChecks } from '../../../src/adapters/channel/number-check.js';
import { plivoChannel, settingsSchema } from '../../../src/adapters/channel/phone-plivo/adapter.js';
import { createCarrierSpeechRuntime } from '../../../src/adapters/voice-runtime/carrier-speech/runtime.js';
import type { ConversationHost, LiveConversation, PublicSocket } from '../../../src/contracts/index.js';
import { OTHER_AUTH_TOKEN, TEST_PUBLIC_URL } from '../../support/fake-carrier.js';
import { wsHeaders } from '../../support/fake-plivo.js';
import { CARRIER_TOKEN } from '../../support/fake-providers.js';
import { fakeClock } from '../../support/scripted-conversation.js';

const OWN = '+14155550103';
const CALLER = '+14155550123';

afterEach(() => {
  vi.restoreAllMocks();
});

type Begun = Parameters<ConversationHost['begin']>[0];

function rig() {
  const { clock, timers } = fakeClock();
  const greeted: ContactRef[] = [];
  const begun: Begun[] = [];
  const warned: Record<string, unknown>[] = [];
  const refused: string[] = [];
  const host: ConversationHost = {
    async begin(init) {
      begun.push(init);
      return {
        sessionId: `s-${begun.length}`,
        outcome: () => undefined,
        async finish() {},
      } as unknown as LiveConversation;
    },
  };
  const channel = plivoChannel(
    'studio',
    settingsSchema.parse({ numberE164: OWN }),
    {
      clock,
      timers,
      runtime: createCarrierSpeechRuntime({ clock, timers }),
      publicBaseUrl: async () => TEST_PUBLIC_URL,
      contactSalt: async () => 'studio',
      forwardTargets: { resolve: async () => undefined },
      openingLine: async (_mode, contact) => {
        if (contact) greeted.push(contact);
        return 'Welcome to our studio.';
      },
      resolveLine: async () => undefined,
      log: {
        warn(fields: Record<string, unknown>, message: string) {
          warned.push(fields);
          if (message.startsWith('Plivo stream refused')) refused.push(message);
        },
        info() {},
        error() {},
      },
      host,
    } as Parameters<typeof plivoChannel>[2],
    { listen: vi.fn(), speak: vi.fn() },
    async () => CARRIER_TOKEN,
  );

  const voice = async (more: Record<string, string>, token = CARRIER_TOKEN) => {
    const id = randomUUID();
    const path = '/hooks/abc/voice';
    const params = new URLSearchParams({ CallUUID: id, From: CALLER.slice(1), To: OWN.slice(1), ...more });
    params.sort();
    const signature = createHmac('sha256', token)
      .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.nonce`)
      .digest('base64');
    const response = await channel.routeHandlers.http?.voice?.({
      routeId: 'abc',
      method: 'POST',
      path,
      pathSuffix: 'voice',
      query: '',
      headers: { 'x-plivo-signature-v3': signature, 'x-plivo-signature-v3-nonce': 'nonce' },
      rawBody: Buffer.from(params.toString()),
    });
    return { id, response };
  };

  /** Opens the answered call's stream, as Plivo does, so its conversation begins. */
  const stream = async (
    id: string,
    body: string,
    wire: { scheme?: string; headers?: (ticket: string) => unknown } = {},
  ) => {
    const ticket = body.match(/extraHeaders="([^"]+)"/)?.[1];
    const path = new URL(body.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
    let receive: (text: string) => void = () => {};
    let open = true;
    const socket: PublicSocket = {
      onMessage: (cb) => {
        receive = cb;
      },
      onClose() {},
      send() {},
      close: () => {
        open = false;
      },
      isOpen: () => open,
    };
    const before = begun.length;
    channel.routeHandlers.ws?.media?.(socket, {
      method: 'GET',
      routeId: 'abc',
      pathSuffix: 'media',
      path,
      query: '',
      headers: wsHeaders(path, wire.scheme),
    });
    await vi.waitFor(() => expect(receive).not.toBe(undefined));
    await new Promise((resolve) => setTimeout(resolve, 0));
    receive(
      JSON.stringify({
        event: 'start',
        start: { callId: id, streamId: randomUUID() },
        extra_headers: wire.headers?.(ticket ?? '') ?? ticket,
      }),
    );
    await vi.waitFor(() => expect(begun.length).toBe(before + 1));
    return begun.at(-1);
  };
  return { channel, voice, stream, greeted, begun, warned, refused };
}

const cases: Array<{
  name: string;
  form: Record<string, string>;
  assurance: ContactRef['assurance'];
  numberCheck: 'verified' | 'not_verified' | 'unchecked';
}> = [
  { name: 'Verified', form: { STIRVerification: 'Verified' }, assurance: 'carrier_attested', numberCheck: 'verified' },
  {
    name: 'Not Verified',
    form: { STIRVerification: 'Not Verified' },
    assurance: 'claimed',
    numberCheck: 'not_verified',
  },
  {
    name: 'Not Applicable',
    form: { STIRVerification: 'Not Applicable' },
    assurance: 'claimed',
    numberCheck: 'unchecked',
  },
  // The spelling Cardea read until PANT-4167 still counts.
  {
    name: 'older name',
    form: { StirVerification: 'Verified' },
    assurance: 'carrier_attested',
    numberCheck: 'verified',
  },
  { name: 'missing', form: {}, assurance: 'claimed', numberCheck: 'unchecked' },
  { name: 'unknown value', form: { STIRVerification: 'verified' }, assurance: 'claimed', numberCheck: 'unchecked' },
];

// PANT-3689: what Plivo sent on the first real calls, 27 December 2026, where Cardea had refused both.
describe('Plivo stream as real calls open it (PANT-3689)', () => {
  it.each([
    ['http:', (ticket: string) => `{X-PH-${ticket.replace('=', ': ')}}`],
    ['wss:', (ticket: string) => ticket],
    ['http:', (ticket: string) => ({ ticket: ticket.replace('ticket=', '') })],
  ])('takes the %s signature and the ticket in its wrapping', async (scheme, headers) => {
    const r = rig();
    try {
      const { id, response } = await r.voice({});
      expect(await r.stream(id, String(response?.body), { scheme, headers })).toBeDefined();
    } finally {
      await r.channel.dispose();
    }
  });

  it.each([
    ['another signed address', { scheme: 'ftp:' }],
    ['a ticket cut short', { headers: (ticket: string) => ticket.slice(0, -1) }],
    ['no ticket', { headers: () => '{}' }],
  ])('refuses %s', async (_name, wire) => {
    const r = rig();
    try {
      const { id, response } = await r.voice({});
      await expect(r.stream(id, String(response?.body), wire)).rejects.toThrow();
      expect(r.begun).toHaveLength(0);
      expect(r.refused).toHaveLength(1);
    } finally {
      await r.channel.dispose();
    }
  });
});

describe('Plivo number check (PANT-3622)', () => {
  it('attests only a verified number from a signed callback, and tells the conversation which check it was', async () => {
    const r = rig();
    const unknownBefore = unknownNumberChecks();
    try {
      for (const c of cases) {
        const { id, response } = await r.voice(c.form);
        expect(response?.status ?? 200, c.name).toBe(200);
        // Not verified alone never refuses a caller: every one is answered and streamed.
        expect(response?.body, c.name).toContain('<Stream');
        expect(r.greeted.at(-1)?.assurance, c.name).toBe(c.assurance);
        const init = await r.stream(id, String(response?.body));
        expect(init?.contact.assurance, c.name).toBe(c.assurance);
        expect(init?.numberCheck, c.name).toBe(c.numberCheck);
      }
      // The unknown value is counted and logged without itself.
      expect(unknownNumberChecks()).toBe(unknownBefore + 1);
      expect(JSON.stringify(r.warned)).not.toContain('"verified"');
      expect(r.warned.some((w) => w.carrier === 'plivo')).toBe(true);

      // A forged signature over a Verified answer is refused before anything is read.
      const greetedBefore = r.greeted.length;
      const forged = await r.voice({ STIRVerification: 'Verified' }, OTHER_AUTH_TOKEN);
      expect(forged.response?.status).toBe(403);
      expect(r.greeted).toHaveLength(greetedBefore);
      expect(r.begun).toHaveLength(cases.length);
    } finally {
      await r.channel.dispose();
    }
  });

  // PANT-3641: `cnam_lookup_result` from a signed callback becomes the untrusted listedName; it attests nothing.
  it('carries the listed name of a signed call, and refuses a forged one', async () => {
    const r = rig();
    try {
      const { id, response } = await r.voice({ cnam_lookup_result: 'EXAMPLE\nSTUDIO' });
      expect(response?.body).toContain('<Stream');
      const init = await r.stream(id, String(response?.body));
      expect(init?.listedName).toBe('EXAMPLE STUDIO');
      expect(init?.contact.assurance).toBe('claimed');

      const none = await r.voice({ cnam_lookup_result: '14155550123' });
      expect((await r.stream(none.id, String(none.response?.body)))?.listedName).toBeUndefined();

      const forged = await r.voice({ cnam_lookup_result: 'EXAMPLE STUDIO' }, OTHER_AUTH_TOKEN);
      expect(forged.response?.status).toBe(403);
      expect(r.begun).toHaveLength(2);
    } finally {
      await r.channel.dispose();
    }
  });
});
