// Private files on Windows, checked by who may open them (PANT-3727). Every Windows command is injected,
// so these run on Linux with no network and no Windows machine.
import { closeSync, constants, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkAccess,
  defaultAccessHost,
  icaclsFix,
  makePrivate,
  openNoFollow,
  sddlVerdict,
  windowsTool,
} from '../../src/home/access.js';
import { mkdirPrivate } from '../../src/home/guards.js';
import { fakeAccess, OTHER_SID, PRIVATE_SDDL, USER_SID } from '../support/fake-access.js';

const scratch = () => mkdtempSync(join(tmpdir(), 'access-'));
const owned = (dacl: string, owner = USER_SID) => `O:${owner}G:${owner}D:${dacl}`;

describe('sddlVerdict', () => {
  it('passes a list that lets in only the user, SYSTEM and Administrators', () => {
    expect(sddlVerdict(PRIVATE_SDDL, USER_SID, { requireOwner: true })).toEqual({ ok: true });
    // The default of a per-user folder under %LOCALAPPDATA%: inherited, with container flags.
    const inherited = owned(`AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER_SID})`, 'BA');
    expect(sddlVerdict(inherited, USER_SID)).toEqual({ ok: true });
    // A deny entry takes access away, so it never makes a list less private.
    expect(sddlVerdict(owned(`P(D;;FA;;;WD)(A;;FA;;;${USER_SID})`), USER_SID)).toEqual({ ok: true });
    // An inherit-only entry applies to what is created inside, not to the object itself.
    expect(sddlVerdict(owned(`P(A;;FA;;;${USER_SID})(A;OICIIO;GA;;;CO)`), USER_SID)).toEqual({ ok: true });
  });

  it('refuses a list that lets anyone else in, naming who', () => {
    expect(sddlVerdict(owned(`P(A;;FA;;;${USER_SID})(A;;FR;;;WD)`), USER_SID)).toEqual({
      ok: false,
      why: 'Everyone may open it',
    });
    expect(sddlVerdict(owned(`P(A;;FA;;;${USER_SID})(A;OICIID;0x1200a9;;;BU)`), USER_SID)).toEqual({
      ok: false,
      why: 'Users may open it',
    });
    expect(sddlVerdict(owned(`P(A;;FA;;;${USER_SID})(A;;FA;;;${OTHER_SID})`), USER_SID)).toEqual({
      ok: false,
      why: `${OTHER_SID} may open it`,
    });
  });

  it('refuses a missing, NULL or unknown list, and another owner when the owner is required', () => {
    expect(sddlVerdict(`O:${USER_SID}G:${USER_SID}`, USER_SID)).toEqual({
      ok: false,
      why: 'it has no access list, so anyone may open it',
    });
    expect(sddlVerdict(owned('NO_ACCESS_CONTROL'), USER_SID)).toEqual({
      ok: false,
      why: 'its access list is empty (NULL), so anyone may open it',
    });
    expect(sddlVerdict(owned(`P(AU;SA;FA;;;${USER_SID})`), USER_SID)).toEqual({
      ok: false,
      why: 'its access list has an entry Cardea does not know (AU)',
    });
    const theirs = owned(`P(A;;FA;;;${USER_SID})`, OTHER_SID);
    expect(sddlVerdict(theirs, USER_SID)).toEqual({ ok: true });
    expect(sddlVerdict(theirs, USER_SID, { requireOwner: true })).toEqual({
      ok: false,
      why: `it is owned by ${OTHER_SID}, not by the current user (${USER_SID})`,
    });
    expect(sddlVerdict(`D:P(A;;FA;;;${USER_SID})`, USER_SID, { requireOwner: true })).toEqual({
      ok: false,
      why: 'Windows did not report its owner',
    });
  });
});

