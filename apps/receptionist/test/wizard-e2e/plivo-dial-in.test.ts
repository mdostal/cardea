// PANT-4256 through the running service: a Plivo install joins a meeting by its phone number. Nothing is dialled
// until that is allowed; then the line's own number calls the bridge, the digits go out before the stream opens, it
// is in the meeting, says who it is, hears the meeting and keeps what was said. The account, the bridge and the
// listener are fakes; what is between them is what `cardea start` runs. Invented numbers only, no network.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as speech from '../../src/adapters/channel/phone-plivo/media.js';
import { readOperatorToken } from '../../src/home/token.js';
import { person } from '../operations/meetings-home.js';
import { waitFor } from '../support/fake-carrier-net.js';
import { carrier, PLIVO_NUMBER, plivoAnswers, plivoPost, wsHeaders } from '../support/fake-plivo.js';
import { fakeInstall, SLUG } from '../support/fake-providers.js';
import { fakeDeepgramStt } from '../support/fake-stt.js';
import { operatorClient, until } from '../support/live-phone.js';

const BRIDGE = '16465550142';
const WAY_IN = `+${BRIDGE},,0000000000#,,4815162342#`;
const AFTER = 'This one is not for the record.';
const SAID = 'We agreed to ship the example table in March.';

let done: (() => Promise<void>) | undefined;
afterEach(async () => {
  await done?.();
  done = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('joins by number, presses the digits, is in, says who it is, keeps words and sound, and stops when asked', async () => {
  const fake = carrier();
  const lines: string[] = [];
  const ears = fakeDeepgramStt(() => lines.shift());
  const h = fakeInstall({ adapters: [ears.adapter] });
  let socket: WebSocket | undefined;
  done = async () => {
    socket?.terminate();
    await h.close();
  };
  const spoken: string[] = [];
  vi.spyOn(speech, 'deepgram').mockImplementation(() => ({
    listen() {
      throw new Error('the line listens through its stt adapter');
    },
    async speak(text: string) {
      spoken.push(text);
      return Buffer.from([1, 2, 3]);
    },
  }));
  const must = async (argv: string[]) => {
    const run = await h.run(argv, person);
    if (run.err !== '') throw new Error(`${argv.join(' ')}: ${run.err}`);
    return run.out;
  };
  await must(['init', '--answers', plivoAnswers(h)]);
  await must(['start']);
  const service = h.started[0];
  const publicUrl = service?.publicUrl ?? '';
  const { api, confirmed } = operatorClient(service?.operatorUrl ?? '', readOperatorToken(h.home).reveal());

  const refused = await confirmed('meetings.join', { slug: SLUG, way_in: WAY_IN });
  expect(JSON.stringify(refused.body.error)).toContain('meetings.dial_in.allowed');
  expect(fake.dials).toEqual([]);

  await must(['settings', 'set', SLUG, 'meetings.dial_in.allowed', 'true']);
  await must(['settings', 'set', SLUG, 'meetings.dial_in.settle_seconds', '1']);
  await must(['settings', 'set', SLUG, 'meetings.record_audio', 'true']);
  // The account is on the phone twice, with calls Cardea did not place: there is none left for a meeting.
  fake.live.add('call-1').add('call-2');
  const lists = () => fake.calls.filter((one) => one === 'GET Call/').length;
  const asked = lists();
  const full = await confirmed('meetings.join', { slug: SLUG, way_in: WAY_IN, notes: true });
  expect(full.body.error, JSON.stringify(full.body)).toBeUndefined();
  await until(async () => lists() > asked);
  expect(fake.dials).toEqual([]);
  await api('meetings.leave', { slug: SLUG, id: full.body.data.id });
  fake.live.clear();

  const joined = await confirmed('meetings.join', { slug: SLUG, way_in: WAY_IN, notes: true });
  expect(joined.body.error, JSON.stringify(joined.body)).toBeUndefined();
  const { id } = joined.body.data as { id: string };
  await waitFor(() => fake.dials.length === 1);
  const [dial] = fake.dials;
  expect(dial).toMatchObject({ from: PLIVO_NUMBER, to: BRIDGE });

  const callId = randomUUID();
  const path = new URL(dial?.answer_url ?? '').pathname;
  const post = (more: Record<string, string>) =>
    plivoPost(publicUrl, path, {
      CallUUID: callId,
      RequestUUID: dial?.request_uuid ?? '',
      From: PLIVO_NUMBER,
      To: BRIDGE,
      Direction: 'outbound',
      ...more,
    });
  const answer = (await post({ Event: 'StartApp', CallStatus: 'in-progress' })).body;
  expect(answer).toContain('<DTMF');
  expect(answer.indexOf('<DTMF')).toBeLessThan(answer.indexOf('<Stream'));
  const ticket = answer.match(/extraHeaders="([^"]+)"/)?.[1];
  const media = new URL(answer.match(/>(wss:[^<]+)/)?.[1] ?? '').pathname;
  const streamId = randomUUID();
  const line = new WebSocket(publicUrl.replace(/^http/, 'ws') + media, { headers: wsHeaders(media) });
  socket = line;
  line.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (message.event === 'checkpoint')
      line.send(JSON.stringify({ event: 'playedStream', streamId, name: message.name }));
  });
  await waitFor(() => line.readyState === WebSocket.OPEN);
  line.send(JSON.stringify({ event: 'start', start: { callId, streamId }, extra_headers: ticket }));

  const shown = async () => (await api('meetings.show', { slug: SLUG, id })).body;
  await until(async () => (await shown()).data.meeting.state === 'in_meeting');
  await until(async () => spoken.length > 0);
  expect(spoken[0]).toMatch(/notes/);
  expect(spoken.join(' ')).toMatch(/record/);

  // A second of sound at a time, as Plivo sends it: 8 kHz mu-law.
  const sound = () =>
    line.send(
      JSON.stringify({
        event: 'media',
        streamId,
        media: { track: 'inbound', payload: Buffer.alloc(8000, 0x9a).toString('base64') },
      }),
    );
  const folder = join(h.home, 'receptionists', SLUG, 'recordings');
  const files = () => (existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith('.mp3')) : []);
  // Kept here, from the stream.
  lines.push(SAID);
  sound();
  await until(async () => ears.heard.length > 0);
  await until(async () => files().length === 1);

  lines.push('Please stop recording.');
  sound();
  await until(async () => files().length === 0);
  lines.push(AFTER);
  sound();
  await until(async () => ears.heard.length === 3);

  // A setting is changed meanwhile, which builds the phone channel anew. Then the line drops: it is dialled again,
  // also with somebody else on the phone, for it held that call a moment ago.
  await must(['settings', 'set', SLUG, 'meetings.dial_in.settle_seconds', '2']);
  fake.live.add('call-1');
  line.close();
  await post({ Event: 'Hangup', CallStatus: 'completed', HangupCause: 'NETWORK_ERROR' });
  await waitFor(() => fake.dials.length === 2);
  expect(fake.dials[1]).toMatchObject({ from: PLIVO_NUMBER, to: BRIDGE });
  await api('meetings.leave', { slug: SLUG, id });
  await until(async () => (await shown()).data.meeting.state === 'ended');
  const kept = await must(['calls', 'show', SLUG, (await shown()).data.meeting.call_id, '--json']);
  expect(kept).toContain(SAID);
  expect(kept).not.toContain(AFTER);
  expect(h.printed()).not.toContain('4815162342');
  // The phone company was never asked to record.
  expect(fake.recordings.log).toEqual([]);
});
