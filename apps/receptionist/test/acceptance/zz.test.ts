import { appendFileSync } from 'node:fs';
import { it } from 'vitest';
import { A2A, channelsInstall, DISCORD, SLACK, slackAccount, TELEGRAM } from './channels-rig.js';

const log = (...a: unknown[]) =>
  appendFileSync('/pantheon/scratch/tmp/t.txt', `${performance.now() | 0} ${a.join(' ')}\n`);
it('x', async () => {
  log('begin');
  const c = await channelsInstall();
  log('up');
  for (const id of [SLACK, TELEGRAM, DISCORD, A2A]) {
    await c.connect(id);
    log(id);
  }
  for (const id of [SLACK, DISCORD, A2A]) {
    await c.serveGuests(id);
    log(id, 'guests');
  }
  try {
    log(await c.write(slackAccount(), 'Hello there'));
  } catch (e) {
    log(e);
  }
  log(JSON.stringify(c.platforms().slack.posts), JSON.stringify(await c.listed()));
  log(
    c.h
      .logged()
      .split('\n')
      .filter((l) => !l.includes('request completed'))
      .slice(-12)
      .join('\n'),
  );
  await c.close();
  log('down');
});
