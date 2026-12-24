// The setup path a person takes in the browser (PANT-3399), shared by the demo check
// (`demo.spec.ts`) and the video recorder (`record-videos.ts`): type the name, a line on what it
// is for and who is put through, answer no phone number for now, take every other answer as
// offered, review and create. The same walk runs on the demo and on the real wizard of
// `cardea setup browser`, so both show what a person sees. Placeholder values only.
import type { Page } from 'playwright-core';

export const EXAMPLE = {
  brand: 'Example Studio',
  blurb: 'Answers the phone for a small design studio',
  fit: 'existing clients; new project enquiries',
};

/** What is typed, by the start of the field's label; every other field keeps what it offers. */
const TYPED: [RegExp, keyof typeof EXAMPLE][] = [
  [/^Name callers hear/, 'brand'],
  [/^What it is for, in one line/, 'blurb'],
  [/^Who should be put through/, 'fit'],
];

/**
 * The choices made other than as offered, by field and option: the demo's script makes the same
 * (`SCRIPTED` in `apps/receptionist/test/demo/demo-script.test.ts`). No phone number, which needs a
 * carrier account.
 */
const CHOSEN: [string, string][] = [['reach.phone', 'not now']];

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
  const create = page.getByRole('button', { name: 'Create the receptionist' });
  const titles: string[] = [];
  for (let turn = 0; turn < 60; turn += 1) {
    await Promise.race([form.waitFor(), create.waitFor()]);
    if (await create.isVisible()) {
      await pause();
      await create.click();
      // "Your receptionist is ready", or "needs its keys" when the model chosen takes one.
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
    for (const [field, option] of CHOSEN) {
      const choice = form.locator(`fieldset[data-field="${field}"]`).getByRole('radio', { name: option, exact: true });
      if ((await choice.count()) === 1 && !(await choice.isChecked())) {
        await choice.check();
        await pause();
      }
    }
    // The short name is filled in from the name by the wizard; wait for it before going on.
    const slug = form.getByLabel(/^Short name for commands/);
    if ((await slug.count()) === 1)
      await page.waitForFunction(() => {
        const box = [...document.querySelectorAll('label')].find((l) =>
          l.textContent?.startsWith('Short name for commands'),
        );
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

/** Starts the try-it conversation on the finished screen, says each line and returns what came back. */
export async function tryIt(page: Page, lines: string[], options: WalkOptions = {}): Promise<string[]> {
  const section = page.locator('section.try-it');
  await section.getByRole('button', { name: 'Talk to the receptionist' }).click();
  const said = section.locator('ol.try-lines > li[data-kind="receptionist"]');
  await said.first().waitFor();
  for (const line of lines) {
    const before = await said.count();
    await page.waitForTimeout(options.pauseMs ?? 0);
    await section.locator('#try-text').pressSequentially(line, { delay: options.pauseMs ? 40 : 0 });
    await section.getByRole('button', { name: 'Say' }).click();
    await page.waitForFunction(
      ([selector, count]) => document.querySelectorAll(selector as string).length > (count as number),
      ['section.try-it ol.try-lines > li[data-kind="receptionist"]', before] as const,
    );
  }
  await page.waitForTimeout(options.pauseMs ?? 0);
  return said.allTextContents();
}
