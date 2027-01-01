import { chromium } from 'playwright-core';
import { expect, it, vi } from 'vitest';
import { profileAccount } from '../../src/adapters/channel/meet-browser/account.js';
import { findChromium } from './meet-browser/chromium.js';

const email = 'desk@example.invalid';
// Reduced offline reconstructions of the operator's chooser and field observations.
// No account HTML, cookies, images or captured credentials are kept.
const fixtures = {
  chooser: `Choose an account<button data-identifier="${email}" onclick="location.href='/password'">Desk</button>`,
  identifier: `<input id="identifierId"><button id="identifierNext" onclick="if(identifierId.value==='${email}')location.href='/password'">Next</button>`,
  password: `<span id="displayIdentifier">${email}</span><input type="password" name="Passwd"><button id="passwordNext" onclick="if(document.querySelector('input').value)location.href='https://myaccount.google.com/'">Next</button>`,
  // As the page is since 28 Dec 2026: the address stands there without any mark (PANT-3749).
  unmarked: `<div><div>${email}</div></div><input type="password" name="Passwd"><button id="passwordNext" onclick="if(document.querySelector('input').value)location.href='https://myaccount.google.com/'">Next</button>`,
  two: `<div>${email}</div><div>other@example.invalid</div><input type="password" name="Passwd">`,
  // As the real page: its own links carry "Google Account" labels before the account button.
  success: `<a href="#" aria-label="Google Account settings">Home</a><button aria-label="Google Account: Desk  \n(${email})">Desk</button>`,
  wrong:
    '<a href="#" aria-label="Google Account settings">Home</a><button aria-label="Google Account: Other (other@example.invalid)">Other</button>',
  phone: 'Check your phone',
  code: 'Enter the code',
  captcha: 'I am not a robot',
  verify: "Verify it's you",
};

it('reads the sign-in state from reduced account pages, types and clicks nothing, and never returns page data', async () => {
  const binary = findChromium();
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-gpu'],
    ...(binary ? { executablePath: binary } : {}),
  });
  try {
    let start: keyof typeof fixtures | 'signed_in' = 'identifier';
    const observed: unknown[] = [];
    const asked: string[] = [];
    const open = vi.fn(async () => ({
      close: async () => {},
      async newPage() {
        const page = await browser.newPage();
        page.on('console', (msg) => observed.push(msg.text()));
        await page.route('**/*', (route) => {
          const url = new URL(route.request().url());
          asked.push(`${url.hostname}${url.pathname}`);
          if (start === 'wrong' && url.hostname === 'accounts.google.com')
            return route.fulfill({ status: 302, headers: { location: 'https://myaccount.google.com/' } });
          // A signed-in profile is sent on to the account page.
          if (start === 'signed_in' && url.hostname === 'accounts.google.com')
            return route.fulfill({
              contentType: 'text/html',
              body: "<script>location.href='https://myaccount.google.com/'</script>",
            });
          const key =
            start === 'wrong'
              ? 'wrong'
              : url.hostname === 'myaccount.google.com'
                ? 'success'
                : url.pathname === '/password'
                  ? 'password'
                  : start === 'signed_in'
                    ? 'success'
                    : start;
          return route.fulfill({ contentType: 'text/html', body: fixtures[key] });
        });
        return page;
      },
    }));
    const check = profileAccount('one', email, open);
    const first = await check(false);
    expect(first.status).toBe('signed_out');
    expect(await check(false)).toEqual(first);
    expect(open).toHaveBeenCalledTimes(1);
    const now = vi.spyOn(Date, 'now').mockReturnValueOnce(Date.parse(first.checked_at) + 6 * 3600000);
    await check(false);
    now.mockRestore();
    expect(open).toHaveBeenCalledTimes(2);
    // D257: wherever Google asks who it is or for a password, the answer is "signed out". Nothing is entered,
    // so no page ever moves on to the next step.
    for (const entry of ['identifier', 'chooser', 'password', 'unmarked'] as const) {
      start = entry;
      const result = await check(true);
      observed.push(result);
      expect(result.status).toBe('signed_out');
    }
    expect(asked.filter((one) => one.endsWith('/password') || one.startsWith('myaccount.'))).toEqual([]);
    start = 'signed_in';
    const inside = await check(true);
    expect(inside.status).toBe('signed_in');
    expect(await check(false)).toEqual(inside);
    for (const kind of ['code', 'phone', 'captcha', 'verify'] as const) {
      start = kind;
      const result = await check(true);
      expect(result).toMatchObject({ status: 'challenge', challenge: `challenge:${kind}` });
      observed.push(result);
    }
    // A password page for another address, or one that shows two, is not ours to judge.
    start = 'password';
    expect((await profileAccount('one', 'other@example.invalid', open)(false)).status).toBe('unknown');
    start = 'two';
    expect((await profileAccount('one', email, open)(false)).status).toBe('unknown');
    start = 'wrong';
    expect((await profileAccount('two', email, open)(true)).status).toBe('unknown');
    expect(JSON.stringify(observed)).not.toContain(email);
  } finally {
    await browser.close();
  }
});

it('has no way to be handed a password', () => {
  // The factory takes the profile folder, the expected address and a way to open the browser: nothing else.
  expect(profileAccount.length).toBe(3);
});
