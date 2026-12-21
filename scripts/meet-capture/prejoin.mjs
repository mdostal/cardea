import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFixture } from './rules.mjs';

const permissionWarning = 'mic-permission-needed';
const controls = new Map([
  [permissionWarning, 'Microphone: Permission needed'],
  ['join-now', 'Join now'],
  ['join-now-without-camera', 'Join now without camera'],
  ['ask-to-join', 'Ask to join'],
  ['continue-without-mic-and-camera', 'Continue without mic and camera'],
]);

export async function capturePrejoin(page, room, id) {
  const label = controls.get(id);
  if (!label || !/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(room))
    throw new Error('Invalid capture');
  await page.goto(room, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const target =
    id === permissionWarning
      ? page.getByText(label, { exact: true })
      : page.getByRole('button', { name: label, exact: true });
  await target.filter({ visible: true }).first().waitFor({ timeout: 15000 });
  // Check the current document in the same evaluation as reduction, including after redirects.
  const script = readFileSync(new URL('./capture.js', import.meta.url), 'utf8');
  const html = await page.evaluate(`(() => {
    if (location.origin + location.pathname !== ${JSON.stringify(room)}) return null;
    ${script}
    return window.cardeaCapture(${JSON.stringify(id)}, {download:false}).html;
  })()`);
  if (typeof html !== 'string' || !html.includes(label) || checkFixture(html, { id, dir: 'recorded' }).length)
    throw new Error('Capture rejected');
  return html;
}

async function run() {
  const [dir, id] = process.argv.slice(2);
  const { CARDEA_CAPTURE_ACCOUNT: account, CARDEA_CAPTURE_ROOM: room } = process.env;
  if (!account || !room || !controls.has(id) || !dir?.endsWith('/adapters/channel.meet-browser')) throw new Error();
  const { profileReady } = await import('../../apps/receptionist/dist/adapters/channel/meet-browser/chrome.js');
  if (!profileReady(dir)) throw new Error();
  const { driveAccount } = await import('../../apps/receptionist/dist/adapters/channel/meet-browser/account.js');
  const { openAttachedChrome } = await import('../../apps/receptionist/dist/adapters/channel/meet-browser/attach.js');
  const { holdDisplay } = await import('../../apps/receptionist/dist/adapters/channel/meet-browser/display.js');
  const display = holdDisplay({ choice: 'auto', existingOk: false });
  try {
    const chrome = await openAttachedChrome(dir, display);
    try {
      const page = await chrome.newPage();
      if ((await driveAccount(page, account.trim().toLowerCase())).status !== 'signed_in') throw new Error();
      const html = await capturePrejoin(page, room, id);
      writeFileSync(join(process.cwd(), `${id}.html`), html, { flag: 'wx', mode: 0o600 });
    } finally {
      await chrome.close();
    }
  } finally {
    await display.release();
  }
}

if (import.meta.main) {
  run().catch(() => {
    console.error(
      'Meet capture failed. Check the built adapter, isolated signed-in profile, hidden seat, room and state.',
    );
    process.exitCode = 1;
  });
}
