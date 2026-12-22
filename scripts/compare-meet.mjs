// Run on the visitor's PulseAudio/PipeWire host. Never use the default mic or speaker.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

const [micSink, replyMonitor, ...files] = process.argv.slice(2);
if (!files.length || micSink + '.monitor' === replyMonitor)
  throw new Error('Supply separate visitor mic sink, reply monitor and trimmed question WAV files');
const input = createInterface({ input: process.stdin, output: process.stdout });
async function measure(file) {
  const record = spawn(
    'parec',
    ['--device', replyMonitor, '--raw', '--format=s16le', '--rate=16000', '--channels=1', '--latency-msec=20'],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const stopped = once(record, 'close').catch(() => undefined);
  let end, first, last;
  record.stdout.on('data', (data) => {
    if (!end) return;
    for (let i = 0; i + 1 < data.length; i += 2) {
      if (Math.abs(data.readInt16LE(i)) < 520) continue;
      last = performance.now();
      first ??= last;
      break;
    }
  });
  try {
    const play = spawn('paplay', ['--device', micSink, '--', file], {
      stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 60000,
    });
    const [code] = await once(play, 'close');
    if (code !== 0) throw new Error('Question playback failed');
    end = performance.now();
    while (performance.now() - end < 30000) {
      if (!record.pid || record.exitCode !== null || record.signalCode !== null)
        throw new Error('Reply monitor stopped');
      if (last && performance.now() - last > 1800) return Math.round(first - end);
      await delay(100);
    }
    return first ? Math.round(first - end) : 'timeout';
  } finally {
    if (record.pid) record.kill('SIGKILL');
    await stopped;
  }
}
try {
  const rows = files.map((_, i) => ({ question: i + 1 }));
  for (const mode of ['captions', 'stt.google', 'voice_runtime']) {
    await input.question(
      `Keep the visitor in this room. Set meetings.hearing to ${mode}, rejoin with the receptionist and press Enter after its greeting. `,
    );
    for (const [i, file] of files.entries()) {
      rows[i][mode] = await measure(file);
      console.log(mode, i + 1, rows[i][mode]);
    }
  }
  console.log('Milliseconds from question playback end to first sound');
  console.table(rows);
} finally {
  input.close();
}
