#!/usr/bin/env node
// `cardea check live meeting <slug>` (PANT-3224): books a real 15-minute Google Meet meeting, lets the
// receptionist join it by itself, joins a signed-in tester from a second separate display, asks three
// recorded questions and records what the tester received in docs/live-checks.yaml. It is a terminal
// command only (D27 exclusion): it books a real meeting and drives signed-in browser profiles.
//
// Usage: node scripts/live/meet-e2e.mjs <slug> --home <dir> --attendee <email> --tester-profile <dir>
//        [--no-record]
// - Every exit leaves the meeting, closes the tester, cancels the booking and stops a service it started.
// - Only aggregate energy and timings are printed or recorded; no audio, transcript or address.
// - The tester seat is test equipment: it is the one place a loopback debugging port is used. The
//   receptionist seat must carry no automation, test or debugging switch (D96); on Linux this is checked.
// The pure parts live in meet-e2e-lib.mjs and are tested in test/scripts/meet-e2e.test.ts.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { LEDGER_FILE, MEETING_CHECK_ID, MEETING_REPLY_MS, recordCheck } from '../live-checks.mjs';
import {
  aggregateRms,
  assessL1,
  bookingWindow,
  firstAudio,
  forbiddenSwitches,
  heardAs,
  isoWithOffset,
  QUESTIONS,
  SILENCE_RMS,
} from './meet-e2e-lib.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DIST = resolve(ROOT, 'apps/receptionist/dist');
const MAIN = resolve(DIST, 'cli/main.js');
const load = (path) => import(pathToFileURL(resolve(DIST, path)).href);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (line) => process.stdout.write(`live meeting: ${line}\n`);

/** Thrown to end the run before measuring; `reason` is what the ledger records. */
class Stop extends Error {
  constructor(reason, challenge) {
    super(reason);
    this.reason = reason;
    this.challenge = challenge;
  }
}

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      home: { type: 'string' },
      attendee: { type: 'string' },
      'tester-profile': { type: 'string' },
      'no-record': { type: 'boolean', default: false },
    },
  });
  const [slug] = positionals;
  if (!slug || !values.home || !values.attendee || !values['tester-profile'])
    throw new Error('usage: meet-e2e.mjs <slug> --home <dir> --attendee <email> --tester-profile <dir> [--no-record]');
  return {
    slug,
    home: resolve(values.home),
    attendee: values.attendee,
    tester: resolve(values['tester-profile']),
    record: !values['no-record'],
  };
}

