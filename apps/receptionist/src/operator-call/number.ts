// The operator's own number (PANT-3665, PANT-3705, D141). A signed-in person types it; it counts as theirs once they
// answered a call to it and spoke.
import { z } from 'zod';
import type { HomePath } from '../home/resolve.js';
import { changeOperatorPhone, readOperatorPhone } from './store.js';

export const operatorNumber = z.string().regex(/^\+[1-9]\d{6,14}$/);

/** Only the last two digits of a number, for a page. */
export const masked = (number: string): string => `•••• ${number.slice(-2)}`;

/** Keeps a number to be confirmed; a number confirmed before stays until the new one is. */
export async function offerNumber(home: HomePath, number: string) {
  await changeOperatorPhone(home, { pending: operatorNumber.parse(number) });
}

/** The operator answered a call to the pending number and spoke: from now on it is theirs. */
export async function confirmNumber(home: HomePath, number: string, now: number): Promise<void> {
  if ((await readOperatorPhone(home)).pending !== number) return;
  await changeOperatorPhone(home, { number, confirmed_at: now, pending: null });
}

/** Somebody else answered: this number is rung no more until a person types it again. */
export async function forgetNumber(home: HomePath, number: string): Promise<void> {
  const phone = await readOperatorPhone(home);
  await changeOperatorPhone(home, {
    ...(phone.pending === number ? { pending: null } : {}),
    ...(phone.number === number ? { number: null, confirmed_at: null } : {}),
  });
}
