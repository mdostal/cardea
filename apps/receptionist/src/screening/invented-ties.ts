// A name the receptionist misheard is not a company (PANT-4170, PANT-4274). On a real call "we are not affiliated with
// ..." named a company nobody had spoken of, which can sound like a claim about a real business. The rule: a sentence
// that names a company neither the caller nor the operator's public texts named, and that says it has something to do
// with us (or has not), is not said. The whole sentence goes, never a part of one. A company the caller named may be
// answered about, asked or not. English wordings only.
//
// Most sentences with "work with" are about tools and are true ("we work with Google Calendar"), and a true answer that
// is lost is worse than a doubtful one kept: there a name counts only when it has two words or more and none of them is
// a tool's.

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

/** Where `name` stands in `text` with its words next to each other. */
const names = (name: readonly string[], text: string): boolean =>
  ` ${words(text).join(' ')} `.includes(` ${name.join(' ')} `);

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
/** The bare name of one of these is a company. */
const MAKERS = set('google microsoft apple amazon meta adobe facebook');

const WORD = "\\p{Lu}[\\p{L}\\p{N}'’&-]*";
const NAME = `${WORD}(?:\\s+(?:(?:of|and|&|de|the|for)\\s+)?${WORD})*`;
/** What may stand before the name: "the company called ...", "a company like ...". */
const THE = '(?:\\s+(?:the|an?|any|your|company|firm|business|called|named))*\\s+';
/** After a name these make it a sort of customer: "SaaS companies", "Shopify stores", "Python developers". */
const A_SORT =
  /^\s+(?:(?!(?:as|is|was|this|us|always|sometimes|nowadays|across|perhaps|does|has|yes|plus|besides)\b)\p{Ll}[\p{Ll}-]*s\b|(?:people|clientele|software|code|data|staff|folk|technology|and\s+\p{Ll}|or\s+\p{Ll})\b)/u;

// ---- Ties ----

/** `sure`: the words leave no doubt that a company follows, so one word is a name. */
interface Tie {
  pattern: RegExp;
  sure: boolean;
}

/** Everything but the name reads the same in capitals. */
const plain = (source: string): string => `(?i:${source})`;
const tie = (source: string, sure: boolean): Tie => ({ pattern: new RegExp(source, 'gu'), sure });
const NOT = "(?:\\s+not|n['’]t)";
const BE = `(?:\\s+(?:am|are|is|was|were)|['’](?:m|re|s))`;
const THEM = '(?:clients?|customers?|partners?|suppliers?)';
const LINK = '(?:affiliations?|connections?|ties?|relationships?|relations?|associations?|links?|partnerships?)';
/** The name stands after the tie. */
const BEFORE: readonly Tie[] = [
  tie(
    `${plain(`\\b(?:affiliated|associated|partnered|partner(?:s|ing)?|part|members?|subsidiary|branch|division|owned|clients?|customers?|suppliers?|agents?|behalf|represent(?:s|ing|atives?)?|belong(?:s|ing)?)(?:\\s+(?:with|to|of|by|for))?${THE}`)}(?<name>${NAME})`,
    true,
  ),
  tie(`${plain(`\\bwork(?:s|ed|ing)?\\s+for${THE}`)}(?<name>${NAME})`, true),
  tie(
    `${plain(`\\b(?:clients|customers|partners)\\b[^,.]{0,15}?\\s(?:include|includes|including|are|like|such\\s+as)${THE}`)}(?<name>${NAME})`,
    true,
  ),
  tie(
    `${plain(`\\b(?:our|of\\s+our)\\s+(?:\\p{L}+\\s+)?${THEM}\\s+(?:is|are|was|were)${THE}`)}(?<name>${NAME})`,
    false,
  ),
  tie(
    `${plain(`\\b(?:work|collaborat|cooperat|team)(?:e|es|s|ed|ing)?(?:\\s+(?:together|closely|directly|up))*\\s+with${THE}`)}(?<name>${NAME})`,
    false,
  ),
  tie(
    `${plain(`\\b(?:${LINK}|connected|linked|related|tied)\\s+(?:with|to|between\\s+us\\s+and)${THE}`)}(?<name>${NAME})`,
    false,
  ),
  tie(`${plain(`\\b(?:we|i)${BE}${NOT}(?:\\s+\\p{L}+ly)?${THE}`)}(?<name>${NAME})`, false),
  // Whatever we do with or for them: "a contract with X", "the invoices for X", "the website of X".
  tie(
    `${plain(`\\b(?:with|for|reached|(?:website|site|shop|people|team|office|work|orders|heard)\\s+(?:of|from)|(?:am|are|['’]m|['’]re|not)\\s+from)${THE}`)}(?<name>${NAME})`,
    false,
  ),
];
/** The name stands before it: "Example Books is one of our clients", "Example Books trusts us". */
const AFTER: readonly Tie[] = [tie(`(?<name>${NAME})(?=\\s)`, false)];
const SAYS_OURS = /^[^,;.!?]{0,60}\b(?:us|ours?|sister company|parent company|we work)\b/i;
const LINKED_TO =
  /^[^,;.!?]{0,40}\b(?:affiliat\w*|associat\w*|connect\w*|relat\w*|link\w*|ties?|tied|partners?|clients?|customers?|part|owns?|owned|works?|worked|hired|recommend\w*)\b/i;

