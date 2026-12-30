// A name the receptionist misheard is not a company (PANT-4170, PANT-4274). On a real call "we are not affiliated with
// ..." named a company nobody had spoken of, which can sound like a claim about a real business. The rule: a sentence
// that says in plain words that we are, or are not, tied to a name is not said, when neither the caller nor the
// operator's public texts named it. The whole sentence goes, never a part of one. English wordings only.
//
// A true sentence that is lost is worse than an odd one that is said. So only the plain forms count ("we are part of
// ...", "we have no connection with ..."): "we work with ...", "... is a client of ours" and the like are let through,
// and a name that was written down a little differently is the caller's.

/** What a tie may rest on, besides what the caller named. */
export interface KnownTies {
  /** What the operator made public: a company named in it may be spoken of. */
  publicTexts?: readonly string[];
  /** Names the receptionist answers for or under: "I work for Example Studio" is no tie to somebody else. */
  own?: readonly string[];
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const set = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter(Boolean));

// ---- Sentences ----

/** A full stop after one of these ends no sentence: "Dr. Patel", "e.g. invoices", "J. Sample". */
const SHORT = /(?:^|[\s(])(?:dr|mr|mrs|ms|prof|st|vs|approx|e\.g|i\.e|\p{Lu})\.$/iu;
/** These end one only when a new one starts: "Example Inc. is", "Example Inc. What is it about?" */
const FIRM = /(?:^|\s)(?:inc|ltd|co|corp|no)\.$/iu;

/** `text` in its sentences, each with the space after it; joined they are `text` again. */
export function sentencesIn(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (const end of text.matchAll(/[.!?…]+["')\]]*(?=\s|$)\s*/gu)) {
    const to = end.index + end[0].length;
    const upTo = text.slice(from, end.index + 1);
    if (end[0].startsWith('.') && (SHORT.test(upTo) || (FIRM.test(upTo) && /^\p{Ll}/u.test(text.slice(to))))) continue;
    out.push(text.slice(from, to));
    from = to;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

// ---- Names ----

/** Words with a capital that name no company: days, months, places, peoples and the usual short forms. */
const NOBODY = set(`
  i monday mondays tuesday tuesdays wednesday wednesdays thursday thursdays friday fridays saturday saturdays sunday
  sundays january february march april may june july august september october november december christmas easter
  english spanish french german italian dutch portuguese polish swedish danish norwegian finnish greek turkish russian
  ukrainian chinese japanese korean indian arabic hebrew hindi irish scottish welsh british american americans canadian
  canadians mexican mexicans australian australians european europeans asian african latin swiss austrian belgian
  brazilian israeli jewish christian muslim europe asia africa america australia canada mexico india china japan germany
  france italy spain england ireland scotland wales britain london paris berlin york texas california florida nebraska
  north south east west northern southern eastern western united states kingdom new us usa uk eu uae
  ai ml it hr pr ui ux seo ppc crm erp cms api apis saas paas b2b b2c d2c sme smes smb smbs ngo ngos nonprofit nonprofits
  day eve year new startup startups ceo ceos cto ctos cfo cfos pdf pdfs csv sms ivr voip sip pos kpi kpis iot vr ar llm llms gdpr hipaa
  fortune yes no our your my his her their this that these those they he she it we you there here`);
/** Words in the names of tools: "we work with Google Calendar" is no tie. */
const TOOLS = set(`
  calendar meet workspace drive sheets docs maps ads analytics cloud gmail outlook teams office excel word powerpoint
  sharepoint azure windows aws react angular vue node python java javascript typescript kotlin swift rust go php ruby
  rails laravel django kubernetes docker linux android ios mac macos iphone wordpress woocommerce shopify magento webflow
  squarespace wix figma sketch photoshop illustrator indesign canva notion airtable asana trello jira slack zoom calendly
  cal com zapier make hubspot salesforce mailchimp quickbooks xero stripe paypal twilio plivo whatsapp telegram signal
  chatgpt claude gemini copilot sql mysql postgres postgresql mongodb firebase supabase github gitlab sap oracle
  google microsoft apple amazon meta adobe facebook studio code bi suite pro cut desk app apps script`);
const WORD = "\\p{Lu}[\\p{L}\\p{N}'’&-]*";
const NAME = `${WORD}(?:\\s+(?:(?:of|and|&|de|the|for)\\s+)?${WORD})*`;
/** After a name these make it a sort of customer: "SaaS companies", "Shopify stores", "Python developers". */
const A_SORT =
  /^\s+(?:(?!(?:as|is|was|this|us|always|sometimes|nowadays|across|perhaps|does|has|yes|plus|besides)\b)\p{Ll}[\p{Ll}-]*s\b|(?:people|clientele|software|code|data|staff|folk|technology|and\s+\p{Ll}|or\s+\p{Ll})\b)/u;

/** A name without case, spaces, apostrophes, hyphens, "&" and "and": "Smith & Sons" is "smith and sons". */
const squashed = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/['’&-]/gu, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '' && word !== 'and');

/** Whether two names differ in one letter at most. */
function nearly(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return a.slice(at + 1) === b.slice(at + 1) || a.slice(at) === b.slice(at + 1) || a.slice(at + 1) === b.slice(at);
}

/** Whether `text` holds `name`, however it was written down. */
function holds(text: string, name: string): boolean {
  const whole = squashed(name.replace(/['’]s$/u, '')).join('');
  const said = squashed(text);
  return said.some((_, from) => {
    let run = '';
    for (const word of said.slice(from)) {
      run += word;
      if (run.length > whole.length + 1) break;
      if (run === whole || (whole.length >= 6 && nearly(run, whole))) return true;
    }
    return false;
  });
}

// ---- Ties ----

/** The words between "we" and the name: how a tie is said, claimed or denied. */
const BETWEEN =
  "(?:\\s+(?:am|are|is|was|were|have|has|had|do|does|did|not|no|never|any|in|way|a|an|the|(?:is|are|was|were|do|does|did|have|has)n['’]t|\\p{L}+ly))*";
const TIED =
  '(?:affiliated with|associated with|partnered with|connected (?:with|to)|linked (?:with|to)|related to|owned by|(?:part|partners?|members?|subsidiary|branch|division) of|(?:affiliation|connection|ties?|relationship|relation|association|partnership)s? (?:with|to)|works? for|belongs? to|represents?)';
const THE = '(?:\\s+(?:the|an?|company|firm|called|named))*';
/** "You are calling for ...": about them, whatever else it says. */
const ABOUT_THEM =
  /\byou(?: are|['’]re)? (?:work for|with|represent|(?:calling )?(?:for|on behalf of)|(?:an? )?(?:client|customer) of)\b/iu;
const TITLE = /^(?:Dr|Mr|Mrs|Ms|Prof)$/u;

const subjects = (own: readonly string[]): string =>
  `(?:we|i|our (?:company|firm|business|studio|team)|${
    own
      .map((one) => escaped(one.trim()))
      .filter(Boolean)
      .join('|') || 'we'
  })(?:['’](?:re|m|ve))?`;
/**
 * A pattern's source that reads every letter in both cases: "we" is "[wW][eE]". For a part of a pattern whose rest
 * minds the case. Never `(?i:...)`: once a process holds 16 MB of machine code, V8 (Node 24) no longer matches that
 * form next to a lookbehind, so a service that had run for a while let every invented tie through.
 */
const anyCase = (source: string): string =>
  source.replace(/\\[pP]\{[^}]*\}|\\.|\p{L}/gu, (part) => {
    const [low, up] = [part.toLowerCase(), part.toUpperCase()];
    return part.startsWith('\\') || low === up || low.length !== up.length ? part : `[${low}${up}]`;
  });
/** Everything but the name reads the same in capitals. */
const tiesOf = (own: readonly string[]): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${anyCase(`${subjects(own)}${BETWEEN}\\s+${TIED.replaceAll(' ', '\\s+')}${THE}`)}\\s+(?<name>${NAME})`,
    'gu',
  );

const isKnown = (name: string, said: readonly string[], { publicTexts = [], own = [] }: KnownTies): boolean =>
  words(name).every((word) => NOBODY.has(word) || TOOLS.has(word)) ||
  [...said, ...publicTexts, ...own].some((text) => holds(text, name));

/** Where the name ends of a company that `sentence` ties us to and that nobody named; -1 without one. */
function tieIn(sentence: string, said: readonly string[], known: KnownTies): number {
  if (ABOUT_THEM.test(sentence)) return -1;
  for (const match of sentence.matchAll(tiesOf(known.own ?? []))) {
    const name = match.groups?.name ?? '';
    const end = match.index + match[0].length;
    if (TITLE.test(name) || (words(name).length === 1 && A_SORT.test(sentence.slice(end)))) continue;
    // "Example Bank and Example Books" are two names, unless it is one that was named.
    if (isKnown(name, said, known)) continue;
    if (name.split(/\s+(?:and|&)\s+/).some((one) => !isKnown(one, said, known))) return end;
  }
  return -1;
}
/** `text` without the sentences that tie us to a company nobody named. */
export function withoutInventedTies(text: string, said: readonly string[], known: KnownTies = {}): string {
  const all = sentencesIn(text);
  const kept = all.filter((sentence) => tieIn(sentence, said, known) < 0);
  return kept.length === all.length ? text : kept.join('').trim();
}

// ---- Live speech ----

/** The words of a tie before its name comes. */
const ON_THE_WAY = new Set(
  words(
    `${BETWEEN} ${TIED} ${THE} isn aren wasn weren don doesn didn haven hasn t s re m ve`.replace(
      /(\p{L}+)s\?/gu,
      '$1 $1s',
    ),
  ),
);

/**
 * How many characters of a live reply's text so far may be let out, or `cut` when it holds a tie to a company nobody
 * named (PANT-4274). While the last sentence can still become one, its audio waits from the "we" on.
 * `done`: nothing comes after it, so a name at the very end is whole.
 */
export function tieHold(text: string, said: readonly string[], known: KnownTies = {}, done = false): number | 'cut' {
  const all = sentencesIn(text);
  const last = all.at(-1) ?? '';
  if (all.slice(0, -1).some((sentence) => tieIn(sentence, said, known) >= 0)) return 'cut';
  const open = !done && !/[.!?…]["')\]]*\s*$/u.test(last);
  const at = tieIn(last, said, known);
  // A name can still grow while it is the last thing said, and the next word may make it a sort of customer.
  if (at >= 0 && (!open || (at < last.trimEnd().length && !/^\s+\p{Ll}[\p{L}'’-]*$/u.test(last.slice(at)))))
    return 'cut';
  if (!open) return text.length;
  const subject = new RegExp(`(?<![\\p{L}\\p{N}])${anyCase(subjects(known.own ?? []))}(?![\\p{L}\\p{N}])`, 'gu');
  for (const { 0: we, index } of [...last.matchAll(subject)].reverse()) {
    // What follows it is on the way to a name, or a name that is not whole; a last word still arriving may be one.
    const rest = last.slice(index + we.length).replace(new RegExp(`(?:${NAME}|[\\p{L}'’]+)\\s*$`, 'u'), '');
    if (at >= 0 || words(rest).every((word) => ON_THE_WAY.has(word) || word.endsWith('ly')))
      return text.length - last.length + index;
  }
  return text.length;
}

// ---- When nothing is left ----

/** Words that agree or thank and answer nothing. */
const ONLY_A_NOD =
  /^\W*(?:(?:ok(?:ay)?|got it|i see|i understand|understood|thanks?|thank you|sure|all right|alright|right|great|well|sorry|of course)\W*)*$/i;

/** Whether what is left of a reply says anything. */
export const saysNothing = (left: string): boolean => ONLY_A_NOD.test(left);

/** Said when such a sentence was the whole answer: true, and it moves the call on. */
export const ONLY_FOR_US_LINE =
  'I can only speak for us here, not about other companies. Tell me what you need, and I will help you with it.';
