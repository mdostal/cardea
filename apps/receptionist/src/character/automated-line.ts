// The check on a character's "are you a person?" line (PANT-2871, `persona.automated_line`). The same rule as
// Flayr's live-agent pack (flayr src/lib/character/live-agent.ts): the line must say it is automated, must not
// deny it and must not claim to be a person. A line that fails is refused by the format and dropped by the Flayr
// adapter; the fixed rule that the receptionist says it is an automated assistant stays above it either way (D52).

const AUTOMATED = /\b(automated|ai|artificial intelligence|bot|chatbot|virtual assistant)\b/i;
// "not automated", "isn't an AI", "never a bot": the word is there, the meaning is not.
const DENIED =
  /(\bnot|\bnever|\bno|n['’]t)\s+(an?\s+|really\s+|actually\s+)?(automated|ai|artificial|bot|chatbot|virtual)\b/i;
// "I'm a real person", "I am human": a claim to be a person, whatever else the line says.
const CLAIMS_PERSON = /\b(i\s+am|i['’]m|im)\s+(an?\s+)?(real\s+|actual\s+|live\s+)?(person|human)\b/i;

export const AUTOMATED_LINE_RULE = 'automated_line must say it is automated, for example "I\'m an automated assistant"';

/** Does the line say it is automated, without denying it or claiming to be a person? */
export function saysAutomated(line: string): boolean {
  const text = line.trim();
  if (!text) return false;
  return AUTOMATED.test(text) && !DENIED.test(text) && !CLAIMS_PERSON.test(text);
}
