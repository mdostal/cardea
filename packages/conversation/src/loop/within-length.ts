// A reply over the length limit is cut after its last whole sentence that fits (PANT-3314). It used to be refused
// whole, so a caller who asked a fair question heard "I cannot help with that" because the answer was long.
// A text without such a sentence is left as it is, and the guard refuses it.

/** `text`, or its whole sentences within `max` characters. */
export function withinLength(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max + 1);
  const cut = [...head.matchAll(/[.!?。！？](?=\s)/gu)].at(-1)?.index;
  return cut === undefined ? text : text.slice(0, cut + 1).trim();
}