/** Asks once at the terminal; anything but y or yes is no. */
async function approve(question) {
  if (!process.stdin.isTTY) throw new Stop('no terminal to approve the test booking at');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

/** One operation in the running service; throws a Stop with the service's own words on a refusal. */
async function makeAsk(home) {
  const { askService } = await load('home/ask-service.js');
  return async (operation, body, limitMs = 60_000) => {
    const answer = await askService(home, operation, body, limitMs);
    if (answer === undefined) throw new Stop('the service stopped');
    if (!answer.ok) throw new Stop(`${operation}: ${answer.reason}`);
    return answer.data;
  };
}

/** The running service of `home`, or one started for this run (owned: stopped at the end). */
async function service(home) {
  const { runningService } = await load('home/run-file.js');
  if (runningService(home)) return { owned: undefined };
  say('starting the service');
  const child = spawn(process.execPath, [MAIN, 'start', '--home', home], { stdio: 'ignore' });
  child.on('error', () => {});
  for (let waited = 0; waited < 60_000; waited += 500) {
    if (runningService(home)) return { owned: child };
    if (child.exitCode !== null) throw new Stop(`the service exited with ${child.exitCode}`);
    await sleep(500);
  }
  child.kill('SIGTERM');
  throw new Stop('the service did not start within 60 s');
}

/** The receptionist's events, as `{ type, data, untrusted, at, meetingId? }`, collected while it runs. */
async function subscribe(home, slug) {
  const { runningService } = await load('home/run-file.js');
  const { readOperatorToken } = await load('home/token.js');
  const events = [];
  const abort = new AbortController();
  const url = `${runningService(home).operatorUrl}/api/v1/events/stream?slug=${encodeURIComponent(slug)}`;
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${readOperatorToken(home).reveal()}`, accept: 'text/event-stream' },
    signal: abort.signal,
  });
  if (!response.ok || !response.body) throw new Stop(`the event stream answered HTTP ${response.status}`);
  const pump = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const type = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (!type || !data) continue;
        try {
          const payload = JSON.parse(data);
          events.push({ type, ...payload, receivedAt: Date.now() });
        } catch {}
      }
    }
  })().catch(() => {});
  return { events, close: () => abort.abort(), done: pump };
}

/** Waits until `find()` returns something, up to `limitMs`; undefined when it never did. */
async function waitFor(find, limitMs, stepMs = 200) {
  const until = Date.now() + limitMs;
  for (;;) {
    const found = await find();
    if (found !== undefined && found !== null && found !== false) return found;
    if (Date.now() >= until) return undefined;
    await sleep(stepMs);
  }
}

const eventTime = (event) => Date.parse(event.at) || event.receivedAt;
const textOf = (event) => event.untrusted?.text?.text ?? '';

/** On Linux, the switches of the Chrome running on the receptionist's profile that D96 forbids. */
function seatSwitches(profile) {
  if (process.platform !== 'linux') return { checked: false, found: [] };
  const found = new Set();
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    let args;
    try {
      args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    } catch {
      continue;
    }
    if (!args.some((arg) => arg === `--user-data-dir=${profile}`)) continue;
    for (const name of forbiddenSwitches(args)) found.add(name);
  }
  return { checked: true, found: [...found] };
}

/**
 * The tester's page: a microphone that plays the recorded questions, and an RMS meter on every audio
 * track it receives, sampled every 20 ms with wall-clock times. Runs in the page, before Meet's code.
 */
function testerInstruments() {
  const context = new AudioContext();
  const destination = context.createMediaStreamDestination();
  const live = { samples: [], tracks: 0 };
  window.cardeaLive = live;
  live.play = async (base64) => {
    await context.resume();
    const sound = context.createBufferSource();
    sound.buffer = await context.decodeAudioData(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer);
    sound.connect(destination);
    await new Promise((done) => {
      sound.onended = done;
      sound.start();
    });
    return Date.now();
  };
  const analysers = [];
  const meter = (track) => {
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(new MediaStream([track])).connect(analyser);
    // A muted element keeps the track flowing without sound on any speaker.
    const element = new Audio();
    element.muted = true;
    element.srcObject = new MediaStream([track]);
    element.play().catch(() => {});
    analysers.push(analyser);
    live.tracks += 1;
  };
  const buffer = new Float32Array(1024);
  setInterval(() => {
    if (analysers.length === 0) return;
    let rms = 0;
    for (const analyser of analysers) {
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (const value of buffer) sum += value * value;
      rms = Math.max(rms, Math.sqrt(sum / buffer.length));
    }
    live.samples.push({ at: Date.now(), rms });
    if (live.samples.length > 60_000) live.samples.splice(0, 10_000);
  }, 20);
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = (...args) => {
    const peer = new Native(...args);
    peer.addEventListener('track', ({ track }) => {
      if (track.kind === 'audio') meter(track);
    });
    return peer;
  };
  window.RTCPeerConnection.prototype = Native.prototype;
  const media = navigator.mediaDevices;
  const original = media.getUserMedia.bind(media);
  media.getUserMedia = async (constraints) => {
    const tracks = [];
    if (constraints?.audio) tracks.push(destination.stream.getAudioTracks()[0].clone());
    if (constraints?.video) {
      const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 180 });
      canvas.getContext('2d').fillRect(0, 0, 320, 180);
      tracks.push(canvas.captureStream(1).getVideoTracks()[0]);
    }
    return tracks.length ? new MediaStream(tracks) : original(constraints);
  };
}

/** The tester's Chrome on its own separate display, joined to `url` by link. */
async function joinTester(profileDir, url) {
  const { createDisplay } = await load('adapters/channel/meet-browser/display.js');
  const { attachChrome } = await load('adapters/channel/meet-browser/attach.js');
  const { stableChrome } = await load('adapters/channel/meet-browser/chrome.js');
  const binary = stableChrome();
  if (!binary) throw new Stop('no Google Chrome for the tester');
  const display = createDisplay({ choice: 'auto', existingOk: false });
  const seat = { display, chrome: undefined, page: undefined };
  try {
    const running = await display.acquire();
    seat.chrome = await attachChrome(profileDir, { binary, env: running.env, ownedOnly: true });
    const page = await seat.chrome.newPage();
    seat.page = page;
    await page.addInitScript(testerInstruments);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    if (
      await page
        .getByText(/^sign in to join/i)
        .first()
        .isVisible({ timeout: 5_000 })
        .catch(() => false)
    )
      throw new Stop('the tester profile is not signed in');
    const unmute = page.getByRole('button', { name: /^turn on microphone/i }).first();
    if (await unmute.isVisible({ timeout: 5_000 }).catch(() => false)) await unmute.click();
    await page
      .getByRole('button', { name: /^(join now|switch here)$/i })
      .first()
      .click({ timeout: 30_000 });
    await page
      .getByRole('button', { name: /^leave call/i })
      .first()
      .waitFor({ timeout: 30_000 });
    return seat;
  } catch (error) {
    await leaveTester(seat);
    if (error instanceof Stop) throw error;
    throw new Stop(`the tester could not join (${error.name})`);
  }
}

async function leaveTester(seat) {
  if (!seat) return;
  await seat.page
    ?.getByRole('button', { name: /^leave call/i })
    .first()
    .click({ timeout: 3_000 })
    .catch(() => {});
  await seat.chrome?.close().catch(() => {});
  await seat.display?.stop().catch(() => {});
}

const samplesOf = (seat, from = 0) =>
  seat.page.evaluate((after) => window.cardeaLive.samples.filter((s) => s.at > after), from);

/** The voice runtime's gate (strict, text_out or cut) as settings.show reports it; strict when unset. */
function gateOf(shown) {
  for (const { settings } of shown.adapters ?? []) {
    const found = /\bgate\W+(strict|text_out|cut)\b/.exec(settings ?? '');
    if (found) return found[1];
  }
  return 'strict';
}

function commitOf() {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return head.status === 0 ? head.stdout.trim() : null;
}

async function main() {
  const opts = options();
  if (!existsSync(MAIN)) throw new Error('build the receptionist first: npm run build');
  const { slug, home } = opts;
  const run = { time: new Date().toISOString(), gate: 'strict', opening: {}, receive: {}, turns: [] };
  const cleanup = [];
  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const check = () => {
    if (interrupted) throw new Stop('interrupted');
  };
  try {
    say(`checking ${slug}'s meeting seat`);
    const doctor = spawnSync(process.execPath, [MAIN, 'doctor', slug, '--meetings', '--home', home], {
      stdio: 'inherit',
    });
    if (doctor.status !== 0) throw new Stop('the meetings doctor found a failure');
    check();

    const { owned } = await service(home);
    if (owned)
      cleanup.unshift(async () => {
        owned.kill('SIGTERM');
        await waitFor(() => owned.exitCode !== null || owned.signalCode !== null, 10_000);
      });
    const ask = await makeAsk(home);
    const joiner = await ask('meetings.joiners.status', { slug });
    if (joiner.status === 'challenge') throw new Stop('sign-in challenge', joiner.challenge ?? 'challenge');
    if (joiner.status !== 'signed_in') throw new Stop(`the receptionist's Google profile is ${joiner.status}`);
    run.gate = gateOf(await ask('settings.show', { slug }));

    const { start, end } = bookingWindow(Date.now());
    const offset = new Date(start).getTimezoneOffset();
    const slot = `${isoWithOffset(start, offset)} to ${isoWithOffset(end, offset)}`;
    if (!(await approve(`Book a 15-minute test meeting for ${slug}, ${slot}, with no outside attendees?`)))
      throw new Stop('the test booking was not approved');
    check();

    const stream = await subscribe(home, slug);
    cleanup.unshift(async () => stream.close());
    const bookedAt = Date.now();
    const created = await ask('booking.create', {
      slug,
      title: 'Cardea live check',
      start: isoWithOffset(start, offset),
      end: isoWithOffset(end, offset),
      attendees: [{ name: 'Cardea live check', email: opts.attendee }],
      note: 'Automated live check; cancelled when it ends.',
      meeting_link: true,
    });
    let booking = created.booking;
    cleanup.unshift(async () => {
      await ask('booking.cancel', { slug, id: booking.id }).catch((error) => say(`cancel: ${error.message}`));
    });
    if (booking.state === 'requested') booking = (await ask('booking.approve', { slug, id: booking.id })).booking;
    if (!booking.meeting_url) throw new Stop(`the booking has no meeting link (${booking.state})`);
    say(`booked ${booking.id}`);

    // The tester waits in the meeting first, so the receptionist's opening line has someone to reach.
    const tester = await joinTester(opts.tester, booking.meeting_url);
    cleanup.unshift(() => leaveTester(tester));
    const testerJoined = Date.now();
    say('tester joined');

    // The receptionist joins the booked meeting by itself (PANT-3220); the sync only reads the calendar now.
    await ask('meetings.sync', { slug });
    run.startsAt = start;
    const inMeeting = await waitFor(
      async () => {
        check();
        return stream.events.find(
          (e) => e.type === 'meeting.state' && e.data?.state === 'in_meeting' && eventTime(e) >= bookedAt,
        );
      },
      Math.max(0, start - Date.now()) + 120_000,
      500,
    );
    const failed = stream.events.find(
      (e) => e.type === 'meeting.state' && e.data?.state === 'failed' && eventTime(e) >= bookedAt,
    );
    if (failed && !inMeeting) throw new Stop(`the receptionist could not join (${failed.data?.reason ?? 'failed'})`);
    if (!inMeeting) {
      assessAndRecord(opts, run);
      return 1;
    }
    run.joinedAt = eventTime(inMeeting);
    const meetingId = inMeeting.meetingId;
    if (meetingId)
      cleanup.unshift(async () => {
        await ask('meetings.leave', { slug, id: meetingId }).catch(() => {});
      });
    say(`receptionist joined ${Math.round((run.joinedAt - start) / 1000)} s after the start`);
    const profile = resolve(home, 'receptionists', slug, 'adapters', 'channel.meet-browser', 'chrome');
    const flags = seatSwitches(profile);
    if (flags.found.length > 0) throw new Stop(`the receptionist seat carries ${flags.found.join(', ')} (D96)`);
    if (!flags.checked) say('receptionist seat switches not checked on this platform');

    const opening = await waitFor(
      () => stream.events.find((e) => e.type === 'reply.spoken' && e.data?.turn === 0),
      30_000,
    );
    run.opening.replySpoken = opening !== undefined;
    await sleep(3_000);
    const heardOpening = (await samplesOf(tester, testerJoined)).some((s) => s.rms > SILENCE_RMS);
    run.opening.heard = heardOpening;

    let lastTurn = 0;
    for (const question of QUESTIONS) {
      check();
      await quiet(tester, 1_500, 20_000);
      const asked = Date.now();
      const audio = readFileSync(resolve(ROOT, 'scripts/live/questions', question.file)).toString('base64');
      const ended = await tester.page.evaluate((data) => window.cardeaLive.play(data), audio);
      const heard = await waitFor(
        () =>
          stream.events.find(
            (e) =>
              e.type === 'turn.heard' &&
              eventTime(e) >= asked - 1_000 &&
              (e.data?.turn ?? 0) > lastTurn &&
              heardAs(question.text, textOf(e)),
          ),
        15_000,
      );
      const turn = heard?.data?.turn;
      const spoken =
        turn === undefined
          ? undefined
          : await waitFor(() => stream.events.find((e) => e.type === 'reply.spoken' && e.data?.turn === turn), 20_000);
      if (turn !== undefined) lastTurn = turn;
      await quiet(tester, 1_500, 20_000);
      const reply = firstAudio(await samplesOf(tester, ended), ended, ended + MEETING_REPLY_MS + 10_000);
      run.turns.push({
        heard: heard !== undefined,
        replySpoken: spoken !== undefined,
        firstAudioAt: reply.at,
        end: ended,
        rms: reply.rms,
      });
      say(
        `question ${run.turns.length}: heard ${heard !== undefined}, reply.spoken ${spoken !== undefined}, ` +
          `first audio ${reply.at === null ? 'none' : `${reply.at - ended} ms`}`,
      );
    }
    run.receive = {
      tester: Number(aggregateRms((await samplesOf(tester, testerJoined)).map((s) => s.rms)).toFixed(4)),
      // Under D96 the receptionist's seat is not instrumented: its turn.heard events prove it heard.
      receptionist: null,
    };
    return assessAndRecord(opts, run) === 'passed' ? 0 : 1;
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    say(`stopped: ${error.reason}`);
    if (error.challenge) run.challenge = error.challenge;
    else run.stopped = error.reason;
    assessAndRecord(opts, run);
    return 1;
  } finally {
    for (const step of cleanup) await step().catch(() => {});
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

/** Waits until the tester has received `ms` of silence in a row, up to `limitMs`. */
async function quiet(seat, ms, limitMs) {
  await waitFor(async () => {
    const recent = await samplesOf(seat, Date.now() - ms);
    return recent.length > ms / 40 && recent.every((s) => s.rms <= SILENCE_RMS);
  }, limitMs);
}

/** Prints the result and, unless --no-record, writes it to the ledger. Returns the status. */
function assessAndRecord(opts, run) {
  const { status, measurements } = assessL1(run);
  say(`${status}${measurements.reason ? `: ${measurements.reason}` : ''}`);
  if (opts.record) {
    const path = resolve(ROOT, LEDGER_FILE);
    const result = {
      status,
      date: run.time.slice(0, 10),
      evidence: `cardea check live meeting, gate ${run.gate}${measurements.reason ? `: ${measurements.reason}` : ''}`,
      commit: commitOf(),
      measurements,
    };
    writeFileSync(path, recordCheck(readFileSync(path, 'utf8'), MEETING_CHECK_ID, result));
    say(`recorded in ${LEDGER_FILE}`);
  }
  return status;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`live meeting: ${error.message}\n`);
    process.exit(2);
  },
);
