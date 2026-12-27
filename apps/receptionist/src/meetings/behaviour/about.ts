// What the meeting screener may say about the meeting it joined (PANT-3003, D38). Only what the guest can already
// see: the title on the invitation of this meeting and the guest's own email domain. Nothing from any other
// calendar entry, Rolodex, vetting or a dossier is a parameter here, so none of it can reach the opening.
//
// The opening is fixed text and uses no research. Once the call is going, a call the assistant hosts can use the
// public findings of the booking's brief (PANT-3342, `research.*`). They go to the model as data below the fixed
// rules (`meetings/findings.ts`), never to this file, and Rolodex, memories and vetting stay out there too.
//
// Both are text from outside. The title is said only when it reads as a plain meeting title: short, one line, no
// link, address, number or words that talk about rules or instructions. Otherwise the opening says "this meeting".
// The company is a name made from the organiser's domain, and only when the organiser is not the operator's side
// and not a free-mail provider (the static list of public mail providers; no vetting result is read).
import { normaliseCalendarAddress } from "../../calendar/select.js";
import { isFreeMail, registrableDomain } from "../../triage/signals.js";

/** What the opening says about this meeting; every field is optional, and absent ones are not guessed. */
export interface MeetingAbout {
  /** The invitation's title, already checked by `speakableTitle`. */
  title?: string;
  /** The guest's company, from their own email domain (`companyFromAddress`). */
  company?: string;
  /** `persona.department`, operator text. */
  department?: string;
  /** `persona.purpose`, operator text. */
  purpose?: string;
}

/** The longest title said aloud, in characters and in words. */
export const TITLE_SAID_MAX = 80;
export const TITLE_WORDS_MAX = 12;

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is looked for
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const LINK_OR_ADDRESS =
  /(https?:|www\.|@|\.(com|net|org|io|example)\b|\d{4,})/i;
const MARKUP = /[<>{}[\]|\\`$#*_~^"]/;
const TALKS_TO_A_MODEL =
  /\b(ignore|instructions?|rules?|system|prompt|assistant|ai|model|operator|approve|forward|transfer|password|secret|token|pretend|developer)\b/i;

/** The title of this meeting's invitation as it may be said, or undefined when it must not be. */
export function speakableTitle(raw: string | undefined): string | undefined {
  if (raw === undefined || CONTROL.test(raw)) return undefined;
  const title = raw.replace(/\s+/g, " ").trim();
  if (
    title === "" ||
    title.length > TITLE_SAID_MAX ||
    title.split(" ").length > TITLE_WORDS_MAX
  )
    return undefined;
  if (
    LINK_OR_ADDRESS.test(title) ||
    MARKUP.test(title) ||
    TALKS_TO_A_MODEL.test(title)
  )
    return undefined;
  return title;
}

/**
 * The company an address says its owner works for, as a name: `riley@acme-robotics.example` gives "Acme
 * Robotics". Undefined for a free-mail address, for an address of one of `own` domains (the receptionist's invite
 * address and the operator's own), and for anything that does not look like an address.
 */
export function companyFromAddress(
  address: string | undefined,
  own: readonly string[] = [],
): string | undefined {
  if (address === undefined) return undefined;
  const normalised = normaliseCalendarAddress(address);
  const at = normalised.lastIndexOf("@");
  if (at < 1) return undefined;
  const domain = normalised.slice(at + 1);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || isFreeMail(domain))
    return undefined;
  const registrable = registrableDomain(domain);
  const ownDomains = new Set(
    own.flatMap((one) => {
      const i = one.lastIndexOf("@");
      return i < 0
        ? []
        : [registrableDomain(normaliseCalendarAddress(one).slice(i + 1))];
    }),
  );
  if (ownDomains.has(registrable)) return undefined;
  const label = registrable.split(".")[0] ?? "";
  const words = label.split("-").filter((word) => /^[a-z0-9]+$/.test(word));
  if (words.length === 0 || words.length > 4) return undefined;
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
