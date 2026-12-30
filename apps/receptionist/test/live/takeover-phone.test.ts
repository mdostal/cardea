// PANT-2311: the operator steers a call on the stored phone path of the running service. Everything
// goes through the service `cardea start` runs: the call arrives from a fake carrier at its public
// listener, and the controls are the five operations on its operator API (and MCP over HTTP).
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { STOP_ACKNOWLEDGEMENT } from '../../src/recording/host.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { FORWARD_NUMBER, SLUG } from '../support/fake-providers.js';
import { FAKE_CALLER } from '../support/fake-relay.js';
import { type LivePhone, livePhone, OTHER_SLUG, sayAll, until } from '../support/live-phone.js';

let phone: LivePhone | undefined;
afterEach(async () => {
  await phone?.close();
  phone = undefined;
});

const reply = (say: string) => ({ say, action: null });

async function talking(opts: Parameters<typeof livePhone>[0] = {}) {
  phone = await livePhone(opts);
  const call = await phone.carrier.call();
  const relay = await call.connect();
  await waitFor(() => relay.isOpen());
  await until(async () => (await phone?.live())?.length === 1);
  const id = (await phone.live())[0]?.session_id ?? '';
  return { phone, call, relay, id, input: { slug: SLUG, session_id: id } };
}

const stored = async (p: LivePhone, id: string) => {
  let out = '';
  await until(async () => {
    const printed = await p.h.run(['calls', 'show', SLUG, id, '--json']);
    out = printed.out;
    return printed.err === '';
  });
  return (JSON.parse(out) as { call: { outcome: object; transcript: { role: string; text: string }[] } }).call;
};

