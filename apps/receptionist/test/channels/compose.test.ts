// C4.19: the connected text channels start side by side with the phone channel in the running service
// (channels plan 4.2). One that cannot start is reported with its reason by `status` and `doctor`; the
// phone and the other channel still run. Stopping the service aborts each running channel's signal
// once. The install is the wizard's, on fake providers; the token typed at the "terminal" is invented.
import { Secret } from '@cardea/conversation';
import { afterEach, describe, expect, it } from 'vitest';
import { readOperatorToken } from '../../src/home/token.js';
import { bearer } from '../http/support.js';
import { type FakeInstall, fakeInstall, SLUG } from '../support/fake-providers.js';
import { CHAT, OTHER, TYPED_TOKEN } from './harness.js';
import { newProbe, textChannel } from './support.js';

const REFUSED = 'the test chat service refused the token';

let install: FakeInstall | undefined;
afterEach(async () => {
  await install?.close();
  install = undefined;
});

describe('C4.19 connected channels in the running service', () => {
  it('channels start side by side', async () => {
    const chat = newProbe();
    const other = newProbe();
    install = fakeInstall({
      adapters: [textChannel(CHAT, chat), textChannel(OTHER, other, { failsOnStart: REFUSED })],
    });
    const h = install;
    expect((await h.run(['init', '--answers', h.answersFile()])).err).toBe('');
    const person = {
      confirm: true,
      isTerminal: true,
      ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? 'yes',
      askSecret: async () => Secret.of(TYPED_TOKEN),
    };
    for (const id of [CHAT, OTHER]) {
      const connected = await h.run(['channels', 'connect', SLUG, id], person);
      expect(connected.err, id).toBe('');
      expect(connected.exitCode, id).toBe(0);
    }

    expect((await h.run(['settings', 'set', SLUG, 'booking.event_type', '101'], person)).exitCode).toBe(0);
    expect((await h.run(['start'])).err).toBe('');
    const service = h.started[0];
    if (service === undefined) throw new Error('the service did not start');
    // The phone channel answers, and the healthy text channel runs beside it with the stored token.
    expect(service.answering).toEqual([SLUG]);
    expect(chat.runs).toHaveLength(1);
    expect(chat.tokens).toEqual([TYPED_TOKEN]);
    expect(other.runs).toEqual([]);
    expect(service.channels()).toEqual([
      {
        slug: SLUG,
        channels: [
          expect.objectContaining({ id: CHAT, state: 'running', audience: 'operator_only' }),
          expect.objectContaining({ id: OTHER, state: 'failed', reason: expect.stringContaining(REFUSED) }),
        ],
      },
    ]);

    // `status` and `doctor`, asked of the running service, name the one that failed and why.
    const headers = bearer(readOperatorToken(h.home).reveal());
    const op = (name: string) =>
      service.listeners.operator.inject({ method: 'POST', url: `/api/v1/operations/${name}`, headers, payload: {} });
    const status = await op('status.get');
    expect(status.statusCode).toBe(200);
    const row = (
      status.json() as {
        data: {
          receptionists: {
            slug: string;
            state: string;
            channels?: { adapter: string; state: string; reason?: string }[];
          }[];
        };
      }
    ).data.receptionists.find((r) => r.slug === SLUG);
    expect(row?.state).toBe('ready');
    expect(row?.channels).toEqual([
      { adapter: CHAT, state: 'running', notify: true },
      { adapter: OTHER, state: 'failed', reason: expect.stringContaining(REFUSED) },
    ]);
    const doctor = await op('doctor.run');
    expect(doctor.statusCode).toBe(200);
    const findings = JSON.stringify(doctor.json());
    expect(findings).toContain(`${SLUG} ${OTHER}: did not start: `);
    expect(findings).toContain(REFUSED);
    expect(findings).not.toContain('held bookings will wait unseen');
    expect(findings).toContain(`${SLUG} ${CHAT}: running.`);

    // Stopping the service aborts the running channel's signal exactly once.
    await service.close();
    expect(chat.runs[0]?.signal.aborted).toBe(true);
    expect(chat.aborts).toBe(1);
    await service.close();
    expect(chat.aborts).toBe(1);
    expect(other.runs).toEqual([]);
  });
});
