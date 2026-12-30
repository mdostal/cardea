// Who called, side by side (PANT-4169): what the caller said, what the phone company lists for the number, the number
// itself and whether the phone network checked it, and in plain words where these do not fit together. A listed name
// proves nothing and neither does a said one, so a difference is a note to the operator, never a verdict.
import type { CallSummary, Untrusted } from '../api/operations';
import { UntrustedText } from '../components/UntrustedText';
import { NUMBER_CHECK_WORDS } from '../live/number-check';
import { readable } from '../screens/PhoneLine';

type Words = Untrusted[string];

const wordsOf = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether a listing can be the name the caller gave: one whole word of either is the start of a word of the other.
 * A listing is cut at 15 characters and often writes the family name first, so more is not asked.
 */
export function listingFits(said: string, listed: string): boolean {
  const theirs = wordsOf(listed);
  return wordsOf(said).some((a) =>
    theirs.some((b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)))),
  );
}

const digitsOf = (number: string) => number.replace(/\D/g, '');

/** What does not fit together, one sentence each; empty when nothing stands out. */
export function differences(facts: {
  said?: string | undefined;
  listed?: string | undefined;
  from?: string | undefined;
  back?: string | undefined;
  check: CallSummary['number_check'];
}): string[] {
  const { said, listed, from, back, check } = facts;
  const found: string[] = [];
  if (said && listed && !listingFits(said, listed)) {
    found.push(
      'The listing shows another name than the caller gave. That can be a company or family phone, or an old listing.',
    );
  }
  // One of the two may be written without its country code.
  if (from && back) {
    const [a, b] = [digitsOf(from), digitsOf(back)];
    if (a !== '' && b !== '' && !a.endsWith(b) && !b.endsWith(a)) {
      found.push('The number to call back is not the one they called from.');
    }
  }
  if (check === 'not_verified') {
    found.push('The phone network did not confirm the number. Call back on a number you know before you trust it.');
  }
  return found;
}

export function WhoCalled({
  call,
  name,
  listed,
  from,
  back,
}: {
  call: CallSummary;
  name?: Words | undefined;
  listed?: Words | undefined;
  from?: Words | undefined;
  back?: Words | undefined;
}) {
  if (!name?.text && !listed?.text && !from?.text && !back?.text && !call.number_check) return null;
  const odd = differences({
    said: name?.text,
    listed: listed?.text,
    from: from?.text,
    back: back?.text,
    check: call.number_check,
  });
  return (
    <section className="who-called" aria-label="Who called">
      <h2>Who called</h2>
      <dl className="call-facts">
        <dt>They said</dt>
        <dd>
          {name?.text ? (
            <UntrustedText inline text={name.text} source="party" truncated={name.truncated} />
          ) : (
            <span className="muted">No name</span>
          )}
        </dd>
        {call.path === 'phone' || listed?.text ? (
          <>
            <dt>The phone company lists</dt>
            <dd data-listed-as={listed?.text ? 'true' : 'none'}>
              {listed?.text ? (
                <UntrustedText inline text={listed.text} source="carrier" truncated={listed.truncated} />
              ) : (
                <span className="muted">No name came with the call</span>
              )}
            </dd>
          </>
        ) : null}
        {from?.text || call.number_withheld ? (
          <>
            <dt>Called from</dt>
            <dd>
              {from?.text ? (
                <UntrustedText inline label="Number" text={readable(from.text)} source={from.source} />
              ) : (
                'They hid the number'
              )}
            </dd>
          </>
        ) : null}
        {back?.text ? (
          <>
            <dt>Number to call back</dt>
            <dd>
              <UntrustedText inline text={back.text} source="party" truncated={back.truncated} />
            </dd>
          </>
        ) : null}
        {call.number_check ? (
          <>
            <dt>Checked by the phone network</dt>
            <dd data-number-check={call.number_check}>{NUMBER_CHECK_WORDS[call.number_check]}</dd>
          </>
        ) : null}
      </dl>
      {odd.map((line) => (
        <p key={line} className="small" data-odd>
          {line}
        </p>
      ))}
    </section>
  );
}
