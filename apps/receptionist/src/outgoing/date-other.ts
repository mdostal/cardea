// What looks like a date or a time and is clearly something else (s46-dates, PANT-4343): a short list, each with its
// reason. It is taken out of the text before anything is read. Whatever is not here and cannot be read is said to the
// operator when it stands beside anything about a meeting, so a gap in this list costs a question and never a wrong date.

/** A name as people write it: "monday", "Monday", "MONDAY". */
export const spelled = (name: string): string =>
  `(?:${name}|${name.charAt(0).toUpperCase()}${name.slice(1)}|${name.toUpperCase()})`;

const MONTH_NAME =
  '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const DAY_NAME = '(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day';
const WAY =
  '(?:Street|Str|St|Road|Rd|Avenue|Ave|Lane|Drive|Square|Boulevard|Blvd|Place|Way|Court|Terrace|Parkway|Highway|House|Building|Plaza)\\b';

/** Things that are counted with "2nd", "3rd". */
export const COUNTED =
  /^\s+(?:floors?|times?|place|options?|part(?:y|ies)?|editions?|versions?|grade|class|person|people|quarter|drafts?|half|attempts?|try|anniversary|birthday|pages?|chapters?|rows?|lines?|items?|steps?|weeks?|days?|months?|years?|century|street|avenue|one|ones|round|thing|point|question|choice|level|call|meeting|invoice|reminder|of (?!(?:this|next|the) month))\b|^\s+(?:and|or|to|-)\s+\d{1,2}(?:st|nd|rd|th)\s+(?:floors?|times?|places?|options?|drafts?|steps?)\b/i;

const PATTERNS: readonly (readonly [why: string, pattern: RegExp])[] = [
  [
    'an address',
    new RegExp(`\\b\\d{1,5}[a-z]?\\s+(?:\\d{1,3}(?:st|nd|rd|th)\\s+|(?:[A-Z][a-z'-]+\\s+){1,3})${WAY}`, 'g'),
  ],
  ['an address', new RegExp(`\\b\\d{1,3}(?:st|nd|rd|th)\\s+${WAY}`, 'g')],
  [
    'opening hours',
    /\b(?:Mon|Tue|Tues)(?:day)?\s?(?:-|to|through)\s?(?:Thu|Thurs|Fri|Sat|Satur|Sun)(?:day)?\b[,:]?\s+(?:from\s+)?\d{1,2}(?::\d{2})?\s?(?:[ap]\.?m\.?)?\s?(?:-|to)\s?\d{1,2}(?::\d{2})?(?:\s?[ap]\.?m\b)?/gi,
  ],
  ['an address', new RegExp(`\\b(?:${MONTH_NAME}|${DAY_NAME})\\s+${WAY}`, 'g')],
  [
    'a phone number',
    /(?<![\d-])\+\d[\d\s().-]{6,20}\d|\b00\d{2}[\d\s().-]{6,16}\d|\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g,
  ],
  [
    'a phone number',
    /\b(?:tel|telephone|phone|mobile|fax|dial|whatsapp)\b[.:]?\s*(?:at|on|is|number)?\s*(?!\d{1,4}[./-]\d{1,2}[./-]\d{1,4}(?![./-]?\d))\d[\d\s().-]{5,18}\d/gi,
  ],
  [
    'a number of something',
    /(?:\b(?:orders?|invoices?|tickets?|cases?|ref|reference|versions?|v|sections?|chapters?|pages?|rooms?|suite|floor|steps?|items?|figures?|iso|rfc|article|paragraph|verse|ids?|pin|passcode|bill|contract|booking)\b(?:\s*(?:no|nr|number|id|code)\b)?|\b(?:no|nr)(?=[.:]))\.?\s*[:#]?\s*(?:[A-Z]{1,6}-?)?\d[\d./:-]*(?:\s+of\s+\d+)?(?![\d./:-]*\d)(?!\s*[ap]\.?m\b)(?!\s*(?:st|nd|rd|th)\b)(?!\s+(?:of\s+)?(?:[Jj]an|[Ff]eb|[Mm]ar|[Aa]pr|May|[Jj]u[nl]|[Aa]ug|[Ss]ep|[Oo]ct|[Nn]ov|[Dd]ec))/gi,
  ],
  ['a number of something', /#\s?\d[\d./:-]*/g],
  ['a share', /\b\d{1,3}\s?\/\s?\d{1,3}(?=\s+(?:of|full|done|share|split|inch(?:es)?|cups?)\b)/g],
  [
    'a share',
    /\b\d{1,3}\/\d{1,3}(?=\s+(?!(?:works|suits|looks|sounds|seems|does|has|was|is|this|as|yes|unless|afternoons|mornings|evenings)\b)[a-z]{3,}s\b)/g,
  ],
  ['a number of something', /\b\d{1,3}(?:\.\d{1,3}){3,}\b/g],
  ['always', /\b24\s?\/\s?7\b/g],
  ['a ratio', /\b(?:ratio|score|scale|format)\b[^.\n\d]{0,12}\d+:\d+/gi],
  ['a sum', /[$€£]\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:[$€£]|(?:euros?|dollars?|pounds?|usd|eur|gbp)\b)/gi],
  ['a size', /\b\d+(?:[.,]\d+)?\s?(?:[KMGT]B|km|kg|cm|mm|dpi|px|kWh|mph)\b/g],
  ['a name', new RegExp(`\\b(?:Hi|Hello|Hey|Dear|Mr|Mrs|Ms|Dr|[Aa]sk|[Tt]ell|[Cc]c)\\.?\\s+(?:${MONTH_NAME})\\b`, 'g')],
  [
    'a name',
    new RegExp(
      `(?<=(?:^|[\\n.!?,])\\s*(?:(?:[Kk]ind|[Bb]est|[Ww]arm|[Mm]any|[Ww]ith)\\s+)*(?:[Rr]egards|[Ww]ishes|[Gg]reetings|[Bb]est|[Tt]hanks|[Tt]hank you|[Cc]heers|[Ss]incerely|[Yy]ours|[Aa]ll the best)[,.!]?\\s{1,4})${MONTH_NAME}(?:[ ][A-Z][a-z'-]+){0,2}\\s*(?=\\n|$)`,
      'g',
    ),
  ],
  ['a name', new RegExp(`(?<=\\n[ \\t]*)${MONTH_NAME}(?:[ ][A-Z][a-z'-]+){0,2}\\s*$`, 'g')],
  [
    'a name',
    new RegExp(
      `(?<!\\d(?:st|nd|rd|th)?\\s)\\b${MONTH_NAME}[ ](?!(?:At|On|Or|And|Is|Are|Works|We|It|You|The|Please|See|If|For|From|To|In|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Eastern|Central|Pacific|Mountain)[a-z]*\\b)[A-Z][a-z]{2,}`,
      'g',
    ),
  ],
  [
    'a name',
    new RegExp(
      `\\b${MONTH_NAME}(?=\\s+(?:will\\s+(?:call|write|send|help|take|be in touch)|from (?:our|my|the)\\b))`,
      'g',
    ),
  ],
  [
    'a name',
    /(?<=\b(?:[Mm]eet|[Aa]sk|[Tt]ell|[Cc]all|[Cc]ontact|[Tt]hank|[Bb]e|[Ii]s|[Ww]ith) )(?:April|May|June|August)\b(?=[.!?]|\s*,?\s+(?:she|he|they|who|from|our|my|and)\b)/g,
  ],
  ['a word', /\bMay(?=\s+(?:I|we|you|they|be)\b)/g],
  ['a wish', /(?<=(?:^|\n)\s*)(?:[Mm]orning|[Aa]fternoon|[Ee]vening)\b(?=\s*[,.!\n]|\s+[A-Z])/g],
  ['a word', /\bSat(?=\s+(?:down|in|with)\b)/g],
  ['a name', /\bBlack Friday\b/g],
  [
    'a wish',
    /\b(?:enjoy|have)\s+(?:(?:the|your|an?|good|great|nice|lovely|wonderful|pleasant|relaxing|happy|rest|of)\s+)+(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b(?=\s*(?:[.!,\n]|$))/gi,
  ],
  [
    'a wish',
    /\b(?:good|great|nice|lovely|wonderful|pleasant|relaxing|happy)\s+(?:weekend|week|day|morning|afternoon|evening)\b(?:\s+(?:today|tomorrow)\b)?/gi,
  ],
];

/** The place of what was something else; no pattern of the reader matches over it. */
export const OTHER_THING = '\u0002';

/** The text with all of that blanked, every other place where it was. */
export function withoutOthers(text: string): string {
  let left = text;
  for (const [, pattern] of PATTERNS) left = left.replace(pattern, (said) => OTHER_THING.repeat(said.length));
  return left;
}
