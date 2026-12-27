// The operator's own number and the code that proves it is them on the phone (PANT-3665, D141). A signed-in person
// types both; the number counts only once the code was keyed on a call to it. The code is kept as a salted hash in
// the secret store and is in no answer, log line or audit row.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { INSTALL_SCOPE, type SecretBackend, secretKey } from '@cardea/conversation';
import { z } from 'zod';
import type { HomePath } from '../home/resolve.js';
import { changeOperatorPhone, readOperatorPhone } from './store.js';

export const operatorNumber = z.string().regex(/^\+[1-9]\d{6,14}$/);
export const operatorCode = z.string().regex(/^\d{4}$/);

const OWNER = 'operator_call.phone';
const CODE = secretKey(INSTALL_SCOPE, OWNER, 'CODE_HASH');
const PENDING_CODE = secretKey(INSTALL_SCOPE, OWNER, 'PENDING_CODE_HASH');

const hashOf = (code: string, salt: Buffer) => scryptSync(code, salt, 32);

function sealed(code: string): string {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${hashOf(code, salt).toString('hex')}`;
}

/** Only the last two digits of a number, for a page. */
export const masked = (number: string): string => `•••• ${number.slice(-2)}`;

/** Keeps a number and a code to be confirmed; a number confirmed before stays until the new one is. */
export async function offerNumber(home: HomePath, secrets: SecretBackend, number: string, code: string) {
  await secrets.write(PENDING_CODE, sealed(operatorCode.parse(code)));
  await changeOperatorPhone(home, { pending: operatorNumber.parse(number) });
}

export async function codeMatches(secrets: SecretBackend, pending: boolean, keyed: string): Promise<boolean> {
  const stored = await secrets.read(pending ? PENDING_CODE : CODE);
  const [salt, hash] = stored?.split(':') ?? [];
  if (!salt || !hash || !operatorCode.safeParse(keyed).success) return false;
  return timingSafeEqual(Buffer.from(hash, 'hex'), hashOf(keyed, Buffer.from(salt, 'hex')));
}

/** The right code was keyed on a call to the pending number: from now on it is the operator's. */
export async function confirmNumber(home: HomePath, secrets: SecretBackend, now: number): Promise<void> {
  const { pending } = await readOperatorPhone(home);
  const hash = await secrets.read(PENDING_CODE);
  if (pending === null || hash === undefined) throw new Error('There is no number to confirm');
  await secrets.write(CODE, hash);
  await changeOperatorPhone(home, { number: pending, confirmed_at: now, pending: null });
}
