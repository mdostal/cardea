// Picks an option of a closed <select> with keys only, the same way on macOS and Linux (PANT-3693).
//
// ArrowDown on a closed <select> changes the value on Linux, but Chromium on macOS opens the list there instead
// and leaves the value as it was. Typing the start of an option's label works on both: the select stays closed
// and moves to the first enabled option whose label starts with what was typed. Use this in every keyboard walk
// that picks from a <select>; never press ArrowDown on a closed one.
import type { Locator, Page } from 'playwright-core';
import { expect } from 'vitest';

/** Focus must already be on `select`. Types the label of the option with `value` and checks the value moved. */
export async function pickByTyping(page: Page, select: Locator, value: string): Promise<void> {
  const label = await select.evaluate((element, wanted) => {
    const option = [...(element as HTMLSelectElement).options].find((one) => one.value === wanted);
    return option === undefined ? undefined : option.label.trim();
  }, value);
  if (label === undefined || label === '') throw new Error(`${select} has no option ${value} with a label to type`);
  // The whole label, typed at once, falls inside the browser's type-ahead window, so options sharing a start
  // do not get in the way.
  await page.keyboard.type(label);
  await expect.poll(() => select.inputValue()).toBe(value);
}
