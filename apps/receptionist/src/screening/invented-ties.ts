// A name the receptionist misheard is not a company (PANT-4170, PANT-4274). On a real call "we are not affiliated with
// ..." named a company nobody had spoken of. Such a sentence, and one that says we do belong to or work with somebody,
// can sound like a claim about a real business. So it is said only when the caller asked whether we are, belong to or
// work with that name, or when the operator made the tie public. Otherwise code takes it out of the reply, or, on live
// speech, cuts the reply before it. English wordings only.

/** What a tie may rest on, besides the caller's own question. */
export interface KnownTies {
  /** What the operator made public: a sentence in it that names the company and a tie with it. */
  publicTexts?: readonly string[];
  /** Names the receptionist answers for or under: "I work for Example Studio" is no tie to somebody else. */
  own?: readonly string[];
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');

const NOT = "(?:\\s+not|n['’]t|\\s+in\\s+no\\s+way)?";
const HOW =
  '(?:\\s+(?:in\\s+any\\s+way|at\\s+all|directly|officially|formally|currently|actually|also|an?|the|any|no|proud|official))*';
const TIED =
  '(?:affiliated?|associated?|connected|linked|related|tied|partnered|partners?|part|owned|member|subsidiary|branch|division|affiliates?)';
const TIE = '(?:affiliations?|connections?|ties?|relationships?|relations?|associations?|links?|partnerships?)';
const NAME_WORD = "\\p{Lu}[\\p{L}\\p{N}'’&-]*";
const NAME = `(?<name>${NAME_WORD}(?:\\s+(?:(?:of|and|&|de|the|for)\\s+)?${NAME_WORD})*)`;
/** What may stand before the name: "the company called ...". */
const CALLED = '(?:\\s+(?:the|an?|any|your|company|firm|business|called|named))*\\s+';
/** The rest of the clause, up to its punctuation or a new thought. */
const REST = '(?:\\s+(?!(?:and|but|so|because|which|what|how)\\b)[^\\s.,;!?]+)*';
const LEAD =
  '(?<lead>^\\s*|[.!?]\\s+|,?\\s+(?:and|but|so)\\s+|,\\s+)(?:please\\s+note\\s+(?:that\\s+)?|just\\s+so\\s+you\\s+know,?\\s+)?';

const ownName = (own: readonly string[]): string => {
  const names = own.map((name) => name.trim()).filter((name) => name !== '');
  return names.length === 0 ? '' : `|${names.map(escaped).join('|')}`;
};

/** Everything but the name reads the same in capitals; a name needs one, or it names nobody. */
const plain = (source: string): string => `(?i:${source})`;

/** Built once per set of own names: live speech asks for them with every word. */
const built = new Map<string, RegExp[]>();

function clausesOf(own: readonly string[]): RegExp[] {
  const key = JSON.stringify(own);
  const known = built.get(key);
  if (known !== undefined) return known;
  if (built.size > 50) built.clear();
  const made = buildClauses(own);
  built.set(key, made);
  return made;
}

function buildClauses(own: readonly string[]): RegExp[] {
  const names = ownName(own);
  const we = `(?:we|i|this|they|it|our\\s+(?:company|team|office|firm|business|studio)${names})`;
  const us = `(?:us|our\\s+(?:company|team|office|firm|business)${names})`;
  const be = `(?:\\s+(?:are|am|is|were|was)|['’](?:re|m|s))`;
  return [
    // We are (not) affiliated with X; we are part of X.
    `${plain(`${LEAD}${we}${be}${NOT}${HOW}\\s+${TIED}\\s+(?:with|to|of|by)`)}${plain(CALLED)}${NAME}${plain(REST)}`,
    // We have no connection with X; we do not have ties to X.
    `${plain(`${LEAD}${we}(?:\\s+do(?:es)?${NOT})?\\s+ha(?:ve|s)${HOW}\\s+${TIE}\\s+(?:with|to)`)}${plain(CALLED)}${NAME}${plain(REST)}`,
    // We (do not) work with X; we belong to X.
    `${plain(`${LEAD}${we}(?:\\s+do(?:es)?${NOT}|${be}${NOT})?${HOW}\\s+(?:(?:work|partner|collaborat|cooperat)(?:e|es|s|ing)?(?:\\s+(?:together|closely))?\\s+(?:with|for)|belong(?:s|ing)?\\s+to|represent(?:s|ing)?)`)}${plain(CALLED)}${NAME}${plain(REST)}`,
    // There is no connection between us and X.
    `${plain(`${LEAD}there(?:\\s+is|['’]s)${NOT}${HOW}\\s+${TIE}\\s+(?:between\\s+${us}\\s+and|with|to)`)}${plain(CALLED)}${NAME}${plain(REST)}`,
    // X is not affiliated with us; X has no connection with us.
    `${plain(`${LEAD}(?:the\\s+)?`)}${NAME}${plain(`(?:${be}${NOT}${HOW}\\s+${TIED}\\s+(?:with|to|of|by)|(?:\\s+do(?:es)?${NOT})?\\s+ha(?:ve|s)${HOW}\\s+${TIE}\\s+(?:with|to))\\s+${us}\\b${REST}`)}`,
  ].map((source) => new RegExp(source, 'gu'));
}

/** "German customers", "Monday": a capital that names nobody. */
const NOBODY =
  /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|english|spanish|french|german|italian|dutch|portuguese|i)$/i;

const TIE_WORD =
  /\b(?:affiliat\w*|associat\w*|connect\w*|relat\w*|link\w*|tie[ds]?|partner\w*|part of|owned|belongs?|member|subsidiary|branch|group|works? (?:with|for)|working (?:with|for)|clients?|represents?)\b/i;
const ASKS_TIE = new RegExp(`${TIE_WORD.source}|\\b(?:with|from)\\b`, 'i');
const ASKS =
  /\b(?:are|is|do|does|did|am|were|aren['’]t|isn['’]t|don['’]t|have|has)\b[^.?!]*\b(?:you|your|yours|this|that|it|they|them|us)\b|\byou(?: are|['’]re)\b/i;
/** "Are you Dorset Security?", "did I reach Dorset Security?" */
const ASKS_WHO =
  /\b(?:are you|aren['’]t you|is (?:this|that|it)|you(?: are|['’]re)|this is|(?:did|have) i (?:reach|reached|call|called|get)|(?:am i|i am|i['’]m) (?:speaking|talking) (?:to|with)|i(?:['’]ve| have)? reached)\b/i;
const PRONOUN = /\b(?:them|they|that (?:company|firm|business|one)|those people)\b/i;

const sentences = (text: string): string[] => text.match(/[^.!?]+[.!?]*/g) ?? [];

/** Where `name` stands in `text` with its words next to each other, else -1. */
const nameAt = (name: readonly string[], text: string): number =>
  ` ${words(text).join(' ')} `.indexOf(` ${name.join(' ')} `);

/** Whether the caller asked about us and this name: whether we are it, belong to it or work with it. */
function askedAbout(name: readonly string[], said: readonly string[]): boolean {
  let named = false;
  for (const sentence of said.flatMap(sentences)) {
    const at = nameAt(name, sentence);
    if (at >= 0) {
      named = true;
      if (ASKS.test(sentence) && ASKS_TIE.test(sentence)) return true;
      const before = words(sentence).join(' ').slice(0, at);
      const who = ASKS_WHO.exec(before.replace(/\b(you) re\b/g, "$1're").replace(/\b(i) m\b/g, "$1'm"));
      if (who !== null && words(before.slice(who.index + who[0].length)).length <= 3) return true;
    } else if (named && PRONOUN.test(sentence) && ASKS_TIE.test(sentence) && ASKS.test(sentence)) return true;
  }
  return false;
}

function mayBeSaid(name: string, said: readonly string[], { publicTexts = [], own = [] }: KnownTies): boolean {
  const parts = words(name.replace(/['’]s$/, ''));
  if (parts.length === 0 || (parts.length === 1 && NOBODY.test(parts[0] as string))) return true;
  if (own.some((mine) => nameAt(parts, mine) >= 0 || nameAt(words(mine), name) >= 0)) return true;
  if (askedAbout(parts, said)) return true;
  return publicTexts.some((text) =>
    sentences(text).some((sentence) => {
      const at = nameAt(parts, sentence);
      if (at < 0) return false;
      // Without the name itself: "Example Group" is a name, not a tie.
      const flat = words(sentence).join(' ');
      return TIE_WORD.test(`${flat.slice(0, at)} ${flat.slice(at + parts.join(' ').length)}`);
    }),
  );
}

/** `text` without its denials and claims of a tie that nobody asked about and that is not public. */
export function withoutInventedTies(text: string, said: readonly string[], known: KnownTies = {}): string {
  let out = text;
  for (const clause of clausesOf(known.own ?? [])) {
    out = out.replace(clause, (whole, ...rest) => {
      const { lead = '', name = '' } = rest.at(-1) as Record<string, string>;
      if (mayBeSaid(name, said, known)) return whole;
      return /^[.!?]/.test(lead) ? `${lead.slice(0, 1)}${REMOVED}` : lead.trim() === '' ? REMOVED : '';
    });
  }
  if (out === text) return text;
  return (
    out
      // What a removed sentence leaves behind: its full stop, and "and" or "but" before the next thought.
      .replace(new RegExp(`${REMOVED}[\\s.,;!?]*(?:(?:and|but|so)\\s+)?(\\p{Ll})?`, 'gu'), (_all, next?: string) =>
        next === undefined ? ' ' : ` ${next.toUpperCase()}`,
      )
      .replace(/^[\s.,;!?]+/, '')
      .replace(/([.!?])[.]+/g, '$1')
      .replace(/ {2,}/g, ' ')
      .trim()
  );
}
/** Marks where a whole sentence went; no reply holds it. */
const REMOVED = '\u0000';

// ---- Live speech ----

/** The words a tie is made of before its name comes, besides our own names. */
const ON_THE_WAY = new Set(
  'we i this they it our company team office firm business studio us are am is were was re m s not isn aren don doesn t in no way any at all directly officially formally currently actually also a an the proud official affiliated affiliate affiliates associated associate connected linked related tied partnered partner partners partnering part owned member subsidiary branch division with to of by have has do does affiliation affiliations connection connections tie ties relationship relationships relation relations association associations link links partnership partnerships there between and work works working collaborate collaborates collaborating cooperate cooperates cooperating together closely for belong belongs belonging represent represents representing your called named please note that just so you know'.split(
    ' ',
  ),
);

/**
 * How many characters of a live reply's text so far may be let out, or `cut` when it holds a tie nobody asked about
 * (PANT-4274). While the end of the text can still become one, its audio waits at the start of that thought.
 */
export function tieHold(text: string, said: readonly string[], known: KnownTies = {}): number | 'cut' {
  const own = known.own ?? [];
  // A name can still grow while it is the last thing said.
  const settled = text.replace(/[\p{L}\p{N}'’&-]+\s*$/u, '');
  for (const clause of clausesOf(own)) {
    for (const match of text.matchAll(clause)) {
      const { name = '' } = match.groups ?? {};
      if (mayBeSaid(name, said, known)) continue;
      const nameEnd = match.index + match[0].lastIndexOf(name) + name.length;
      if (nameEnd <= settled.length) return 'cut';
      return match.index + (match.groups?.lead?.length ?? 0);
    }
  }
  const mine = new Set(own.flatMap(words));
  // One of our own names of several words, still arriving.
  const begun = own
    .flatMap((name) => name.split(/\s+/).map((_word, i, all) => all.slice(0, i).join(' ')))
    .filter((part) => part !== '')
    .map((part) => new RegExp(`(?<=^|[\\s,.!?])${escaped(part)}\\s*$`, 'iu').exec(text)?.index)
    .filter((at) => at !== undefined);
  if (begun.length > 0) return Math.min(...begun);
  const starts = new RegExp(
    `(?<=^|[\\s,.!?])(?:${plain(`we|i|this|it|they|our|there${ownName(own)}`)})(?![\\p{L}\\p{N}])`,
    'gu',
  );
  for (const start of text.matchAll(starts)) {
    const tail = text.slice(start.index);
    if (/[.!?;]/.test(tail)) continue;
    // A last word still arriving may yet be one of them.
    const whole = words(tail.replace(/[\p{L}\p{N}]+$/u, ''));
    if (whole.every((word) => ON_THE_WAY.has(word) || mine.has(word))) return start.index;
    // "... with Dorset", and more of the name may come.
    const upToName = tail.replace(new RegExp(`\\s${NAME_WORD}(?:\\s+${NAME_WORD})*\\s*$`, 'u'), '');
    if (
      upToName !== tail &&
      words(upToName).length > 2 &&
      words(upToName).every((w) => ON_THE_WAY.has(w) || mine.has(w))
    )
      return start.index;
  }
  return text.length;
}
