// The setup path a person takes in the browser (PANT-3399), shared by the demo check
// (`demo.spec.ts`) and the video recorder (`record-videos.ts`): type the assistant and business names,
// take the suggested answers, review and create. Placeholder values only.
import type { Page } from 'playwright-core';

export const EXAMPLE = {
  brand: 'Example Studio',
  assistant: 'Nora',
};

/** What is typed, by the start of the field's label; every other field keeps what it offers. */
const TYPED: [RegExp, keyof typeof EXAMPLE][] = [
  [/^Assistant's name/, 'assistant'],
  [/^Business or personal name/, 'brand'],
];

export interface WalkOptions {
  /** A pause after each typed value and step, so a recording can be followed. */
  pauseMs?: number;
  /** Called with each step's title as it opens. */
  onStep?(title: string): void;
}

/** Walks the wizard from its first step to the receptionist being created; returns the step titles. */
export async function walkSetup(page: Page, options: WalkOptions = {}): Promise<string[]> {
  const pause = () => page.waitForTimeout(options.pauseMs ?? 0);
  const form = page.locator('form.step-form');
  const create = page.getByRole('button', { name: 'Create' });
  const titles: string[] = [];
  for (let turn = 0; turn < 60; turn += 1) {
    await Promise.race([form.waitFor(), create.waitFor()]);
    if (await create.isVisible()) {
      await pause();
      await create.click();
      await page.locator('#finished-title').waitFor();
      await pause();
      return titles;
    }
    const title = (await page.locator('#step-title').textContent()) ?? '';
    titles.push(title);
    options.onStep?.(title);
    for (const [label, key] of TYPED) {
      const box = form.getByLabel(label);
      if ((await box.count()) === 1 && (await box.inputValue()) === '') {
        await box.pressSequentially(EXAMPLE[key], { delay: options.pauseMs ? 40 : 0 });
        await pause();
      }
    }
    // The short name is filled in from the name by the wizard; wait for it before going on.
    const slug = form.getByLabel(/^Short name/);
    if ((await slug.count()) === 1)
      await page.waitForFunction(() => {
        const box = [...document.querySelectorAll('label')].find((l) => l.textContent?.startsWith('Short name'));
        const input = box?.htmlFor ? (document.getElementById(box.htmlFor) as HTMLInputElement | null) : null;
        return input !== null && input.value !== '';
      });
    await pause();
    // Two steps can share a title (Character asks first whether to set one up), so the whole form tells them apart.
    const before = await form.textContent();
    await form.locator('button[type=submit]').first().click();
    await page.waitForFunction((text) => {
      const now = document.querySelector<HTMLElement>('form.step-form');
      return now === null || now.textContent !== text;
    }, before);
  }
  throw new Error(`setup did not reach the review; steps: ${titles.join(', ')}`);
}

/** Enters the model's key on the finished screen and waits until the model answered. */
export async function giveKey(page: Page, key: string, options: WalkOptions = {}): Promise<void> {
  const form = page.locator('form.model-key');
  const box = form.locator('input[type=password]').first();
  await box.waitFor();
  await box.scrollIntoViewIfNeeded();
  await page.waitForTimeout(options.pauseMs ?? 0);
  // Playwright's own error would name the value it typed, so it is not passed on.
  await box.fill(key).catch(() => {
    throw new Error('the key could not be typed');
  });
  await page.waitForTimeout(options.pauseMs ?? 0);
  await form.getByRole('button', { name: 'Save and check' }).click();
  // The form goes once the model answered.
  await form.waitFor({ state: 'detached', timeout: 60_000 });
}

/**
 * Starts a typed talk on the finished screen's first call card (PANT-3518), says each line and returns what came
 * back. Voice is the card's large button; the walk types, so it uses the small "Talk by typing" link.
 */
export async function tryIt(page: Page, lines: string[], options: WalkOptions = {}): Promise<string[]> {
  const card = page.locator('article.call-card').first();
  await card.getByRole('button', { name: 'Talk by typing' }).click();
  const replies = 'article.call-card ol.transcript > li.cardea .said';
  const said = page.locator(replies);
  await said.first().waitFor();
  for (const line of lines) {
    const before = await said.count();
    await page.waitForTimeout(options.pauseMs ?? 0);
    await card.locator('#talk-text').pressSequentially(line, { delay: options.pauseMs ? 40 : 0 });
    await card.getByRole('button', { name: 'Say' }).click();
    await page.waitForFunction(
      ([selector, count]) => document.querySelectorAll(selector as string).length > (count as number),
      [replies, before] as const,
    );
  }
  await page.waitForTimeout(options.pauseMs ?? 0);
  return said.allTextContents();
}
