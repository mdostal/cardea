// Local client of meetings.chat.live. Only the isolated Node process sees the header.
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { connectObserver } from '../apps/receptionist/dist/adapters/channel/meet-browser/attach.js';
import { observeTab } from '../apps/receptionist/dist/adapters/channel/meet-browser/observer.js';

async function run() {
  const [slug, id, dir, file] = process.argv.slice(2);
  if (!slug || !id || !dir || !file) throw new Error();
  const authorization = /^Authorization:\s*(Bearer \S+)$/i.exec(readFileSync(file, 'utf8').trim())?.[1];
  if (!authorization) throw new Error();
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  const browser = await connectObserver(dir);
  try {
    await observeTab(
      browser,
      stop.signal,
      async (room, messages) => {
        const response = await fetch('http://127.0.0.1:8752/api/v1/operations/meetings.chat.live', {
          method: 'POST',
          redirect: 'error',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify({ slug, id, panel: { room, messages } }),
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) throw new Error();
        const { data } = await response.json();
        console.log('Chat messages added', data.added);
      },
      () => delay(1000),
    );
  } finally {
    // For a CDP connection this drops our transport. Never send the Browser.close command.
    await browser.close();
  }
}
run().catch(() => {
  console.error(
    'Capture stopped. Check the Chrome profile, one open Meet tab, meeting id and local operator API access.',
  );
  process.exitCode = 1;
});