const TITLE = /\b(?:dr|mr|mrs|ms|prof)\.?\s+$/i;
/** The company whose tie to us `sentence` speaks of and that nobody named, by where its name ends. */
function tieIn(sentence: string, said: readonly string[], { publicTexts = [], own = [] }: KnownTies): number {
  const mine = own.map((one) => one.trim()).filter((one) => one !== '');
  const ours = new RegExp(
    `\\b(?:${['we', 'i', 'us', 'our', 'ours', 'my', ...mine.map(escaped)].join('|')})\\b`,
    'iu',
  ).test(sentence);
  // "It is part of the plan" is about anything; "it is not affiliated with X" is about us.
  if (
    !ours &&
    !/\b(?:this|it|they)\b.*\b(?:affiliated|associated|owned)\b|\b(?:clients|customers|partners) (?:like|such as|including|include)\b|\b(?:sister|parent) company\b|\breached\b/i.test(
      sentence,
    )
  )
    return -1;
  const known = [...said, ...publicTexts, ...own];
  for (const [at, { pattern, sure }] of [...BEFORE, ...AFTER].entries()) {
    for (const match of sentence.matchAll(pattern)) {
      const name = match.groups?.name ?? '';
      const start = match.index + (at < BEFORE.length ? match[0].length - name.length : 0);
      const end = start + name.length;
      const after = sentence.slice(end);
      if (
        at >= BEFORE.length &&
        !SAYS_OURS.test(after) &&
        !(LINKED_TO.test(after) && own.some((one) => one.trim() !== '' && names(words(one), after)))
      )
        continue;
      if (TITLE.test(sentence.slice(0, start)) || (words(name).length === 1 && A_SORT.test(sentence.slice(end))))
        continue;
      const company = (one: string): boolean => {
        const parts = words(one.replace(/['’]s$/, ''));
        if (parts.length === 0 || parts.every((word) => NOBODY.has(word))) return false;
        if (known.some((text) => names(parts, text)) || own.some((mine) => names(words(mine), one))) return false;
        if (sure) return true;
        return parts.length === 1 ? MAKERS.has(parts[0] as string) : !parts.some((word) => TOOLS.has(word));
      };
      // "Example Bank and Example Books" are two names, unless it is one that was named.
      const whole = words(name);
      if (known.some((text) => names(whole, text))) continue;
      if (name.split(/\s+(?:and|&)\s+/).some(company)) return end;
    }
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

/** The words a tie is made of before its name comes, besides our own names. */
const ON_THE_WAY = set(`
  we i this they it our us my are am is was were have has had ve re m s d not isn aren don doesn haven hasn t in no yes
  way any at all directly officially formally currently actually also before a an the proud official affiliated affiliate
  affiliates associated associate connected linked related tied partnered partner partners partnering part owned member
  subsidiary branch division with to of by for from do does did done affiliation affiliations connection connections tie
  ties relationship relationships relation relations association associations link links partnership partnerships there
  between and work works worked working collaborate collaborates collaborating cooperate cooperating together closely
  belong belongs belonging represent representing calling call act acting speak speaking answering answer called named on
  behalf used one client clients customer customers include includes including like such as built made designed created
  website project app company team office firm business well oh so but please note that just you know sorry clear be
  supplier suppliers`);

/**
 * How many characters of a live reply's text so far may be let out, or `cut` when it holds a tie to a company nobody
 * named (PANT-4274). While the last sentence can still become one, its audio waits at the start of that sentence.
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
  const own = known.own ?? [];
  const mine = new Set(own.flatMap(words));
  const sentence = text.length - last.length;
  // The thoughts of the sentence: what was let out before its last one is out.
  const starts = [
    0,
    ...[...last.matchAll(/[,;]\s+(?:(?:and|but|so)\s+)?|\s(?:and|but|so)\s+/giu)].map(
      (one) => one.index + one[0].length,
    ),
  ];
  // A company nobody named, or the first word of one: what is said of it is still to come.
  const unknown = [...last.matchAll(new RegExp(NAME, 'gu'))].find(({ 0: name, index }) => {
    const parts = words(name);
    const growing = index + name.length >= last.trimEnd().length;
    if (TITLE.test(last.slice(0, index)) || parts.every((word) => NOBODY.has(word) || mine.has(word))) return false;
    if ((parts.length < 2 && !growing) || parts.some((word) => TOOLS.has(word))) return false;
    return ![...said, ...(known.publicTexts ?? []), ...own].some((one) => names(parts, one));
  });
  const upTo = unknown?.index ?? last.length;
  const onTheWay = starts.find(
    (from) =>
      from <= upTo &&
      // A last word still arriving may yet be one of them.
      words(last.slice(from, upTo).replace(/[\p{L}\p{N}]+$/u, '')).every(
        (word) => ON_THE_WAY.has(word) || mine.has(word),
      ),
  );
  if (onTheWay !== undefined) return sentence + onTheWay;
  return at >= 0 || unknown !== undefined ? sentence + (starts.findLast((from) => from <= upTo) ?? 0) : text.length;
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
