// Every limit of the load test (PANT-4297), in one place: when it stops by itself, and what "fine", "slower" and
// "too much" mean. Pure: the figures come in, the words go out.

/** The run stops at once when one of these is passed. The live install comes first. */
export const STOP = Object.freeze({
  /** How often the live install is asked whether a call is up. */
  askLiveEveryMs: 2000,
  /** Less memory available than this. */
  availableMb: 700,
  /** This hot or hotter. */
  temperatureC: 80,
  /** Less room than this on the disk of the test's folder. */
  freeDiskGb: 2,
});

/** Beyond the first number a part is "slower", beyond the second "too much". */
export const JUDGE = Object.freeze({
  /** The caller stops talking; how long until the first sound of the answer. The stand-ins take part of it. */
  replyMedianMs: [900, 1500],
  replyP95Ms: [1500, 2500],
  /** The median compared with one call in the same run. */
  replyOverOneCallMs: [150, 500],
  /** Turns that were never answered, and calls Cardea ended by itself, in percent of the turns. */
  lostPercent: [0, 5],
  /** The caller's frames that reached the listening service more than 60 ms after the one before. */
  latePercent: [1, 5],
  /** Silences inside a reply that the caller hears, for every ten replies. */
  silencesPerTen: [0.5, 2],
  /** The whole machine, all cores together. */
  processorPercent: [70, 90],
  /** Busier than this before the test started anything, the verdicts are also about the other programs. */
  busyBeforePercent: 20,
  /** Less than this left (the run stops by itself at STOP.availableMb). */
  availableMb: [1500, 900],
  /** Memory pushed out to the swap during the part. */
  swapGrownMb: [50, 500],
  temperatureC: [75, 80],
  /** How much of the time the disk was busy. */
  diskBusyPercent: [60, 90],
});

/** What a check is about; the first four are what can run out on a small device. */
export const KINDS = Object.freeze({
  memory: 'memory',
  processor: 'the processor',
  heat: 'heat',
  card: 'the card or disk',
  sound: 'the calls',
});

const over = (value, [slower, tooMuch]) => (value > tooMuch ? 2 : value > slower ? 1 : 0);
const under = (value, [slower, tooMuch]) => (value < tooMuch ? 2 : value < slower ? 1 : 0);
export const VERDICTS = Object.freeze(['fine', 'slower', 'too much']);

/** Why the run must stop now, or undefined. A reading that is not there is not judged. */
export function stopFor({ availableMb, temperatureC, freeDiskGb }) {
  if (availableMb !== undefined && availableMb < STOP.availableMb)
    return `only ${Math.round(availableMb)} MB of memory were available (the limit is ${STOP.availableMb})`;
  if (temperatureC !== undefined && temperatureC >= STOP.temperatureC)
    return `it was ${Math.round(temperatureC)} °C hot (the limit is ${STOP.temperatureC})`;
  if (freeDiskGb !== undefined && freeDiskGb < STOP.freeDiskGb)
    return `only ${freeDiskGb.toFixed(1)} GB were free on the disk (the limit is ${STOP.freeDiskGb})`;
}

/**
 * The verdict on one measured part, with the reasons, worst first. `one` is the part with one call, if it ran.
 * A `job` (a build, a backup) takes all the processor and disk it can get, so such a part is judged by its call.
 */
export function judge({ sound, machine, job }, one) {
  const reasons = [];
  const check = (kind, level, text) => {
    if (level > 0) reasons.push({ kind, level, text });
  };
  if (sound !== undefined) {
    const { median, p95 } = sound.first_reply_ms;
    if (median !== undefined) {
      check('sound', over(median, JUDGE.replyMedianMs), `the first reply took ${median} ms (median)`);
      check('sound', over(p95, JUDGE.replyP95Ms), `one reply in twenty took ${p95} ms or longer`);
      const alone = one?.sound?.first_reply_ms.median;
      if (alone !== undefined)
        check(
          'sound',
          over(median - alone, JUDGE.replyOverOneCallMs),
          `${median - alone} ms slower than one call alone`,
        );
    }
    if (sound.turns === 0) check('sound', 2, 'no caller got as far as one answer');
    const lost = sound.lost_turns + sound.dropped_calls;
    check(
      'sound',
      over((100 * lost) / Math.max(1, sound.turns), JUDGE.lostPercent),
      `${lost} answers or calls lost${sound.problems ? ` (${sound.problems[0]})` : ''}`,
    );
    check(
      'sound',
      over((100 * sound.late_frames) / Math.max(1, sound.frames), JUDGE.latePercent),
      `${sound.late_frames} late frames`,
    );
    check(
      'sound',
      over((10 * sound.heard_silences) / Math.max(1, sound.turns), JUDGE.silencesPerTen),
      `${sound.heard_silences} silences inside replies, the longest ${sound.longest_silence_ms} ms`,
    );
  }
  const m = machine;
  if (!job)
    check(
      'processor',
      over(m.processor_percent, JUDGE.processorPercent),
      `the processor was ${m.processor_percent}% busy`,
    );
  check('memory', under(m.least_available_mb, JUDGE.availableMb), `only ${m.least_available_mb} MB of memory left`);
  check('memory', over(m.swap_grown_mb, JUDGE.swapGrownMb), `${m.swap_grown_mb} MB went to the swap`);
  if (m.hottest_c !== undefined) check('heat', over(m.hottest_c, JUDGE.temperatureC), `${m.hottest_c} °C`);
  if (m.throttled) check('heat', 1, 'the board slowed itself down (heat or power supply)');
  if (m.disk_busy_percent !== undefined && !job)
    check(
      'card',
      over(m.disk_busy_percent, JUDGE.diskBusyPercent),
      `the disk was busy ${m.disk_busy_percent}% of the time`,
    );
  reasons.sort((a, b) => b.level - a.level);
  return { verdict: VERDICTS[reasons[0]?.level ?? 0], reasons };
}

/** What gave way first, in one sentence, from the judged parts in the order they ran. */
export function firstToBreak(parts) {
  const bad = parts.find((part) => part.verdict !== undefined && part.verdict !== 'fine');
  if (bad === undefined) return 'Nothing gave way in the parts that ran.';
  const scarce = bad.reasons.find((reason) => reason.kind !== 'sound');
  const first = scarce ?? bad.reasons[0];
  const what = scarce
    ? KINDS[scarce.kind]
    : 'the calls themselves, before memory, processor, heat or disk reached a limit';
  return `First to give way: ${what}, in the part "${bad.name}" (${first.text}).`;
}

export const busyBefore = (percent) =>
  `The processor was ${percent}% busy before the test started anything, so the verdicts are also about other programs.`;

/** How many idle installs fit beside what runs now, leaving the memory below which a part counts as "slower". */
export const idleThatFit = (availableMb, perInstallMb) =>
  Math.max(0, Math.floor((availableMb - JUDGE.availableMb[0]) / perInstallMb));
