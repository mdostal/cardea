// A Windows access host for tests on Linux (PANT-3727): whoami, Get-Acl and icacls answered from memory.
import type { AccessHost, CommandResult } from '../../src/home/access.js';

/** A made-up user SID in the shape Windows gives a local account. */
export const USER_SID = 'S-1-5-21-1000000001-1000000002-1000000003-1001';
export const OTHER_SID = 'S-1-5-21-1000000001-1000000002-1000000003-1002';

/** The access list icacls leaves on a private file: the user, SYSTEM and Administrators, inheritance off. */
export const PRIVATE_SDDL = `O:${USER_SID}G:${USER_SID}D:P(A;;FA;;;${USER_SID})(A;;FA;;;SY)(A;;FA;;;BA)`;

export interface FakeAccess extends AccessHost {
  /** The SDDL a path reports; paths not set report `PRIVATE_SDDL`. */
  sddl: Map<string, string>;
  /** Every icacls call, in order. */
  icaclsCalls: string[][];
  /** How many times the access lists were read. */
  reads: number;
}

export function fakeAccess(
  opts: {
    sddl?: Record<string, string>;
    icacls?: (args: readonly string[]) => CommandResult;
    readSddl?: (paths: readonly string[]) => string[];
    sid?: () => string;
  } = {},
): FakeAccess {
  const host: FakeAccess = {
    platform: 'win32',
    sddl: new Map(Object.entries(opts.sddl ?? {})),
    icaclsCalls: [],
    reads: 0,
    currentUserSid: opts.sid ?? (() => USER_SID),
    readSddl(paths) {
      host.reads++;
      if (opts.readSddl !== undefined) return opts.readSddl(paths);
      return paths.map((path) => host.sddl.get(path) ?? PRIVATE_SDDL);
    },
    icacls(args) {
      host.icaclsCalls.push([...args]);
      return opts.icacls?.(args) ?? { status: 0, output: 'Successfully processed 1 files' };
    },
  };
  return host;
}
