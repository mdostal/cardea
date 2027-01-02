import type { Page } from 'playwright-core';
import type { AccountStatus } from '../../../meetings/account.js';
import type { MeetBrowser } from './google-meet.js';

type Result = Omit<AccountStatus, 'checked_at'>;
const unknown = { status: 'unknown' } as const;

// Browser-only globals for the serialized page callback.
interface Field {
  dataset: Record<string, string>;
  textContent: string;
  getAttribute(name: string): string | null;
  childElementCount: number;
  getClientRects(): { length: number };
}
declare const document: {
  body: { innerText: string };
  querySelectorAll(selector: string): Field[];
};
declare const location: { origin: string; pathname: string };

// Runs in the main frame. Return categories only, never page contents, URLs or images.
export function inspectAccount(expected: string) {
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll(selector)).filter((el) => el.getClientRects().length);
  if (location.origin === 'https://myaccount.google.com') {
    // The page also labels its own links "Google Account settings"; only the account button names an address.
    const labels = visible('[aria-label*="Google Account"]')
      .map((el) => (el.getAttribute('aria-label') ?? '').trim().toLowerCase())
      .filter((label) => /\([^()\s]+@[^()\s]+\)$/.test(label));
    return labels.some((label) => label.endsWith(`(${expected})`)) ? 'success' : labels.length ? 'wrong' : 'loading';
  }
  if (location.origin !== 'https://accounts.google.com') return 'wrong';
  // biome-ignore lint/performance/useDomNodeTextContent: hidden text of the challenge does not count.
  const text = document.body.innerText;
  if (/captcha|not a robot/i.test(text) || visible('iframe[src*="recaptcha"],#captchaimg').length) return 'captcha';
  if (/check your phone|tap yes|notification sent/i.test(text)) return 'phone';
  if (/enter (?:a |the )?code|verification code/i.test(text) || visible('input[autocomplete="one-time-code"]').length)
    return 'code';
  if (/verify it.s you|2-step verification|passkey/i.test(text) || /\/challenge\/(?!pwd)/.test(location.pathname))
    return 'verify';
  if (visible('input[name=Passwd][type=password]').length) {
    // Google no longer marks the address it asks a password for (PANT-3749): then every address shown must be ours.
    const marked = visible('#displayIdentifier,[data-email]')[0];
    const shown = marked
      ? [marked.dataset.email ?? marked.textContent]
      : visible('body *').flatMap((el) => (el.childElementCount === 0 ? [el.textContent] : []));
    const addresses = shown.map((one) => one.trim().toLowerCase()).filter((one) => /^[^@\s]+@[^@\s]+$/.test(one));
    return addresses.length > 0 && addresses.every((one) => one === expected) ? 'password' : 'wrong';
  }
  if (visible('#identifierId').length) return 'identifier';
  if (/choose an account/i.test(text)) return 'chooser';
  return 'loading';
}

/**
 * Reads whether the profile is signed in to `expected`. It opens Google's account page and looks; it types
 * nothing and clicks nothing. A profile is signed in by a person (D257): in its own Chrome window, or through
 * the sign-in view on a server.
 */
export async function readAccount(page: Page, expected: string): Promise<Result> {
  try {
    await page.goto(
      'https://accounts.google.com/ServiceLogin?hl=en&continue=https%3A%2F%2Fmyaccount.google.com%2F%3Fhl%3Den',
      { waitUntil: 'domcontentloaded', timeout: 15000 },
    );
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      const step = await page.evaluate(inspectAccount, expected).catch(() => 'loading' as const);
      if (step === 'success') return { status: 'signed_in' };
      if (step === 'wrong') return unknown;
      if (step === 'captcha' || step === 'phone' || step === 'code' || step === 'verify')
        return { status: 'challenge', challenge: `challenge:${step}` };
      // Google asks who it is, or for a password: nobody is signed in on this profile.
      if (step !== 'loading') return { status: 'signed_out' };
      await page.waitForTimeout(200);
    }
  } catch {
    /* Driver diagnostics may contain page contents. */
  }
  return unknown;
}

const cache = new Map<string, { account: string; result: AccountStatus }>();
const ttl = 6 * 60 * 60 * 1000;

export function profileAccount(dir: string, account: string | undefined, open: () => Promise<MeetBrowser>) {
  /** `fresh` looks again now; otherwise an answer of the last six hours is given. */
  async function check(fresh: boolean, current?: MeetBrowser): Promise<AccountStatus> {
    const cached = cache.get(dir);
    if (!fresh && account && cached?.account === account && Date.now() - Date.parse(cached.result.checked_at) < ttl)
      return cached.result;
    cache.delete(dir);
    let result: Result = unknown;
    let browser = current;
    try {
      if (account) {
        browser ??= await open();
        const tab = await browser.newPage();
        try {
          result = await readAccount(tab, account);
        } finally {
          if (current) await tab.goto('about:blank');
          else await tab.close();
        }
      }
    } catch {
      result = unknown;
    } finally {
      if (!current) await browser?.close().catch(() => {});
    }
    const answer = { ...result, checked_at: new Date().toISOString() };
    if (account && result.status !== 'unknown') cache.set(dir, { account, result: answer });
    return answer;
  }
  return check;
}
