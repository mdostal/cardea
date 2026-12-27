// The Talk socket carries 16 kHz mono PCM both ways. Use the same input energy
// threshold as Google listening. Freeze the last voiced frame when a turn
// arrives, so noise during synthesis cannot shorten the measured wait.
export function replyDelay(report: (turn: number, ms: number) => void, now = Date.now) {
  let last: number | undefined;
  let pending: { turn: number; at: number } | undefined;
  return {
    input(pcm: Int16Array) {
      let power = 0;
      for (const sample of pcm) power += sample * sample;
      if (pcm.length && power >= pcm.length * 520 ** 2) last = now();
    },
    heard(turn: number) {
      pending = last === undefined ? undefined : { turn, at: last };
      last = undefined;
    },
    output(pcm: Int16Array) {
      if (!pending) return;
      const first = pcm.findIndex((sample) => Math.abs(sample) >= 64);
      if (first < 0) return;
      report(pending.turn, Math.max(0, now() - pending.at + Math.round(first / 16)));
      pending = undefined;
    },
  };
}
