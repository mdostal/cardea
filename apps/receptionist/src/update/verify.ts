// Only verified releases are installed (PANT-3318). A release is an archive and an Ed25519 signature
// over `cardea release <version> sha256:<hex of the archive>`, so a signed archive cannot be passed off
// under another version. The trusted public keys ship with the running code in `release-keys/*.pem`
// at the root of the checkout; a release can add the key the next one is signed with.
import { createHash, createPublicKey, type KeyObject, verify } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The folder of trusted release keys, at the root of a checkout. */
export const RELEASE_KEYS_DIR = 'release-keys';

/** The bytes a release signature covers. */
export function signedMessage(version: string, archive: Uint8Array): Buffer {
  const digest = createHash('sha256').update(archive).digest('hex');
  return Buffer.from(`cardea release ${version} sha256:${digest}\n`, 'utf8');
}

/** The Ed25519 public keys in `<root>/release-keys/*.pem`; a file that is not one is skipped. */
export function trustedReleaseKeys(root: string): KeyObject[] {
  let names: string[];
  try {
    names = readdirSync(join(root, RELEASE_KEYS_DIR)).filter((name) => name.endsWith('.pem'));
  } catch {
    return [];
  }
  const keys: KeyObject[] = [];
  for (const name of names.sort()) {
    try {
      const key = createPublicKey(readFileSync(join(root, RELEASE_KEYS_DIR, name)));
      if (key.asymmetricKeyType === 'ed25519') keys.push(key);
    } catch {
      // Not a public key: it trusts nothing.
    }
  }
  return keys;
}

/** A signature file: raw 64 bytes, or base64 text of them. */
function signatureBytes(signature: Uint8Array): Buffer | undefined {
  if (signature.length === 64) return Buffer.from(signature);
  const text = Buffer.from(signature).toString('utf8').trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return undefined;
  const decoded = Buffer.from(text, 'base64');
  return decoded.length === 64 ? decoded : undefined;
}

export type Verdict = { ok: true } | { ok: false; reason: string };

/** Whether one of `keys` signed this archive as `version`. */
export function verifyRelease(
  release: { version: string; archive: Uint8Array; signature: Uint8Array | undefined },
  keys: readonly KeyObject[],
): Verdict {
  if (keys.length === 0) {
    return {
      ok: false,
      reason: `no release signing key is trusted (${RELEASE_KEYS_DIR}/ is empty), so no release can be verified`,
    };
  }
  if (release.signature === undefined) return { ok: false, reason: `release ${release.version} is not signed` };
  const signature = signatureBytes(release.signature);
  if (signature === undefined) return { ok: false, reason: `the signature of release ${release.version} is malformed` };
  const message = signedMessage(release.version, release.archive);
  for (const key of keys) {
    if (verify(null, message, key, signature)) return { ok: true };
  }
  return { ok: false, reason: `release ${release.version} is not signed by a trusted key` };
}
