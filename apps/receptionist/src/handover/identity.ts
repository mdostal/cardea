import { normaliseProfile } from '../channels/text/linkedin-profile.js';
import { deriveContactId } from '../contracts/contact.js';
import { contactIdFor } from '../knowledge/contact-id.js';

export interface HandoverPerson {
  name?: string | undefined;
  email?: string | undefined;
  phone?: string | undefined;
  profile?: string | undefined;
}

/** Preserve the original handover precedence without treating secondary details as verified aliases. */
export function handoverContactId(salt: string, person: HandoverPerson): string {
  if (person.email) return contactIdFor(salt, 'email', person.email);
  if (person.phone) return contactIdFor(salt, 'phone', person.phone);
  const profile = normaliseProfile(person.profile ?? '');
  if (profile) return deriveContactId(salt, 'linkedin', profile);
  throw new TypeError('A person needs email, phone, or a valid profile.');
}
