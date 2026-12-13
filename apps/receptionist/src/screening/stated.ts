// Whether the caller really gave an answer the model recorded (PANT-2384). A forward needs every
// required question answered, and the model writes the answers, so a model that is talked round or
// simply guesses could fill them in itself. Code therefore keeps an answer only when at least half
// of its words are words the caller said. It proves where an answer came from, not that it is true.

/** Lower case, accents dropped, everything but letters and digits turned into spaces. */
function plain(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The shortest word looked up inside the caller's words run together ("d a n a", or a script without spaces). */
const JOINED_MIN = 3;

export function isStated(value: string, said: readonly string[]): boolean {
  const words = plain(value).split(' ').filter(Boolean);
  if (words.length === 0) return false;
  const line = plain(said.join(' '));
  const spoken = new Set(line.split(' '));
  const joined = line.replaceAll(' ', '');
  const found = words.filter((word) => spoken.has(word) || (word.length >= JOINED_MIN && joined.includes(word)));
  return found.length * 2 >= words.length;
}
