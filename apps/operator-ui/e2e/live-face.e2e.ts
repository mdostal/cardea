// A character's own 3D face, moving in the app (PANT-3421), against the real service and in a real browser: the
// model comes from the operator listener under the app's own content rules, every state changes the picture, and
// on Talk by voice the mouth moves with the voice the page plays and rests when it stops. The model is drawn on Talk
// only once 3D is chosen on the character's page (PANT-3429); until then Talk shows the still picture.
//
//   npm run build && CARDEA_UI_E2E_CHROMIUM=<chromium> npm run ui:e2e:service -w @cardea/operator-ui
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TalkLeg } from '../../receptionist/src/adapters/voice-runtime/livekit/phone.js';
import { pairingCode } from '../../receptionist/test/support/browser-session.js';
import { installCharacterWithModel } from '../../receptionist/test/support/character-with-model.js';
import { faceModelBytes } from '../../receptionist/test/support/face-model.js';
import { SLUG } from '../../receptionist/test/support/fake-providers.js';
import { type LivePhone, livePhone } from '../../receptionist/test/support/live-phone.js';
import { TALK_BY_VOICE, VOICE_LISTENING } from '../src/screens/Talk';
import { sayWhy } from './say-why';

/** The large call button: "Call <name>" once the assistant's name is known (PANT-3518), else "Talk by voice". */
const CALL = new RegExp(`^(Call .+|${TALK_BY_VOICE})$`);

let say: ((pcm: Int16Array) => void) | undefined;
const leg = (): TalkLeg => ({
  session: Promise.resolve('local-face-e2e'),
  ended: new Promise<void>(() => {}),
  cancel: () => {},
  async join(agent) {
    say = agent;
    return async () => {};
  },
});

let browser: Browser;
let phone: LivePhone;
beforeAll(async () => {
  browser = await chromium.launch({
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    executablePath: process.env.CARDEA_UI_E2E_CHROMIUM || undefined,
  });
  phone = await livePhone({ talkVoice: { ready: [SLUG], leg } });
  installCharacterWithModel(phone.h.home, SLUG, faceModelBytes({ vrm: 1 }), 'vrm');
});
afterAll(async () => {
  await browser?.close();
  await phone?.close();
});

/** Reads the face as drawn, in the frame it is drawn in: a WebGL picture is gone once the page has shown it. */
const picture = (canvas: Locator) =>
  canvas.evaluate(
    (element) =>
      new Promise<number[]>((resolve) => {
        requestAnimationFrame(() => {
          const copy = document.createElement('canvas');
          copy.width = 48;
          copy.height = 48;
          const pen = copy.getContext('2d') as CanvasRenderingContext2D;
          pen.drawImage(element as HTMLCanvasElement, 0, 0, 48, 48);
          resolve([...pen.getImageData(0, 0, 48, 48).data]);
        });
      }),
  );
const difference = (a: number[], b: number[]) =>
  a.reduce((sum, value, i) => sum + Math.abs(value - (b[i] ?? 0)), 0) / a.length;

async function signIn(): Promise<{ page: Page; refused: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  sayWhy(page);
  page.setDefaultTimeout(30_000);
  const refused: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
  });
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/`);
  await page.getByLabel('Pairing code').fill(await pairingCode(phone.h.home));
  await page.getByRole('button', { name: 'Sign in' }).click();
  // A page opened before the sign-in is through would be the sign-in again.
  await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor({ state: 'detached' });
  return { page, refused };
}

it('draws the character’s own model, changes with the state, and speaks with the voice', async () => {
  const { page, refused } = await signIn();

  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/characters/${SLUG}`);
  const preview = page.locator('.moving-face .character-panel');
  await preview.locator('canvas[data-drawn="true"]').waitFor();
  expect(await preview.getAttribute('data-source')).toBe('face');
  const canvas = preview.locator('canvas');
  // Reduced motion holds the head still, so what differs between two pictures is the expression alone.
  // Wait past the 1.4 s opening smile (PANT-4681) so the baseline is neutral rest.
  await page.waitForTimeout(1700);
  const rest = await picture(canvas);
  expect(rest.some((value) => value > 0)).toBe(true);
  await page.getByRole('button', { name: 'Pleased' }).click();
  await page.waitForTimeout(700);
  expect(difference(rest, await picture(canvas))).toBeGreaterThan(0.05);

  // A new install draws every assistant as its picture: Talk shows the still, not the model.
  await page.getByRole('link', { name: 'Talk', exact: true }).click();
  const resting = page.locator('.talk-rest .character-panel');
  await resting.getByAltText('Face idle').waitFor();
  expect(await resting.getAttribute('data-face')).toBe('picture');
  expect(await resting.locator('canvas').count()).toBe(0);

  // 2D cannot be chosen, for this character has no layered art; 3D can, and Talk then draws the model.
  await page.goto(`${new URL(phone.operatorUrl).origin}/ui/characters/${SLUG}`);
  const faces = page.getByRole('region', { name: 'Face' });
  expect(await faces.getByRole('radio', { name: '2D' }).isDisabled()).toBe(true);
  await faces.getByText(/unavailable: the face has no layered 2D art/).waitFor();
  // The controlled radio changes only after the server saves the choice.
  const model = faces.getByRole('radio', { name: '3D' });
  await model.click();
  await expect.poll(() => model.isChecked()).toBe(true);
  await page.getByRole('link', { name: 'Talk', exact: true }).click();
  await page.locator('.talk-rest .character-panel canvas[data-drawn="true"]').waitFor();
  expect(await page.locator('.talk-rest .character-panel').getAttribute('data-face')).toBe('3d');

  await page.getByRole('button', { name: CALL }).click();
  await page.getByText(VOICE_LISTENING).waitFor();
  const face = page.locator('.character-panel canvas[data-drawn="true"]');
  await face.waitFor();
  // Wait past the 1.4 s opening smile (PANT-4681) so `closed` is neutral rest, matching after speech ends.
  await page.waitForTimeout(1700);
  const closed = await picture(face);

  // A buzz with a voice's pitch and overtones, in the 20 ms frames the voice worker sends.
  let t = 0;
  const speaking = setInterval(() => {
    const frame = new Int16Array(320);
    for (let i = 0; i < frame.length; i += 1, t += 1) {
      let sample = 0;
      for (let k = 1; k <= 20; k += 1) {
        const hz = 140 * k;
        const formants = 1 / (1 + ((hz - 750) / 130) ** 2) + 0.7 / (1 + ((hz - 1200) / 160) ** 2);
        sample += formants * Math.sin((2 * Math.PI * hz * t) / 16000);
      }
      frame[i] = Math.round(5000 * sample);
    }
    say?.(frame);
  }, 20);
  try {
    await expect.poll(async () => difference(closed, await picture(face)), { timeout: 15_000 }).toBeGreaterThan(0.05);
  } finally {
    clearInterval(speaking);
  }
  // The voice stops and the mouth goes back to rest.
  await expect.poll(async () => difference(closed, await picture(face)), { timeout: 15_000 }).toBeLessThan(0.03);

  expect(refused).toEqual([]);
  await page.context().close();
});
