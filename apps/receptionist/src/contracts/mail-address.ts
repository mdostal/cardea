// One reading of mail addresses for everything that meets them: a mail's own headers (RFC 5322: quoted names, comments,
// groups, several addresses, and what mail programs really write), addresses in what somebody typed, and which
// spellings are one mailbox. What cannot be read is said, and never guessed.
import { domainToASCII, domainToUnicode } from 'node:url';

const LOCAL = /^[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`|~-]+(?:\.[\p{L}\p{M}\p{N}!#$%&'*+/=?^_`|~-]+)*$/u;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?=[a-z0-9-]*[a-z])[a-z0-9-]{2,63}$/;

/** The address in lower case, its domain in ASCII; undefined for what is none. It holds no space, quote or bracket. */
export function mailAddress(value: string): string | undefined {
  const text = value
    .trim()
    .replace(/^mailto:/i, '')
    .normalize('NFC')
    .toLowerCase();
  const at = text.lastIndexOf('@');
  const local = text.slice(0, at);
  if (at < 1 || at > 64 || text.length > 254 || !LOCAL.test(local)) return undefined;
  const named = text.slice(at + 1);
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(named)) return undefined;
  const domain = domainToASCII(named);
  return DOMAIN.test(domain) ? `${local}@${domain}` : undefined;
}

/** The same, for one a mail can be written to as it is: ASCII only. */
export function writableAddress(value: string): string | undefined {
  const address = mailAddress(value);
  return address !== undefined && /^[\x21-\x7e]+$/.test(address) ? address : undefined;
}

/** The addresses of one header, in order. */
export interface AddressList {
  readonly addresses: readonly string[];
  /** The display name of the first address; what a sender calls themselves is data. */
  readonly name?: string;
  /** False when a part of it could not be read: then nobody may say who it names. */
  readonly clear: boolean;
}

/** The end of a quoted string or comment that begins at `at`; -1 when it never closes. */
function closes(text: string, at: number): number {
  const comment = text[at] === '(';
  for (let i = at + 1, depth = 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (comment && text[i] === '(') depth++;
    else if (text[i] === (comment ? ')' : '"') && --depth === 0) return i;
  }
  return -1;
}

/** Words before a colon that are longer than this are the name of a group. */
const PHRASE_READ = 200;

/** An encoded word (RFC 2047) as text; as it stands when it is none. */
const decoded = (text: string) =>
  text.replace(/=\?([\w-]+)(?:\*[\w-]+)?\?([bq])\?([^?\s]*)\?=(?:\s+(?==\?))?/gi, (whole, charset, kind, data) => {
    try {
      const bytes =
        kind.toLowerCase() === 'b'
          ? Buffer.from(data, 'base64')
          : Buffer.from(
              data
                .replaceAll('_', ' ')
                .replace(/=([0-9a-f]{2})/gi, (_: string, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))),
              'latin1',
            );
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return whole;
    }
  });

/**
 * Reads an address header. A name with a comma that a mail program forgot to quote ("Guest, Alex <…>") is taken as the
 * name it is; a part that holds an @ and is no address makes the whole list unclear.
 */
export function readAddresses(header: string): AddressList {
  const addresses: string[] = [];
  let clear = true;
  let name: string | undefined;
  /** Words with no address yet: part of a name with a comma, unless nothing comes after them. */
  let loose = '';
  let phrase = '';
  let angle: string | undefined;
  let quoted = false;
  /** The phrase holds an @: noted as it comes, because looking for it at every colon takes too long. */
  let at = false;
  const finish = (last: boolean) => {
    const words = phrase.replace(/\s+/g, ' ').trim();
    const given = angle ?? (words.includes('@') ? words : undefined);
    if (given !== undefined) {
      // An old-style route before the address is not a part of it.
      const address = quoted && angle === undefined ? undefined : mailAddress(given.replace(/^\s*@[^:]*:/, ''));
      if (address === undefined) clear = false;
      else {
        if (addresses.length === 0 && angle !== undefined) name = `${loose}${words}`;
        addresses.push(address);
      }
      loose = '';
    } else if (words !== '') loose += `${words}, `;
    if (last && loose !== '') clear = false;
    phrase = '';
    angle = undefined;
    quoted = false;
    at = false;
  };
  const open = { '"': true, '(': true };
  for (let i = 0; i < header.length; i++) {
    const c = header[i] as string;
    if ((c === '"' || c === '(') && open[c]) {
      const end = closes(header, i);
      if (end < 0) open[c] = false;
      else {
        if (c === '"') {
          phrase += ` ${header
            .slice(i + 1, end)
            .replace(/\\(.)/gs, '$1')
            .replaceAll('@', '＠')} `;
          // A quoted part before the @ belongs to an address nobody can search or write to.
          if (header[end + 1] === '@') quoted = true;
        }
        i = end;
        continue;
      }
    }
    if (c === '<') {
      const end = header.indexOf('>', i);
      if (end < 0 || angle !== undefined) clear = false;
      angle ??= header.slice(i + 1, end < 0 ? undefined : end);
      if (end < 0) break;
      i = end;
    } else if (c === ',' || c === ';') finish(c === ';');
    // The name of a group: its members follow.
    else if (c === ':' && !at && !(phrase.length <= PHRASE_READ && /mailto$/i.test(phrase.trim()))) {
      phrase = '';
      loose = '';
    } else {
      phrase += c;
      at ||= c === '@';
    }
  }
  finish(true);
  const shown = name === undefined ? '' : decoded(name.replaceAll('＠', '@')).trim();
  return { addresses: [...new Set(addresses)], clear, ...(shown === '' ? {} : { name: shown }) };
}

const GOOGLE = ['gmail.com', 'googlemail.com'];

/**
 * The name of the mailbox behind an address: at Google without dots and plus tag. Elsewhere it is the address itself,
 * because a tag there may be another person's: ticket systems and relays give everybody their own.
 */
export function mailboxOf(address: string): string {
  const [local = '', domain = ''] = address.split('@');
  return GOOGLE.includes(domain) ? `${(local.split('+')[0] || local).replaceAll('.', '')}@gmail.com` : address;
}

/** Whether every spelling of it is surely the same address (Google says so), and not only likely. */
export const oneMailbox = (address: string): boolean => GOOGLE.includes(address.split('@')[1] ?? '');

/** The spellings of an address that can be named: itself, without its plus tag, and at Google without dots. */
export function spellingsOf(address: string): string[] {
  const [local = '', domain = ''] = address.split('@');
  const bare = local.split('+')[0] || local;
  const locals = [local, bare, ...(oneMailbox(address) ? [bare.replaceAll('.', '')] : [])];
  const readable = domainToUnicode(domain);
  const domains = oneMailbox(address) ? [domain, ...GOOGLE] : [domain, readable || domain];
  return [...new Set(domains.flatMap((d) => locals.map((l) => `${l}@${d}`)))];
}

/** The part before the @ has at most 64 characters: a longer run of them holds no address, and is passed over at once. */
const TYPED = /(?<![^\s@<>(),;:"'[\]|])[^\s@<>(),;:"'[\]|]{1,64}@[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{M}\p{N}-]+)+/gu;

/** The mail addresses in what somebody wrote or said, without the marks that make them bold or a link. */
export function addressesIn(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(TYPED)) {
    const typed = match[0];
    const after = text[match.index + typed.length] ?? '';
    const bare = typed.replace(/^[*~`.]+/, '').replace(/^_+(?=.*@)/, (marks) => (after === '_' ? '' : marks));
    const address = mailAddress(bare);
    if (address !== undefined) found.add(address);
  }
  return [...found].slice(0, 5);
}
