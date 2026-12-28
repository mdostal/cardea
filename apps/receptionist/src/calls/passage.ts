// The part of an earlier conversation that speaks of what the caller just asked (M6-03). A memory adapter
// finds the conversation; one of them can be longer than everything a turn has room for, so the host cuts
// the lines around the best match out of it. Whole lines, in their order, so it stays clear who said what.

/** The words of a text as they are compared: lower case, without the commonest English endings. */
function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((word) =>
    word.length > 4 ? word.replace(/(?:ing|ed|es|s|e)$/u, '') : word,
  );
}

/** The part of one line around its first asked word, for a line longer than the room there is. */
function partOfLine(line: string, asked: ReadonlySet<string>, maxChars: number): string {
  const at = [...line.matchAll(/[\p{L}\p{N}]+/gu)].find((m) => asked.has(words(m[0])[0] ?? ''))?.index ?? 0;
  const from = Math.max(0, Math.min(at - Math.floor(maxChars / 3), line.length - maxChars));
  return line.slice(from, from + maxChars).trim();
}

/** The lines of `text` around the one that fits `query` best, at most `maxChars` characters. */
export function passageAbout(text: string, query: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const lines = text.split('\n');
  const asked = new Set(words(query));
  const said = lines.map((line) => new Set(words(line)));
  // A word that is in half the lines says little about where to look.
  const weight = new Map([...asked].map((word) => [word, 1 / said.filter((line) => line.has(word)).length]));
  const score = (line: ReadonlySet<string>): number =>
    [...asked].reduce((sum, word) => sum + (line.has(word) ? (weight.get(word) ?? 0) : 0), 0);
  const scores = said.map(score);
  let from = scores.indexOf(Math.max(...scores));
  let to = from + 1;
  const best = lines[from] ?? '';
  if (best.length > maxChars) return partOfLine(best, asked, maxChars);
  let left = maxChars - best.length;
  // What was answered matters as much as what was asked: lines are added after it and before it in turn.
  for (let grew = true; grew; ) {
    grew = false;
    const after = lines[to];
    if (after !== undefined && after.length < left) {
      left -= after.length + 1;
      to++;
      grew = true;
    }
    const before = lines[from - 1];
    if (from > 0 && before !== undefined && before.length < left) {
      left -= before.length + 1;
      from--;
      grew = true;
    }
  }
  return lines.slice(from, to).join('\n');
}