describe('takeover of a call in the running service', () => {
  it('say, take, hold, release and end reach the call, and the record has every line', async () => {
    const { phone: p, call, relay, id, input } = await talking();
    expect((await p.live())[0]?.controls).toEqual([
      'say',
      'take',
      'release',
      'forward_now',
      'end',
      'stop_recording',
      'start_recording',
    ]);
    p.h.script([reply('Thank you, Riley.'), reply('I am back with you.')]);
    await sayAll(relay, ['Hello, this is Riley Sample.']);

    expect((await p.confirmed('calls.live.take', input)).body.data).toEqual({ session_id: id, mode: 'operator' });
    expect((await p.live())[0]?.takeover_mode).toBe('operator');
    const before = relay.texts().length;
    relay.say('Is anybody there?');
    await until(async () => (await p.events(id)).text.includes('Is anybody there?'));
    expect(relay.texts()).toHaveLength(before);
    expect((await p.api('calls.live.say', { ...input, line: 'Robin here, good morning.' })).status).toBe(200);
    expect(
      relay
        .texts()
        .slice(before)
        .map((t) => t.token),
    ).toEqual(['Robin here, good morning.']);

    // The other receptionist of the install reaches none of it.
    for (const [name, extra] of [
      ['say', { line: 'Hello?' }],
      ['take', {}],
      ['release', {}],
      ['forward', {}],
      ['end', {}],
    ] as const) {
      const refused = await p.confirmed(`calls.live.${name}`, { slug: OTHER_SLUG, session_id: id, ...extra });
      expect(refused.status, name).toBe(400);
      expect(refused.body.error.message, name).toMatch(/^not_live: /);
    }

    expect((await p.api('calls.live.release', input)).body.data).toEqual({ session_id: id, mode: 'model' });
    await sayAll(relay, ['All right then.']);

    const began = performance.now();
    expect((await p.confirmed('calls.live.end', input)).body.data).toEqual({
      session_id: id,
      ended: true,
      changed: true,
    });
    await waitFor(() => !relay.isOpen());
    // A loose bound so a busy build host does not fail it; the 500 ms rule (UI.46) is held in test/takeover/end.test.ts.
    expect(performance.now() - began).toBeLessThan(3_000);
    await call.sessionEnded();
    expect(relay.handoff()).toMatchObject({ kind: 'end' });

    const record = await stored(p, id);
    expect(record.outcome).toMatchObject({ kind: 'ended', why: 'operator_ended' });
    // After the opening line.
    expect(record.transcript.slice(1).map((t) => `${t.role}: ${t.text}`)).toEqual([
      'party: Hello, this is Riley Sample.',
      'assistant: Thank you, Riley. What is the call about?',
      'party: Is anybody there?',
      'operator: Robin here, good morning.',
      'party: All right then.',
      'assistant: I am back with you.',
      `assistant: ${relay.texts().at(-1)?.token}`,
    ]);
    expect((await p.confirmed('calls.live.end', input)).body.data).toMatchObject({ changed: false });
  });

  it('a caller can stop the recording while the operator holds the call, and nothing after it is kept', async () => {
    const { phone: p, call, relay, id, input } = await talking();
    await p.confirmed('calls.live.take', input);
    await p.api('calls.live.say', { ...input, line: 'Robin here.' });
    relay.say('Please stop recording.');
    await waitFor(() => relay.texts().some((t) => t.token.includes(STOP_ACKNOWLEDGEMENT)));
    expect((await p.live())[0]).toMatchObject({ recording_state: 'stopped', takeover_mode: 'operator' });
    await until(
      async () => (await p.api('calls.live.say', { ...input, line: 'Of course, it is off.' })).status === 200,
    );
    await call.hangUp();
    const record = await stored(p, id);
    expect(record.transcript.slice(1).map((t) => `${t.role}: ${t.text}`)).toEqual([
      'operator: Robin here.',
      'party: Please stop recording.',
    ]);
    const kept = await p.h.run(['calls', 'events', SLUG, id, '--json']);
    expect(kept.out).toContain('Robin here.');
    expect(kept.out).not.toContain('Of course, it is off.');
  });

  it('put through now dials the configured number, and the record says the operator did it', async () => {
    const { phone: p, call, relay, id, input } = await talking();
    const put = await p.confirmed('calls.live.forward', input);
    expect(put.body.data).toEqual({ session_id: id, target_id: 'operator', simulated: false });
    await waitFor(() => relay.handoff() !== undefined && !relay.isOpen());
    expect(relay.handoff()).toEqual({ v: 1, kind: 'forward', targetId: 'operator' });
    await call.sessionEnded();
    expect(call.dial?.number.text).toBe(FORWARD_NUMBER);
    expect((await p.events(id)).events.at(-1)).toMatchObject({
      type: 'forward.attempted',
      data: { targetId: 'operator', mode: 'cold', by: 'operator' },
    });
    expect((await call.operator({ kind: 'accept' })).bridged).toBe(true);
    await until(async () => (await p.live()).length === 0);
    expect((await stored(p, id)).outcome).toMatchObject({
      kind: 'forwarded',
      targetId: 'operator',
      reached: 'yes',
      by: 'operator',
    });
    expect(p.h.printed()).not.toContain(FORWARD_NUMBER);
    await call.bridgedCallEnds();
  });

  it('nobody answers: the caller can leave a message, and the operator can still end that call', async () => {
    const { phone: p, call, relay, id, input } = await talking();
    await p.confirmed('calls.live.forward', input);
    await waitFor(() => !relay.isOpen());
    await call.sessionEnded();
    await call.operator({ kind: 'unreached', status: 'no-answer' });
    const again = await call.connect();
    await until(async () => (await p.live()).length === 2);
    const message = (await p.live()).find((row) => row.session_id !== id);
    expect(message?.controls).toEqual(['say', 'take', 'release', 'end', 'stop_recording', 'start_recording']);
    const fallback = { slug: SLUG, session_id: message?.session_id };
    expect((await p.confirmed('calls.live.forward', fallback)).body.error.message).toMatch(/^message_only: /);
    expect((await p.confirmed('calls.live.end', fallback)).status).toBe(200);
    await waitFor(() => !again.isOpen());
    await until(async () => (await p.live()).length === 0);
    expect((await stored(p, id)).outcome).toMatchObject({ kind: 'ended', why: 'operator_ended' });
  });

  it('over MCP an AI client can release and end, and has no tool that speaks, takes or forwards', async () => {
    const { phone: p, relay, id, input } = await talking({ env: { CARDEA_MCP_HTTP: '1' } });
    await p.confirmed('calls.live.take', input);
    const client = new Client({ name: 'takeover-test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${p.operatorUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${p.bearer}` } },
      }),
    );
    try {
      const tools = (await client.listTools()).tools
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('calls.live.'));
      expect(tools.sort()).toEqual(['calls.live.end', 'calls.live.list', 'calls.live.release']);
      const released = await client.callTool({ name: 'calls.live.release', arguments: input });
      expect(JSON.stringify(released)).toContain('model');
      expect((await p.live())[0]?.takeover_mode).toBe('model');
      const asked = await client.callTool({ name: 'calls.live.end', arguments: input });
      expect(JSON.stringify(asked)).toContain('confirm_required');
      expect(relay.isOpen()).toBe(true);
      await client.callTool({
        name: 'calls.live.end',
        arguments: { ...input, confirm: `End live call ${id} of ${SLUG} now?` },
      });
      await waitFor(() => !relay.isOpen());
    } finally {
      await client.close();
    }
  });

  it('the CLI, another process, steers the call through the running service; the public listener has none of it', async () => {
    const { phone: p, relay, id } = await talking();
    const cli = async (argv: string[]) => {
      const run = await p.h.run(['calls', ...argv, '--json']);
      expect(run.err, argv[0]).toBe('');
      expect(run.exitCode, argv[0]).toBe(0);
      return JSON.parse(run.out);
    };
    expect((await cli(['live', SLUG])).sessions.map((row: { session_id: string }) => row.session_id)).toEqual([id]);
    expect(await cli(['take', SLUG, id, '--yes'])).toEqual({ session_id: id, mode: 'operator' });
    expect((await p.live())[0]?.takeover_mode).toBe('operator');
    const before = relay.texts().length;
    await cli(['say', SLUG, id, 'Hello from the terminal.']);
    await waitFor(() => relay.texts().length > before);
    expect(relay.texts().at(-1)?.token).toBe('Hello from the terminal.');
    expect(await cli(['release', SLUG, id])).toEqual({ session_id: id, mode: 'model' });
    // A refusal of the service reaches the terminal in its own words.
    const elsewhere = await p.h.run(['calls', 'end', OTHER_SLUG, id, '--yes']);
    expect(elsewhere.exitCode).toBe(1);
    expect(elsewhere.err).toMatch(/not_live: /);
    expect(relay.isOpen()).toBe(true);
    for (const name of ['say', 'take', 'release', 'forward', 'end']) {
      const answer = await fetch(`${p.publicUrl}/api/v1/operations/calls.live.${name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${p.bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ slug: SLUG, session_id: id, line: 'Hello.' }),
      });
      expect(answer.status, name).toBe(404);
    }
    expect(relay.isOpen()).toBe(true);
    expect(await cli(['end', SLUG, id, '--yes'])).toEqual({ session_id: id, ended: true, changed: true });
    await waitFor(() => !relay.isOpen());
    expect(p.h.printed()).not.toContain(FAKE_CALLER);
  });
});
