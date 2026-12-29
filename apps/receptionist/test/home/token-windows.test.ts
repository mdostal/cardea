// The curl header file on Windows (PANT-3727): made private with icacls before the token is in it, and an
// existing file is Cardea's own only when its access list and owner say so. Windows is injected.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { writeHeaderFile } from '../../src/home/token.js';
import { fakeAccess, OTHER_SID, USER_SID } from '../support/fake-access.js';

const TOKEN = Secret.of('placeholder-token-abc123');
const LINE = 'Authorization: Bearer placeholder-token-abc123\n';
const scratch = () => mkdtempSync(join(tmpdir(), 'token-win-'));

describe('writeHeaderFile on Windows', () => {
  it('makes a new file private with icacls before writing the token', () => {
    const path = join(scratch(), 'cardea.header');
    const access = fakeAccess();
    writeHeaderFile(path, TOKEN, access);
    expect(readFileSync(path, 'utf8')).toBe(LINE);
    expect(access.icaclsCalls.map((args) => args[0])).toEqual([path]);
  });

  it('removes the new file, token unwritten, when icacls fails', () => {
    const path = join(scratch(), 'cardea.header');
    const access = fakeAccess({ icacls: () => ({ status: 5, output: 'Access is denied.' }) });
    expect(() => writeHeaderFile(path, TOKEN, access)).toThrow(/Windows refused to make .* private/);
    expect(() => readFileSync(path)).toThrow(/ENOENT/);
  });

  it('replaces its own earlier file, judged by access list, not mode', () => {
    const path = join(scratch(), 'cardea.header');
    writeFileSync(path, 'Authorization: Bearer old\n');
    chmodSync(path, 0o666);
    writeHeaderFile(path, TOKEN, fakeAccess());
    expect(readFileSync(path, 'utf8')).toBe(LINE);
  });

  it('leaves a file alone that someone else owns, others may open, or Windows cannot report', () => {
    const dir = scratch();
    const cases = [
      fakeAccess({ sddl: { [join(dir, 'a')]: `O:${OTHER_SID}D:P(A;;FA;;;${USER_SID})` } }),
      fakeAccess({ sddl: { [join(dir, 'b')]: `O:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FR;;;WD)` } }),
      fakeAccess({
        readSddl: () => {
          throw new Error('no answer');
        },
      }),
    ];
    for (const [i, access] of cases.entries()) {
      const path = join(dir, 'abc'[i] as string);
      writeFileSync(path, 'Authorization: Bearer old\n', { mode: 0o600 });
      expect(() => writeHeaderFile(path, TOKEN, access)).toThrow(/a file Cardea did not write is already there/);
      expect(readFileSync(path, 'utf8')).toBe('Authorization: Bearer old\n');
    }
  });
});
