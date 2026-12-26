// Holding lines, held in code (PANT-3537): "let me think about that" is fine once. Straight after another
// one, or word for word a second time in the call, it is taken out of the reply, and what is left of the
// reply (the question it asks) is said. English only; in another language the model's own rules hold.

const HOLDING =
  /\b(?:let me (?:just |quickly )?(?:check|think|look|pull (?:that|it|this) up|find out|have a (?:look|think))|give me (?:just )?(?:a|one) (?:quick )?(?:second|sec|moment|minute)|(?:one|just a|a quick) (?:moment|second|sec|minute)(?: please)?|bear with me|hold on|hang on|while i (?:check|look|think|work|find)|i(?:'m| am|’m) (?:still |just )?(?:checking|looking into|thinking|working (?:on|out))|i(?:'ll|’ll| will) (?:check|look into|think about|come back to|return to|circle back to)|i(?:'d|’d| would) (?:like|want|need) to think|i (?:want|need) to think)\b/i;

const sentences = (text: string): string[] => text.match(/[^.!?…]+(?:[.!?…]+["”']?|$)\s*/g) ?? [text];
const key = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const capital = (text: string): string => text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

export interface HoldingLines {
  /** The reply without a holding line that may not be said now; `''` when nothing is left. Notes nothing. */
  shape(text: string): string;
  /** Notes what was said. */
  said(text: string): void;
}

/** True for a sentence that puts the other party off. */
export const isHolding = (sentence: string): boolean => HOLDING.test(sentence);

export function createHoldingLines(): HoldingLines {
  const used = new Set<string>();
  let heldLast = false;
  return {
    shape(text) {
      const kept: string[] = [];
      for (const sentence of sentences(text)) {
        if (!isHolding(sentence)) {
          kept.push(sentence);
          continue;
        }
        if (!heldLast && !used.has(key(sentence))) {
          kept.push(sentence);
          continue;
        }
        // "While I look, what is it about?" keeps its question.
        const question = sentence.includes('?') ? sentence.slice(sentence.lastIndexOf(',') + 1).trim() : '';
        if (question !== '' && !isHolding(question)) kept.push(`${capital(question)} `);
      }
      return kept.join('').trim();
    },
    said(text) {
      const holding = sentences(text).filter(isHolding);
      for (const sentence of holding) used.add(key(sentence));
      heldLast = holding.length > 0;
    },
  };
}

const PARTING =
  /\b(?:pass|passed|passing|message|goodbye|bye|thank(?:s| you) for|have a (?:great|good|nice|lovely)|follow up|get back to you|take care)\b/iu;

/** The sentences of a reply before the first one that parts: the answer in "Yes, we do. I will pass it on. Goodbye." */
export function beforeParting(text: string): string {
  const sentences = text.match(/[^.!?]+[.!?]+/gu) ?? [];
  const at = sentences.findIndex((sentence) => PARTING.test(sentence));
  return (at === -1 ? sentences : sentences.slice(0, at)).join('').trim();
}
