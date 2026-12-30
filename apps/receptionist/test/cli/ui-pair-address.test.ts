// S12.11 (s12-phone-pairing, D92): with an operator address set, `cardea ui pair` at a terminal prints
// that address and a QR code of the address only. The phone opens the address and the operator types
// the code on its sign-in screen; the code is printed as text and is never in the QR payload.
import { describe, expect, it } from 'vitest';
import { phoneAddress } from '../../src/control/ui/phone-page.js';
import type { HomePath } from '../../src/home/resolve.js';
import { removeRunFile, writeRunFile } from '../../src/home/run-file.js';
import { addressQr } from '../../src/operations/interactive/ui-pair.js';
import { OPERATOR_PROVIDER_KEY, OPERATOR_URL_KEY } from '../../src/operator-address/port.js';
import { openSystemStore } from '../../src/store/system-store.js';
import { initialised, pair } from '../control/ui/support.js';

const ORIGIN = 'https://cardea-host.example.test';

async function setAddress(home: HomePath, provider: string, url: string): Promise<void> {
  const store = await openSystemStore(home);
  try {
    await store.setInstallSetting(OPERATOR_PROVIDER_KEY, provider, { surface: 'cli' });
    await store.setInstallSetting(OPERATOR_URL_KEY, url, { surface: 'cli' });
  } finally {
    await store.close();
  }
}

describe('S12.11 ui pair prints the operator address and its QR code', () => {
  it('prints the address and a QR code of the address only, never of the code', async () => {
    const home = await initialised();
    await setAddress(home, 'tailscale', ORIGIN);
    const { code, out } = await pair(home);
    const phone = phoneAddress(ORIGIN);
    expect(phone).toBe(`${ORIGIN}/ui/`);

    // The address is printed, with the code as text for the sign-in screen.
    expect(out).toContain(`On a phone, open ${phone}`);
    expect(out).toContain(code);

    // The printed QR is exactly the QR of the address: its payload is the address and nothing else.
    const qr = addressQr(phone);
    expect(out).toContain(qr);
    for (const payload of [code, `${phone}#${code}`, `${phone}?code=${code}`, `${phone} ${code}`]) {
      expect(out).not.toContain(addressQr(payload));
    }
    // The code is never on a QR line.
    const qrLines = qr.split('\n');
    expect(qrLines.some((line) => line.includes(code) || line.includes(code.replace('-', '')))).toBe(false);
  });

  it('is unchanged when no operator address is set', async () => {
    const home = await initialised();
    const { out } = await pair(home);
    expect(out).toMatch(/^Open http:\/\/[^ ]+\/ui\/ and sign in with this code:/);
    expect(out).not.toContain('On a phone');
    expect(out).not.toMatch(/[▀▄█]/);
  });

  it('an address set back to none prints nothing for a phone', async () => {
    const home = await initialised();
    await setAddress(home, 'none', '');
    const { out } = await pair(home);
    expect(out).not.toContain('On a phone');
  });
});

describe('PANT-4559 ui pair gives the address of the home it is asked for', () => {
  it('follows the service that runs from this home; without one it says that nothing answers', async () => {
    const home = await initialised();
    writeRunFile(home, { pid: process.pid, operatorUrl: 'http://127.0.0.1:8772' });
    const first = (await pair(home)).out;
    expect(first).toMatch(/^Open http:\/\/127\.0\.0\.1:8772\/ui\/ and sign in/);
    expect(first).not.toContain('not running');
    writeRunFile(home, { pid: process.pid, operatorUrl: 'http://0.0.0.0:8782' });
    expect((await pair(home)).out).toMatch(/^Open http:\/\/127\.0\.0\.1:8782\/ui\/ and sign in/);

    removeRunFile(home, process.pid);
    const none = (await pair(home)).out;
    expect(none).not.toContain(':8782');
    expect(none).toContain('This Cardea is not running');
  });
});
