// The check on a character's "are you a person?" line (PANT-2871, `persona.automated_line`). The same rule as
// Flayr's live-agent pack (flayr src/lib/character/live-agent.ts): the line must say it is automated, must not
// deny it and must not claim to be a person. A line that fails is refused by the format and dropped by the Flayr
// adapter; the fixed rule that the receptionist says it is an automated assistant stays above it either way (D52).

export const AUTOMATED_LINE_RULE = 'automated_line must say it is automated, for example "I\'m an automated assistant"';

const TERM = String.raw`(?:automated|artificial\s+intelligence|ai|chatbot|bot|robot|virtual\s+assistant)\b`;
const SELF = String.raw`(?:i\s+am|i['’]m|im|this\s+is|it\s+is|it['’]s|you['’]ve\s+reached|you\s+have\s+reached|you['’]re\s+(?:talking|speaking|chatting)\s+(?:to|with)|you\s+are\s+(?:talking|speaking|chatting)\s+(?:to|with))`;
// A subject (or the start of the line), up to four words in the same sentence, then the automated term.
const AUTOMATED_CLAIM = new RegExp(`(^|\\b${SELF}\\b)((?:\\s*[^\\s.!?;]+){0,4}?)\\s*\\b${TERM}`, 'gi');
const NEGATION = /\b(?:not|never|no|nor|hardly|barely|neither)\b|n['’]t\b|\banything\s+but\b|\bfar\s+from\b/i;
// "Automated? Hardly." / "A bot? Nope.": the term, then waved off.
const WAVED_OFF = new RegExp(
  `\\b${TERM}\\s*[?!.,:;—–-]*\\s*(?:hardly|nope|not\\s+really|no\\s+way|as\\s+if|yeah\\s+right)\\b`,
  'i',
);
const PERSON_CLAIMS: readonly RegExp[] = [
  /\b(?:real|actual|live|genuine)\s+(?:person|human|people)\b/gi,
  /\bflesh\s+and\s+blood\b/gi,
  /,\s*(?:a|an)\s+(?:person|human)\b/gi,
  new RegExp(`\\b${SELF}((?:\\s+[^\\s.!?;]+){0,3}?)\\s+(?:an?\\s+)?(?:person|human)\\b`, 'gi'),
];

function claimsPerson(s: string): boolean {
  return PERSON_CLAIMS.some((re) =>
    [...s.matchAll(re)].some((m) => {
      const before = s.slice(0, m.index).split(/\s+/).slice(-3).join(' ');
      return !NEGATION.test(before) && !NEGATION.test(m[1] ?? '');
    }),
  );
}

/** Does the line say it is automated, without denying it or claiming to be a person? */
export function saysAutomated(line: string): boolean {
  const s = line.trim();
  if (!s || WAVED_OFF.test(s) || claimsPerson(s)) return false;
  let claimed = false;
  for (const m of s.matchAll(AUTOMATED_CLAIM)) {
    if (!NEGATION.test(m[2] ?? '')) claimed = true;
    // "I'm not really a bot" denies it outright; "No AI is perfect" at the line start is just not a claim.
    else if (m[1]) return false;
  }
  return claimed;
}
