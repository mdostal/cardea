import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { createProgram } from '../../src/cli/program.js';
import { cliServices } from '../../src/cli/services.js';
import type { HomePath } from '../../src/home/resolve.js';
import { readOperatorToken } from '../../src/home/token.js';
import { operations } from '../../src/operations/index.js';
import { TEST_HOME_MARKER } from '../../src/testing/pack.js';
import { personFor, TELEGRAM } from '../acceptance/channels-rig.js';
import { pairingCode } from '../support/browser-session.js';
import { fakeCalcomBooking } from '../support/fake-calcom-booking.js';
import { fakeCalendlyBooking } from '../support/fake-calendly-booking.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { freePort } from '../support/free-port.js';
import { fakeCarrierServer, fetchFakeServer, stubModelServer } from '../support/pack-servers.js';
import { answersFile, cleanups, runCli, SLUG, scratchDir, spawnStart, track } from './binary-rig.js';

it.runIf(process.env.CARDEA_DAILY_USE === '1').each(['calcom', 'calendly'])(
  '%s setup → call → held across all surfaces → approve once',
  async (provider) => {
    const cal = provider === 'calcom';
    const slot = new Date(Date.now() + 2 * 86400000).toISOString();
    const server = track(cal ? await fakeCalcomBooking([slot]) : await fakeCalendlyBooking([slot]));
    const event = cal ? '101' : 'https://api.calendly.com/event_types/et_intro_30m';
    if ('token' in server) server.state.eventTypes[0]!.uri = event;
    const carrier = track(await fakeCarrierServer());
    const model = track(await stubModelServer());
    const messages: string[] = [];
    const telegram = track(
      await fetchFakeServer(async (input, init) => {
        const method = new URL(input).pathname.split('/').at(-1);
        if (method === 'getUpdates') await new Promise((done) => setTimeout(done, 250));
        if (method === 'sendMessage') messages.push(JSON.parse(String(init?.body)).text);
        return Response.json({
          ok: true,
          result:
            method === 'getMe'
              ? { id: 8000001, is_bot: true, first_name: 'Desk', username: 'desk_bot' }
              : method === 'getUpdates'
                ? []
                : method === 'sendMessage'
                  ? { message_id: 1 }
                  : true,
        });
      }, 'https://api.telegram.org'),
    );
    const root = scratchDir('daily-use-');
    const home = join(root, 'home') as HomePath;
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, TEST_HOME_MARKER), '');
    const pack = join(root, 'pack.json');
    const host = cal ? 'api.cal.com' : 'api.calendly.com';
    let outage = false;
    // Cal.com advertises an HTTPS URL for adapter validation, but its loopback socket uses HTTP.
    const api = track(
      await fetchFakeServer(async (input, init) => {
        const url = new URL(input);
        if (outage && ['/v2/slots', '/event_type_available_times'].includes(url.pathname))
          return Response.json({}, { status: 503 });
        return fetch(new URL(url.pathname + url.search, server.url.replace('https:', 'http:')), init);
      }, server.url),
    );
    writeFileSync(
      pack,
      JSON.stringify({
        v: 1,
        carrier: carrier.url,
        publicUrl: TEST_PUBLIC_URL,
        hosts: { [host]: api.url, 'api.telegram.org': telegram.url },
      }),
    );
    const env = {
      CARDEA_HOME: home,
      CARDEA_TEST_PACK: pack,
      CARDEA_MCP_HTTP: '1',
      CARDEA_UI_SIGN_IN: 'code',
      CARDEA_PORT: String(await freePort()),
      CARDEA_PUBLIC_PORT: String(await freePort()),
    };
    const key = join(root, 'booking.key');
    writeFileSync(key, 'apiKey' in server ? server.apiKey : server.token, { mode: 0o600 });
    const file = answersFile(root, model.url, undefined, {
      'adapters.booking': `booking.${provider}`,
      'booking.time_zone': 'Europe/Paris',
      'booking.event_type': event,
      [cal ? 'booking.calcom.API_KEY_FILE' : 'booking.calendly.PERSONAL_ACCESS_TOKEN_FILE']: key,
    });
    const setup = () => runCli(['setup', '--answers', file], env);
    if ('token' in server) {
      const entry = server.state.eventTypes[0]!;
      entry.requires_payment = true;
      const refused = await setup();
      expect(refused.err + refused.out).toContain('requires a payment');
      expect(refused.code).not.toBe(0);
      entry.requires_payment = false;
    } else {
      const entry = server.state.eventTypes[0]!;
      Object.assign(entry, { price: 500 });
      const refused = await setup();
      expect(refused.code).not.toBe(0);
      expect(refused.err + refused.out).toContain('No usable booking events');
      Object.assign(entry, { price: 0 });
    }
    const init = await setup();
    expect(init.code, init.err + init.out).toBe(0);
    expect(server.state.requests.some((r) => r.path === (cal ? '/v2/event-types' : '/event_types'))).toBe(true);
    // Only the masked terminal input for the operator channel is supplied in-process.
    const person = personFor(TELEGRAM);
    let error = '';
    await createProgram({
      ...person,
      confirm: async () => true,
      env,
      registry: operations,
      services: cliServices(env),
      stdout: () => {},
      stderr: (t) => {
        error += t;
      },
      setExitCode: (n) => expect(n, error).toBe(0),
    }).parseAsync(['channels', 'connect', SLUG, TELEGRAM], { from: 'user' });
    expect(error).toBe('');
    const started = spawnStart(env);
    await waitFor(() => carrier.twilio.calls('incoming.update').length > 0 || started.child.exitCode !== null, 90000);
    expect(started.child.exitCode, started.output()).toBeNull();
    const routeId =
      String(carrier.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl).split('/hooks/')[1]?.split('/')[0] ?? '';
    const transport = loopbackTransport(`http://127.0.0.1:${env.CARDEA_PUBLIC_PORT}`);
    cleanups.push(() => transport.close());
    const call = await new FakeCarrier({ transport, routeId }).call();
    const relay = await call.connect();
    const facts = { name: 'Alex Example', company: 'Example Retail', reason: 'Design project next month' };
    const pick = { type: 'select', optionId: 'slot-1' };
    model.script([
      { say: 'Would the first time work?', action: null, facts },
      ...['First time', 'Your address', 'Thank you'].map((say, i) => ({
        say,
        action: pick,
        facts: i ? { ...facts, email: 'alex@example.com' } : facts,
      })),
    ]);
    await waitFor(
      () => server.state.requests.some((r) => r.path.includes('slots') || r.path.includes('available_times')),
      20000,
    );
    for (const line of [
      'Alex Example from Example Retail, can I book a time for our current design project, next month?',
      'The first one please.',
      'alex at example dot com',
      'Yes, that is right.',
    ]) {
      const count = relay.texts().length;
      relay.say(line);
      await waitFor(() => relay.texts().length > count, 20000);
    }
    expect(JSON.stringify(model.asked)).toContain('slot-1');
    expect(
      relay
        .texts()
        .map((m) => m.token)
        .join(' '),
      started.output(),
    ).toContain('I have requested');
    const list = await runCli(['booking', 'list', SLUG, '--json'], env);
    expect(list.code, list.err).toBe(0);
    const rows = JSON.parse(list.out).bookings;
    expect(rows).toEqual([
      expect.objectContaining({
        state: 'requested',
        slot_start: slot,
        attendee_time_zone: 'Europe/Paris',
        event_type_id: event,
      }),
    ]);
    const id = rows[0].id;
    const base = `http://127.0.0.1:${env.CARDEA_PORT}`;
    const token = readOperatorToken(home).reveal();
    const headers = { authorization: `Bearer ${token}` };
    const response = await fetch(`${base}/api/v1/operations/booking.list`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ slug: SLUG }),
    });
    expect(await response.json()).toMatchObject({ data: { bookings: [{ id, state: 'requested' }] } });
    const client = new Client({ name: 'daily-use', version: '1' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers } }));
      const result = await client.callTool({ name: 'booking.list', arguments: { slug: SLUG } });
      expect(JSON.stringify(result)).toContain(id);
      expect(JSON.stringify(result)).toContain('requested');
    } finally {
      await client.close();
    }
    const browser = await chromium.launch({
      executablePath: process.env.CARDEA_UI_E2E_CHROMIUM,
      args: ['--disable-gpu'],
    });
    try {
      const page = await browser.newPage();
      await page.goto(base + '/ui/');
      await page.getByLabel('Pairing code').fill(await pairingCode(home));
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('combobox').first().selectOption(SLUG);
      await page.goto(`${base}/ui/meetings`);
      await page.locator(`[data-booking="${id}"]`).getByRole('button', { name: 'Approve' }).waitFor({ timeout: 20000 });
    } finally {
      await browser.close();
    }
    expect(messages, started.output()).toEqual([expect.stringContaining(id)]);
    expect(server.state.bookings.size).toBe(0);
    const approve = () => runCli(['booking', 'approve', SLUG, id, '--json'], env);
    const booked = await approve();
    expect(booked.code, booked.err).toBe(0);
    expect(JSON.parse(booked.out).booking.state).toBe('booked');
    const repeated = await approve();
    expect(repeated.code).not.toBe(0);
    expect(repeated.err + repeated.out).toContain('already booked');
    expect(messages).toHaveLength(1);
    expect(server.state.bookings.size).toBe(1);
    expect(server.state.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    outage = true;
    const doctor = await runCli(['doctor'], env);
    expect(doctor.out + doctor.err).toContain('Booking provider could not list free times');
  },
  240000,
);
