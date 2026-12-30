import type { Page } from 'playwright-core';
import { onTestFailed } from 'vitest';

/**
 * A page that waited in vain says only what never came. This prints what the browser said and what stood there, for a
 * failure that does not come back when the run is repeated. Call it inside the test, right after the page is opened.
 */
export function sayWhy(page: Page): void {
  const seen: string[] = [];
  const started = Date.now();
  const note = (text: string) => {
    seen.push(`${((Date.now() - started) / 1000).toFixed(1)} s ${text.slice(0, 300)}`);
    if (seen.length > 60) seen.shift();
  };
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') note(`${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => note(`page error: ${error.message}`));
  page.on('crash', () => note('the page crashed'));
  page.on('requestfailed', (request) => note(`no answer: ${request.url()} ${request.failure()?.errorText ?? ''}`));
  page.on('response', (response) => {
    if (response.status() >= 400) note(`${response.status()}: ${response.url()}`);
  });
  onTestFailed(async () => {
    const shown = await page
      .locator('body')
      .innerText({ timeout: 5_000 })
      .catch((error: Error) => `not to be read: ${error.message}`);
    const faces = await page
      .locator('.character-panel')
      .evaluateAll((panels) => panels.map((panel) => panel.outerHTML.slice(0, 500)))
      .catch(() => []);
    console.error(['What the browser said:', ...seen, 'What stood there:', shown.slice(0, 2_000), ...faces].join('\n'));
  });
}