describe('checkAccess and makePrivate', () => {
  it('reads every list in one call and returns a verdict per path', () => {
    const host = fakeAccess({ sddl: { b: owned(`P(A;;FA;;;${USER_SID})(A;;FR;;;AU)`) } });
    expect(checkAccess(['a', 'b'], host)).toEqual([
      { ok: true },
      { ok: false, why: 'Authenticated Users may open it' },
    ]);
    expect(host.reads).toBe(1);
    expect(checkAccess([], host)).toEqual([]);
    expect(host.reads).toBe(1);
  });

  it('gives a new path the private list with icacls, then reads it back', () => {
    const host = fakeAccess();
    makePrivate('C:\\Users\\a\\AppData\\Local\\Cardea', 'directory', host);
    makePrivate('C:\\Users\\a\\AppData\\Local\\Cardea\\secrets.env', 'file', host);
    expect(host.icaclsCalls).toEqual([
      [
        'C:\\Users\\a\\AppData\\Local\\Cardea',
        '/inheritance:r',
        '/grant:r',
        `*${USER_SID}:(OI)(CI)F`,
        '*S-1-5-18:(OI)(CI)F',
        '*S-1-5-32-544:(OI)(CI)F',
        '/q',
      ],
      [
        'C:\\Users\\a\\AppData\\Local\\Cardea\\secrets.env',
        '/inheritance:r',
        '/grant:r',
        `*${USER_SID}:F`,
        '*S-1-5-18:F',
        '*S-1-5-32-544:F',
        '/q',
      ],
    ]);
    expect(host.reads).toBe(2);
    expect(icaclsFix('C:\\h', USER_SID, 'file')).toBe(
      `icacls "C:\\h" /inheritance:r /grant:r *${USER_SID}:F *S-1-5-18:F *S-1-5-32-544:F`,
    );
  });

  it('throws a plain message when icacls fails or the list is still open', () => {
    const refused = fakeAccess({ icacls: () => ({ status: 5, output: 'Access is denied.' }) });
    expect(() => makePrivate('C:\\h', 'directory', refused)).toThrow(
      'Windows refused to make C:\\h private to this user (icacls: Access is denied.).',
    );
    const missing = fakeAccess({ icacls: () => ({ status: null, output: 'spawn icacls.exe ENOENT' }) });
    expect(() => makePrivate('C:\\h', 'directory', missing)).toThrow(/icacls: spawn icacls.exe ENOENT/);
    const stillOpen = fakeAccess({ sddl: { 'C:\\h': owned(`P(A;;FA;;;${USER_SID})(A;;FA;;;WD)`) } });
    expect(() => makePrivate('C:\\h', 'directory', stillOpen)).toThrow(
      'C:\\h is still not private after icacls: Everyone may open it.',
    );
    const noSid = fakeAccess({
      sid: () => {
        throw new Error('Windows did not say which user Cardea runs as');
      },
    });
    expect(() => makePrivate('C:\\h', 'directory', noSid)).toThrow(/did not say which user/);
  });

  it('does nothing on Linux and macOS, where the mode already makes it private', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const host = { ...fakeAccess(), platform };
      makePrivate('/nowhere', 'directory', host);
      expect(host.icaclsCalls).toEqual([]);
    }
    // The default host on this machine is not Windows, so mkdirPrivate keeps its plain 0700.
    expect(defaultAccessHost().platform).toBe(process.platform);
    const dir = join(scratch(), 'home');
    mkdirPrivate(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('mkdirPrivate on Windows locks the first directory it creates, which the rest inherit', () => {
    const root = scratch();
    const host = fakeAccess();
    mkdirPrivate(join(root, 'a', 'b', 'c'), host);
    expect(host.icaclsCalls.map((args) => args[0])).toEqual([join(root, 'a')]);
    // An existing directory is left as it is.
    mkdirPrivate(join(root, 'a', 'b'), host);
    expect(host.icaclsCalls).toHaveLength(1);
  });

  it('runs Windows programs from the system folder, never from PATH', () => {
    expect(windowsTool('icacls.exe', { SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\icacls.exe');
    expect(windowsTool('powershell.exe', { SystemRoot: 'D:\\Win' })).toBe(
      'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(windowsTool('whoami.exe', {})).toBe('C:\\Windows\\System32\\whoami.exe');
  });
});

describe('openNoFollow', () => {
  it('refuses a link with lstat where the system has no O_NOFOLLOW', () => {
    const dir = scratch();
    const real = join(dir, 'real');
    writeFileSync(real, 'text');
    const link = join(dir, 'link');
    symlinkSync(real, link);
    expect(() => openNoFollow(link, constants.O_RDONLY, undefined, undefined)).toThrow(
      expect.objectContaining({ code: 'ELOOP' }),
    );
    // The same error as the real flag gives, so callers handle both alike.
    expect(() => openNoFollow(link, constants.O_RDONLY)).toThrow(expect.objectContaining({ code: 'ELOOP' }));
    // A real file opens, and a new one is created.
    closeSync(openNoFollow(real, constants.O_RDONLY, undefined, undefined));
    const fresh = join(dir, 'fresh');
    closeSync(openNoFollow(fresh, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600, undefined));
    expect(readFileSync(fresh, 'utf8')).toBe('');
  });
});
