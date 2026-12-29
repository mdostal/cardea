// Whom a receptionist answers for (PANT-4260): a company, or a person. The brand of a receptionist holds it, in one
// written form that every list, menu, backup and move already carries: "Example Studio" is a company, "Personal" is a
// person who gave no name, and "Personal: Ann Example" is one who did. Callers never hear the word Personal: they hear
// the name, or, without one, sentences that leave it out.

export const PERSONAL = 'Personal';

/** Said in place of a name where a sentence needs somebody; `fillAnswersFor` leaves it out wherever it can. */
export const SOMEBODY = 'the person I answer for';

/** The name such a receptionist goes by in a meeting while it has none of its own. */
export const NAMELESS_ASSISTANT = 'the assistant';

const PERSONAL_FORM = /^personal\s*(?::\s*(.*))?$/isu;

/** The person's own name, `''` for one who gave none, or undefined for a company. */
export function personOf(brand: string): string | undefined {
  const found = PERSONAL_FORM.exec(brand.trim());
  return found === null ? undefined : (found[1] ?? '').trim();
}

export const isPersonal = (brand: string): boolean => personOf(brand) !== undefined;

/** The brand of a person, with or without a name. */
export const personalBrand = (name = ''): string => (name.trim() === '' ? PERSONAL : `${PERSONAL}: ${name.trim()}`);

/** A brand in its one written form: `personal:ann` is kept as `Personal: ann`; a company stays as typed. */
export function asBrand(brand: string): string {
  const person = personOf(brand);
  return person === undefined ? brand : personalBrand(person);
}

/** Whom callers hear it answers for. */
export function spokenName(brand: string): string {
  const person = personOf(brand);
  return person === undefined ? brand : person || SOMEBODY;
}

/**
 * `{answers_for}` filled in. For somebody without a name the words around it go too: "Hello, this is Robin with
 * {answers_for}." is said as "Hello, this is Robin."
 */
export function fillAnswersFor(template: string, spoken: string): string {
  const said =
    spoken === SOMEBODY ? template.replace(/,?\s+(?:with|from|at|for|of)\s+\{answers_?for\}/giu, '') : template;
  return said.replaceAll('{answers_for}', spoken).replaceAll('{answersFor}', spoken);
}
