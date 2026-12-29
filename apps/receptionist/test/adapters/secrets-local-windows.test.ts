// secrets.local on Windows (PANT-3727): a secrets file is private by its access list, not its mode, and a link is
// refused with lstat where the system has no O_NOFOLLOW. Windows is injected, so this runs on Linux.
import { chmodSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeSecretKey, parseSecretKey } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { createLocalSecretBackend, localSecretsPath } from '../../src/adapters/secrets-local.js';
import { fakeAccess, USER_SID } from '../support/fake-access.js';

const VALUE = 'placeholder-secret-value-1234';
const key = parseSecretKey('studio/secrets.local/PROBE');
const NAME = encodeSecretKey(key);
const freshHome = () => mkdtempSync(join(tmpdir(), 'cardea-secrets-win-'));
// Windows reports no O_NOFOLLOW; the backend must refuse links without it.
const windows = (access = fakeAccess()) => ({ access, noFollowFlag: undefined });

describe('secrets.local on Windows (PANT-3727)', () => {
  it('reads a file whose access list is private, whatever its mode, and checks the list once', async () => {
    const home = freshHome();
    writeFileSync(localSecretsPath(home), `${NAME}=${VALUE}\n`);
    chmodSync(localSecretsPath(home), 0o666);
    const access = fakeAccess();
    const backend = createLocalSecretBackend({ home, env: {}, ...windows(access) });
    expect(await backend.read(key)).toBe(VALUE);
    expect(await backend.read(key)).toBe(VALUE);
    // The second read found the same file unchanged, so it did not ask Windows again.
    expect(access.reads).toBe(1);
  });

  it('refuses a file anyone else may open, naming the icacls fix', async () => {
    const home = freshHome();
    const path = localSecretsPath(home);
    writeFileSync(path, `${NAME}=${VALUE}\n`, { mode: 0o600 });
    const access = fakeAccess({ sddl: { [path]: `O:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FR;;;WD)` } });
    await expect(createLocalSecretBackend({ home, env: {}, ...windows(access) }).read(key)).rejects.toThrow(
      `Refusing to read secrets from ${path}: Everyone may open it. ` +
        `Run \`icacls "${path}" /inheritance:r /grant:r *${USER_SID}:F *S-1-5-18:F *S-1-5-32-544:F\` and try again.`,
    );
  });

  it('refuses, never reads, when Windows cannot report who may open the file', async () => {
    const home = freshHome();
    writeFileSync(localSecretsPath(home), `${NAME}=${VALUE}\n`, { mode: 0o600 });
    const access = fakeAccess({
      readSddl: () => {
        throw new Error('Windows did not report who may open it (no answer)');
      },
    });
    await expect(createLocalSecretBackend({ home, env: {}, ...windows(access) }).read(key)).rejects.toThrow(
      /Refusing to read secrets from .*no answer/,
    );
  });

  it('checks a *_FILE secret the same way', async () => {
    const home = freshHome();
    const file = join(home, 'probe.txt');
    writeFileSync(file, 'from-file\n', { mode: 0o644 });
    const env = { [`${NAME}_FILE`]: file };
    expect(await createLocalSecretBackend({ home, env, ...windows() }).read(key)).toBe('from-file');
    const open = fakeAccess({ sddl: { [file]: `O:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FR;;;AU)` } });
    await expect(createLocalSecretBackend({ home, env, ...windows(open) }).read(key)).rejects.toThrow(
      /Authenticated Users may open it/,
    );
  });

  it('refuses a symlinked secrets.env with lstat where there is no O_NOFOLLOW', async () => {
    const home = freshHome();
    const elsewhere = join(freshHome(), 'real.env');
    writeFileSync(elsewhere, `${NAME}=${VALUE}\n`, { mode: 0o600 });
    symlinkSync(elsewhere, localSecretsPath(home));
    const access = fakeAccess();
    await expect(createLocalSecretBackend({ home, env: {}, ...windows(access) }).read(key)).rejects.toThrow(
      /it is a symlink/,
    );
    expect(access.reads).toBe(0);
  });
});
