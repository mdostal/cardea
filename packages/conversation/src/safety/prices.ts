// Prices only from the knowledge (PANT-3530). A figure said as a price, a fee or a rate must be one the
// receptionist was given: in its rules, its operator text, or the public knowledge of the current turn. A
// price the model makes up, or one a caller talks it into, is refused in code like any other leak, and the
// caller hears the refusal line. Other numbers (a date, a time, a count) are not prices and pass.
//
// A price is a number with a currency next to it ("$900", "900 dollars", "EUR 40", "40 euros"), a number
// per unit of time ("90 an hour", "900 a month", "90 per hour"), or a percentage. It is compared on the
// number alone, so "$900" in the knowledge allows "900 dollars" in a reply.
//
// Known gaps: a price in words ("nine hundred dollars") and a bare figure whose currency is only implied
// ("it's 900").

/** As the guard reads numbers (`numbersInText`): digits, decimals, a trailing %, no thousands commas. */
function numbersOf(text: string): string[] {
  return (text.normalize('NFKC').match(/\b\d+(?:[.,]\d+)*%?/g) ?? []).map((m) => m.replace(/,/g, ''));
}

const NUMBER = String.raw`\d+(?:[.,]\d+)*`;
const SYMBOL = String.raw`[$€£¥₹]`;
const CODE = String.raw`(?:usd|eur|gbp|chf|cad|aud|nzd|jpy|sek|nok|dkk|pln|czk|inr)`;
const WORD = String.raw`(?:dollars?|bucks|euros?|pounds?|quid|cents?|francs?|yen|crowns?|kronor|kroner|zloty|rupees?|${CODE})`;
const PER = String.raw`(?:(?:an?|per|each|every)\s+(?:hour|hr|day|week|month|year|seat|user|lead|call|meeting|session|head|person))`;

const PRICE = new RegExp(
  [
    String.raw`${SYMBOL}\s?(${NUMBER})`,
    String.raw`\b${CODE}\s?(${NUMBER})`,
    String.raw`\b(${NUMBER})\s?(?:k\b)?\s?(?:${SYMBOL}|${WORD}\b)`,
    String.raw`\b(${NUMBER})\s+${PER}\b`,
    String.raw`\b(${NUMBER})\s?(?:%|percent\b|per cent\b)`,
  ].join('|'),
  'giu',
);

/** The numbers a text says as prices, normalised as the guard normalises numbers (no thousands commas). */
export function pricesInText(text: string): string[] {
  const out: string[] = [];
  for (const match of text.normalize('NFKC').matchAll(PRICE)) {
    const number = match.slice(1).find((group) => group !== undefined);
    if (number !== undefined) out.push(number.replace(/,/g, ''));
  }
  return out;
}

/** Every number in the texts, as a price in a reply is compared: on the number alone. */
export function knownNumbers(texts: readonly string[]): Set<string> {
  const known = new Set<string>();
  for (const text of texts) {
    for (const number of numbersOf(text)) {
      known.add(number);
      // "20%" in the knowledge allows "20 percent".
      if (number.endsWith('%')) known.add(number.slice(0, -1));
    }
  }
  return known;
}
