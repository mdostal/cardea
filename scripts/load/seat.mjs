// One meeting seat that reaches no network (PANT-2888, PANT-4297): Chrome with the Meet camera code of this build,
// which draws the character on a 1280x720 canvas at 15 frames a second, and a WebRTC loopback in the page, so the
// camera and the voice are encoded and decoded once. The Meet address is answered by a local stand-in page. Used by
// scripts/measure-seat.mjs, and run on its own by the load test: `node seat.mjs <folder> <chrome>` opens a hidden
// seat, says { ready: true } to its parent and closes when the parent is gone.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The stand-in for a Meet page: the camera and the voice go out over WebRTC and come back in. */
const STAND_IN = `<!doctype html><title>seat</title><video id="v" autoplay muted playsinline></video><script>
(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  const send = new RTCPeerConnection();
  const take = new RTCPeerConnection();
  send.onicecandidate = (e) => e.candidate && take.addIceCandidate(e.candidate);
  take.onicecandidate = (e) => e.candidate && send.addIceCandidate(e.candidate);
  take.ontrack = (e) => { document.getElementById('v').srcObject = e.streams[0]; };
  for (const track of stream.getTracks()) send.addTrack(track, stream);
  await send.setLocalDescription(await send.createOffer());
  await take.setRemoteDescription(send.localDescription);
  await take.setLocalDescription(await take.createAnswer());
  await send.setRemoteDescription(take.localDescription);
  const states = ['idle', 'listening', 'thinking', 'speaking'];
  let n = 0;
  setInterval(() => window.cardeaCamera && window.cardeaCamera.setState(states[n++ % states.length]), 3000);
  window.seatReady = true;
})();
</script>`;

/** Opens the seat in `dir` and lets it settle. `headless` is a proxy for a machine with no display. */
export async function openSeat({ dir, chrome, headless }) {
  const { chromium } = await import('playwright-core');
  const { installVoice } = await import('../../apps/receptionist/dist/adapters/channel/meet-browser/meet-page.js');
  const { launchOptions } = await import('../../apps/receptionist/dist/adapters/channel/meet-browser/chrome.js');
  const { defaultCharacterDir } = await import('../../apps/receptionist/dist/character/default.js');
  const idle = readFileSync(join(defaultCharacterDir(), 'idle.png')).toString('base64');
  const options = launchOptions(dir, chrome);
  if (headless) options.args.push('--headless=new', '--mute-audio');
  const context = await chromium.launchPersistentContext(join(dir, 'chrome'), options);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.route('https://meet.google.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: STAND_IN }),
    );
    await page.addInitScript(installVoice, {
      background: '#1f2933',
      states: { idle: `data:image/png;base64,${idle}` },
      displayName: 'Seat measurement',
    });
    await page.goto('https://meet.google.com/aaa-bbbb-ccc');
    await page.waitForFunction(() => window.seatReady === true, undefined, { timeout: 60_000 });
    // Let the encoder settle before anything is measured.
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  } catch (error) {
    await context.close();
    throw error;
  }
  return { close: () => context.close() };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dir, chrome] = process.argv.slice(2);
  let seat;
  process.on('disconnect', () => {
    const end = () => process.exit(0);
    if (seat) seat.close().then(end, end);
    else end();
  });
  seat = await openSeat({ dir, chrome, headless: true });
  process.send?.({ ready: true });
}
