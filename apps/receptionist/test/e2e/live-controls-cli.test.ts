// PANT-2787: the live calls are in `cardea start`; the terminal is another process. With the built binary
// serving a test home and a fake-carrier call in progress, separate `cardea` processes list the call, stop
// and start its recording, and end it. Each one asks the running service on the same home.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_HOME_MARKER, TEST_PACK_ENV } from '../../src/testing/pack.js';
import { FakeCarrier, TEST_PUBLIC_URL } from '../support/fake-carrier.js';
import { loopbackTransport, waitFor } from '../support/fake-carrier-net.js';
import { freePort } from '../support/free-port.js';
import { fakeCarrierServer, stubModelServer } from '../support/pack-servers.js';
import { answersFile, cleanups, runCli, SLUG, scratchDir, spawnStart, track } from './binary-rig.js';

describe('live-call controls from a separate cardea process (PANT-2787)', () => {
  it('the CLI stops the recording of a live call and ends it, through the running service', async () => {
    const carrierApi = track(await fakeCarrierServer());
    // The model keeps the call going: every turn is a plain reply, never a forward or an end. Each reply
    // is new, or the loop guard ends the call and takes a message.
    let replies = 0;
    const model = track(
      await stubModelServer((request) => {
        const fields = request.response_format?.json_schema?.schema.properties ?? {};
        if (fields.changes !== undefined) return { changes: [] };
        if (fields.summary !== undefined) return { summary: 'The caller spoke with the receptionist.' };
        return { say: `Thank you, that is noted as point ${++replies}.`, action: null, facts: {} };
      }),
    );

    const root = scratchDir('cardea-live-controls-');
    const home = join(root, 'home');
    mkdirSync(home, { mode: 0o700 });
    writeFileSync(join(home, TEST_HOME_MARKER), '');
    const files = join(root, 'operator-files');
    mkdirSync(files, { mode: 0o700 });
    const pack = join(root, 'pack.json');
    writeFileSync(pack, JSON.stringify({ v: 1, carrier: carrierApi.url, publicUrl: TEST_PUBLIC_URL }));
    const operatorPort = await freePort();
    let publicPort = await freePort();
    while (publicPort === operatorPort) publicPort = await freePort();
    const env = {
      CARDEA_HOME: home,
      CARDEA_PORT: String(operatorPort),
      CARDEA_PUBLIC_PORT: String(publicPort),
      [TEST_PACK_ENV]: pack,
    };
    // Before anything runs, a control says the service is not running.
    const init = await runCli(['init', '--answers', answersFile(files, model.url)], env);
    expect(init.code, init.err).toBe(0);
    const idle = await runCli(['calls', 'end', SLUG, 'no-such-call', '--yes'], env);
    expect(idle.code).not.toBe(0);
    expect(idle.err).toContain('Cardea is not running on this home');

    const started = spawnStart(env);
    await waitFor(
      () => carrierApi.twilio.calls('incoming.update').length > 0 || started.child.exitCode !== null,
      90_000,
    );
    expect(started.child.exitCode, started.output()).toBeNull();
    const voiceUrl = String(carrierApi.twilio.calls('incoming.update').at(-1)?.data.VoiceUrl);
    const routeId = voiceUrl.slice(`${TEST_PUBLIC_URL}/hooks/`.length, -'/voice'.length);
    const transport = loopbackTransport(`http://127.0.0.1:${publicPort}`);
    cleanups.push(() => transport.close());
    const carrier = new FakeCarrier({ transport, routeId });
    // A failed control, or a live call that is gone, shows what the service logged and how the stored
    // call ended, so the cause is in the test output.
    let callId = '';
    const explain = async (what: string): Promise<string> => {
      let ended = '';
      if (callId !== '') {
        const shown = await runCli(['calls', 'show', SLUG, callId, '--json'], env);
        ended = `\n--- calls show ${callId} ---\n${shown.out}${shown.err}`;
      }
      return `${what}${ended}\n--- cardea start ---\n${started.output()}`;
    };
    const cardea = async (...args: string[]) => {
      const run = await runCli([...args, '--json'], env);
      if (run.code !== 0) {
        const where = await explain(args.join(' '));
        expect(run.err, where).toBe('');
        expect(run.code, where).toBe(0);
      }
      expect(run.err, args.join(' ')).toBe('');
      return JSON.parse(run.out);
    };

    const call = await carrier.call();
    expect(call.answer.status).toBe(200);
    const relay = await call.connect();
    const before = relay.texts().length;
    relay.say('Hello, this is Riley Sample.');
    await waitFor(() => relay.texts().length > before, 20_000);
    await waitFor(() => carrierApi.twilio.calls('recording.start').length === 1, 20_000);
    // The caller keeps talking until the end: a call silent for 15 s ends by itself (limit_silence), and
    // each control is a separate process, which can take 20 s on a loaded host. A final line every 10 s
    // left 5 s to spare, and a loaded host ate it (PANT-3160). So the caller is in the middle of one long
    // sentence: the carrier reports unfinished speech every 2 s, which keeps the call from being silent
    // without being a turn, so the turn limit is not reached however slow the controls are.
    let words = 'And another detail for the studio';
    const talking = setInterval(() => {
      words += ', and one more';
      if (relay.isOpen()) relay.say(words, { last: false });
    }, 2_000);
    cleanups.push(() => clearInterval(talking));

    // A separate process sees the live call.
    type Row = { session_id: string; recording_state: string };
    const live = async (): Promise<Row[]> => (await cardea('calls', 'live', SLUG)).sessions;
    // The live call's row; when it is gone, the output says how the call ended.
    const liveRow = async (): Promise<Row> => {
      const rows = await live();
      const row = rows.find((r) => callId === '' || r.session_id === callId);
      if (row === undefined) {
        throw new Error(await explain(`the live call is gone: calls live listed ${JSON.stringify(rows)}`));
      }
      return row;
    };
    const row = await liveRow();
    expect(row.recording_state).toBe('recording');
    const id = row.session_id;
    callId = id;

    // It stops the recording: the carrier is told, and the service holds the call as not recording.
    expect(await cardea('calls', 'recording-stop', SLUG, id, '--yes')).toEqual({
      session_id: id,
      recording: 'stopped',
      changed: true,
    });
    expect(carrierApi.twilio.calls('recording.update').at(-1)?.data.Status).toBe('stopped');
    expect((await liveRow()).recording_state).toBe('stopped');
    expect((await cardea('calls', 'recording-stop', SLUG, id, '--yes')).changed).toBe(false);

    // A refusal from the service reaches the terminal in its own words, and changes nothing.
    const refused = await runCli(['calls', 'end', SLUG, 'no-such-call', '--yes'], env);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toMatch(/not_live: /);
    expect(relay.isOpen()).toBe(true);

    // It ends the call. The caller is still talking when the end arrives: the `calls end` process can take
    // longer to start than the silence limit.
    if (!relay.isOpen()) throw new Error(await explain('the call ended before `calls end`'));
    expect(await cardea('calls', 'end', SLUG, id, '--yes')).toEqual({ session_id: id, ended: true, changed: true });
    clearInterval(talking);
    await waitFor(() => !relay.isOpen(), 10_000);
    await call.sessionEnded();
    expect(relay.handoff()).toMatchObject({ kind: 'end' });

    // The stored call says the operator ended it. Each poll is a separate `cardea calls show` process, which
    // can take 20 s or more on a loaded host (runCli allows 60 s), so the poll gets room for a slow one.
    await expect
      .poll(
        async () => {
          const shown = await runCli(['calls', 'show', SLUG, id, '--json'], env);
          return shown.code === 0 ? JSON.parse(shown.out).call.outcome : undefined;
        },
        { timeout: 90_000, interval: 1_000 },
      )
      .toMatchObject({ kind: 'ended', why: 'operator_ended' });
    expect(await live()).toEqual([]);
  }, 360_000);
});
