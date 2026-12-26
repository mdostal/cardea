// Hands the install's sign-up link choice (PANT-3528: `sign_up.referrals`, `sign_up.links`) to the table the
// guides read, once the home is known. A home with no instance yet keeps the table's own links.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_SIGN_UP_CHOICE, signUpChoiceOf, useSignUpChoice } from '../adapters/sign-up-links.js';
import type { HomePath } from '../home/resolve.js';
import { INSTANCE_DB, openSystemStore } from '../store/system-store.js';

/** Reads the install's choice; when the registry cannot be read, referral links stay off. */
export async function loadSignUpChoice(home: HomePath): Promise<void> {
  try {
    lstatSync(join(home, INSTANCE_DB));
  } catch {
    useSignUpChoice(DEFAULT_SIGN_UP_CHOICE);
    return;
  }
  try {
    const registry = await openSystemStore(home);
    try {
      useSignUpChoice(signUpChoiceOf(await registry.installSettings()));
    } finally {
      await registry.close();
    }
  } catch {
    useSignUpChoice({ referrals: false, replaced: {} });
  }
}
