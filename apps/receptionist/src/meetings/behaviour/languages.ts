// What a meeting turn could be, by the languages the receptionist speaks (PANT-3314). Captions write a burst of
// noise as a few letters of another script, and a person who speaks another language comes out in that script
// too. The script alone cannot tell them apart: the transcriber's confidence can, when it gives one, and a
// second turn in the same script says it is a person. Pure: text and settings in, a judgement out.
import { READ_MAX_CHARS } from "./text.js";

/** The writing systems told apart; a letter in none of them is `other`. Japanese and Chinese count as one. */
export type Script =
  | "latin"
  | "cyrillic"
  | "greek"
  | "cjk"
  | "hangul"
  | "arabic"
  | "hebrew"
  | "devanagari"
  | "thai"
  | "other";

const SCRIPTS: readonly (readonly [Script, RegExp])[] = [
  ["latin", /\p{Script=Latin}/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
  ["greek", /\p{Script=Greek}/u],
  ["cjk", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["hangul", /\p{Script=Hangul}/u],
  ["arabic", /\p{Script=Arabic}/u],
  ["hebrew", /\p{Script=Hebrew}/u],
  ["devanagari", /\p{Script=Devanagari}/u],
  ["thai", /\p{Script=Thai}/u],
];

const LATIN = new Set(
  "en de fr es it pt nl sv da no nb nn fi is pl cs sk sl hr bs ro hu tr et lv lt sq ga cy eu ca gl mt lb id ms tl fil vi sw af zu xh yo ha so uz az".split(
    " ",
  ),
);
const WRITTEN_IN: Readonly<Record<string, Script>> = {
  ru: "cyrillic",
  uk: "cyrillic",
  be: "cyrillic",
  bg: "cyrillic",
  mk: "cyrillic",
  sr: "cyrillic",
  kk: "cyrillic",
  ky: "cyrillic",
  mn: "cyrillic",
  tg: "cyrillic",
  el: "greek",
  zh: "cjk",
  ja: "cjk",
  yue: "cjk",
  ko: "hangul",
  ar: "arabic",
  fa: "arabic",
  ur: "arabic",
  ps: "arabic",
  ug: "arabic",
  he: "hebrew",
  yi: "hebrew",
  hi: "devanagari",
  mr: "devanagari",
  ne: "devanagari",
  sa: "devanagari",
  th: "thai",
};

/** The script a language code (`en`, `pt-br`) is written in; undefined for one this list does not know. */
export function scriptOfLanguage(code: string): Script | undefined {
  const base = code.trim().toLowerCase().split("-")[0] ?? "";
  return LATIN.has(base) ? "latin" : WRITTEN_IN[base];
}

/** The script most of the letters of `text` are in; undefined when it has no letters. */
export function scriptOf(text: string): Script | undefined {
  const counts = new Map<Script, number>();
  for (const char of text.slice(0, READ_MAX_CHARS)) {
    if (!/\p{L}/u.test(char)) continue;
    const script =
      SCRIPTS.find(([, letters]) => letters.test(char))?.[0] ?? "other";
    counts.set(script, (counts.get(script) ?? 0) + 1);
  }
  let most: Script | undefined;
  for (const [script, count] of counts)
    if (most === undefined || count > (counts.get(most) ?? 0)) most = script;
  return most;
}

/**
 * The languages the receptionist speaks in a meeting: its fixed lines are English, and with replies translated
 * it speaks the caller's language too. `any` when it takes the caller's language from what they say.
 */
export function meetingLanguages(
  translation:
    { translateReplies: boolean; callerLanguage: string } | undefined,
): readonly string[] | "any" {
  if (translation?.translateReplies !== true) return ["en"];
  if (translation.callerLanguage === "auto") return "any";
  return translation.callerLanguage === "en"
    ? ["en"]
    : ["en", translation.callerLanguage];
}

/** Below this the transcriber itself was not sure there were words. */
export const UNSURE_BELOW = 0.4;
/** At or above this the transcriber is sure of the words, whatever script they are in. */
export const SURE_FROM = 0.8;

/**
 * What a turn could be (PANT-3314). `unclear`: the transcriber says it was not sure of it. `other`: most of its
 * letters are in a script none of the receptionist's languages is written in; `sure` when the transcriber is
 * sure of the words anyway, so a person said them. `words` otherwise, also whenever the languages cannot tell.
 */
export type Hearing =
  | { kind: "words" }
  | { kind: "unclear" }
  | { kind: "other"; script: Script; sure: boolean };

export function hearingOf(
  text: string,
  languages: readonly string[] | "any",
  confidence?: number,
): Hearing {
  if (confidence !== undefined && confidence < UNSURE_BELOW)
    return { kind: "unclear" };
  if (languages === "any") return { kind: "words" };
  const spoken = languages.map(scriptOfLanguage);
  // A language it speaks that this list does not know could be written in any script.
  if (spoken.includes(undefined)) return { kind: "words" };
  const script = scriptOf(text);
  if (script === undefined || spoken.includes(script)) return { kind: "words" };
  return {
    kind: "other",
    script,
    sure: confidence !== undefined && confidence >= SURE_FROM,
  };
}

const NAMES = new Intl.DisplayNames(["en"], { type: "language" });

/** A language code as people say it: `de` is "German"; the code itself when it has no name. */
export function languageName(code: string): string {
  try {
    return NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}
