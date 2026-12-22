// A terminal grant cannot pair a device, and a pairing code cannot open a sign-in view.
import { createHash, randomBytes } from 'node:crypto';
import { readPrivateFile, withHomeLock, writePrivateFile } from '../../home/private-file.js';
import type { HomePath } from '../../home/resolve.js';

const file = 'ui-joiner-approval.json';
const digest = (code: string) => createHash('sha256').update(code).digest('hex');

export function approveView(home: HomePath, slug: string) {
  const code = randomBytes(16).toString('hex');
  withHomeLock(home, file, () =>
    writePrivateFile(home, file, JSON.stringify({ slug, hash: digest(code), expires: Date.now() + 300_000 })),
  );
  return code;
}

export function consumeViewApproval(home: HomePath, slug: string, code: string) {
  return withHomeLock(home, file, () => {
    const grant = JSON.parse(readPrivateFile(home, file) ?? '{}');
    if (grant.slug !== slug || grant.hash !== digest(code) || !(Date.now() < grant.expires)) return false;
    writePrivateFile(home, file, '{}');
    return true;
  });
}
