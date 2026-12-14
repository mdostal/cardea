// What an invitation says about itself, as marked text: its title and its organiser. Anybody can write
// an invitation, so neither is ever markup, a link or a fact.
import { type Untrusted, untrustedAt } from '../api/operations';
import { UntrustedText } from '../components/UntrustedText';

const FIELDS = [
  ['title', 'Title, from the invitation, untrusted data'],
  ['organiser', 'Organiser, as the invitation says, untrusted data'],
] as const;

/** `at` is the meeting's place in the answer: `meetings[3]` in a list, `meeting` on its own. */
export function MeetingText({ untrusted, at }: { untrusted: Untrusted; at: string }) {
  return FIELDS.map(([field, label]) => {
    const value = untrustedAt(untrusted, `${at}.${field}`);
    return value ? (
      <UntrustedText key={field} inline text={value.text} source="party" truncated={value.truncated} label={label} />
    ) : null;
  });
}
